// [cheesecake] World layers: loaded on demand by the globe; all feed text is untrusted and only ever textContent
import type { GeoJSONSource, Map as GlMap } from 'maplibre-gl';
import { addGlobeExtension, type GlobeModule, type GlobeModuleHost } from '../map/globe/hooks';
import { markerLayer, type MarkerLayer, type Markers, type Paint } from './gl';
import { LAYERS, type LayerDef } from './layers';
import { advance, place, STRIDE, type Positions } from './math';
import { openNet, type WorldNet } from './net';
import './world.css';

const KEEP = 'zf.world', DEG = 180 / Math.PI, MAX_META = 8e6, CLOSE_ZOOM = 9, LABELS = 6;
type Meta = Record<string, Record<string, unknown>>;
interface Status { ok?: boolean; age_s?: number | null; count?: number; error?: string | null }
interface Live extends Markers { meta: Meta; index: Map<number, number>; off: (() => void)[]; gl: MarkerLayer; remove: (() => void) | null }
interface Ref { key: string; id: number }

const text = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
const json = (b: Uint8Array): any => { if (b.length > MAX_META) return null; try { return JSON.parse(new TextDecoder().decode(b)); } catch { return null; } };
const make = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', content = '') => {
  const e = document.createElement(tag);
  e.className = cls;
  e.textContent = content;
  return e;
};
function rgb(css: string): number[] {
  const c = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })!;
  c.fillStyle = css;
  c.fillRect(0, 0, 1, 1);
  return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3).map((v) => v / 255);
}

export function mount(host: GlobeModuleHost): GlobeModule {
  const map: GlMap = host.map;
  let enabled: Set<string>;
  try { enabled = new Set((JSON.parse(localStorage.getItem(KEEP) ?? '[]') as string[]).filter((k) => LAYERS.some((l) => l.key === k))); } catch { enabled = new Set(); }
  const live = new Map<string, Live>();
  const status = new Map<string, Status>();
  let net: WorldNet | null = null, generation = 0, connecting = false, running = false, open = false, service = false, stopped = false, problem = '';
  let selected: Ref | null = null, hover: Ref | null = null, follow = false, trail: [number, number][] = [], near: Ref[] = [];
  let tick = 0, sweep = 0, retry = 0, viewTimer = 0, sentView = '', picture = 0, pictureUrl = '';
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });

  let paint: Paint;
  const theme = () => { const c = host.colors(); paint = { color: rgb(c.text), accent: rgb(c.accent) }; };
  theme();

  // ---- chrome
  const panel = make('section', 'zworld-panel'), search = make('input'), results = make('ul'), rows = make('div'), foot = make('p', 'zworld-foot');
  const card = make('aside', 'zworld-card'), credit = make('details', 'zworld-credit'), short = make('summary'), full = make('div'), labels = make('div', 'zworld-labels');
  panel.setAttribute('aria-label', 'World layers');
  credit.append(short, full);
  search.type = 'search';
  search.placeholder = 'Callsign, satellite, camera';
  search.setAttribute('aria-label', 'Search world layers');
  const row = new Map<string, { box: HTMLInputElement; count: HTMLElement }>();
  for (const def of LAYERS) {
    const line = make('label'), box = make('input'), count = make('small');
    box.type = 'checkbox';
    box.setAttribute('role', 'switch');
    box.checked = enabled.has(def.key);
    box.addEventListener('change', () => {
      if (box.checked) enabled.add(def.key); else enabled.delete(def.key);
      try { localStorage.setItem(KEEP, JSON.stringify([...enabled])); } catch { /* [cheesecake] private window */ }
      sync();
    });
    line.append(box, make('span', '', def.label), count);
    rows.append(line);
    row.set(def.key, { box, count });
  }
  const off = make('button', 'zworld-off', 'Turn World off'), allCredit = make('small', 'zworld-all');
  off.type = 'button';
  off.addEventListener('click', async () => {
    if (!(await host.turnOff!())) { problem = 'World could not be turned off'; return drawPanel(); }
    stopped = true;
    panel.hidden = true;
    open = false;
    host.button.setAttribute('aria-expanded', 'false');
    sync();
  });
  off.hidden = !host.turnOff;
  panel.append(search, results, rows, foot, allCredit, off);
  panel.hidden = card.hidden = true;
  host.root.append(labels, panel, card, credit);

  function drawPanel() {
    if (panel.hidden) return;
    for (const def of LAYERS) {
      const s = status.get(def.key), l = live.get(def.key), on = enabled.has(def.key);
      const error = s?.error ?? '';
      const count = l?.pos?.ids.length ?? s?.count ?? 0;
      const note = error === 'needs key' || error === 'zoom in' ? error : !on ? '' : !s ? 'waiting' : error ? 'source error' : def.key === 'radar' ? (l && Object.keys(l.meta).length ? 'on' : 'waiting') : String(count);
      const out = row.get(def.key)!.count;
      if (out.textContent !== note) { out.textContent = note; out.title = error; }
    }
    foot.textContent = problem || (net && !service ? 'World service not running: zfleet station --world' : '');
  }
  function drawCredit() {
    const sources = new Set<string>();
    for (const [key, l] of live) {
      if (!enabled.has(key)) continue;
      for (const m of Object.values(l.meta)) { const s = text(m?.source); if (s) sources.add(s); if (sources.size > 12) break; }
    }
    const list = [...sources].sort((a, b) => Number(b.startsWith('©')) - Number(a.startsWith('©'))); // [cheesecake] OpenStreetMap stays in view
    const long = list.join(' · ');
    short.textContent = `Data: ${list.map((s) => s.split(/[,(]/)[0].trim()).join(', ')}`;
    credit.title = full.textContent = long;
    allCredit.textContent = long;
    credit.hidden = allCredit.hidden = !sources.size;
  }

  // ---- data
  const radarOff = () => {
    if (map.getLayer('wx-radar')) map.removeLayer('wx-radar');
    if (map.getSource('wx-radar')) map.removeSource('wx-radar');
  };
  // [cheesecake] newest past frame; tiles come straight from RainViewer, so only its hosts are accepted
  function radar(meta: Meta) {
    const now = Date.now() / 1000;
    const frame = Object.values(meta).filter((f) => Number(f.time) <= now + 60).sort((a, b) => Number(b.time) - Number(a.time))[0];
    const tileHost = text(frame?.host), path = text(frame?.path);
    if (!/^https:\/\/[a-z0-9-]+\.rainviewer\.com$/.test(tileHost) || !/^\/[\w/.-]+$/.test(path)) return;
    const url = `${tileHost}${path}/256/{z}/{x}/{y}/2/1_1.png`;
    const source = map.getSource('wx-radar') as (GeoJSONSource & { tiles?: string[] }) | undefined;
    if (source?.tiles?.[0] === url) return;
    radarOff();
    map.addSource('wx-radar', { type: 'raster', tiles: [url], tileSize: 256, maxzoom: 7 });
    const above = map.getLayersOrder().find((id) => id.startsWith('wx-'));
    map.addLayer({ id: 'wx-radar', type: 'raster', source: 'wx-radar', paint: { 'raster-opacity': 0.45, 'raster-saturation': -1 } }, above);
  }

  function start(def: LayerDef) {
    const l: Live = { def, pos: null, changed: false, alpha: 1, selected: -1, meta: {}, index: new Map(), off: [], gl: null!, remove: null };
    l.gl = markerLayer(l, () => paint);
    live.set(def.key, l);
    if (def.size) l.remove = addGlobeExtension({ layer: l.gl });
    const n = net!, mine = () => live.get(def.key) === l;
    const keep = (p: Promise<() => void>) => p.then((off) => { if (mine()) l.off.push(off); else off(); }, (e) => console.warn(def.key, e));
    const onMeta = (b: Uint8Array) => {
      const meta = json(b);
      if (!mine() || !meta || typeof meta !== 'object') return;
      l.meta = meta;
      if (def.key === 'radar') radar(l.meta);
      drawCredit();
      drawPanel();
    };
    // [cheesecake] meta first, so names are there when the first positions arrive
    keep(n.subscribe(`zw/${def.key}/meta`, onMeta));
    n.get(`zw/${def.key}/meta`).then((b) => { if (b) onMeta(b); }, () => {});
    keep(n.subscribe(`zw/${def.key}/pos`, (bytes) => {
      if (!mine()) return;
      const buf = bytes.slice().buffer;
      worker.postMessage({ key: def.key, buf }, [buf]);
    }));
  }
  function stop(key: string) {
    const l = live.get(key);
    if (!l) return;
    live.delete(key);
    l.off.forEach((off) => off());
    l.remove?.();
    if (key === 'radar') radarOff();
    if (selected?.key === key) select(null);
    if (hover?.key === key) hover = null;
  }
  worker.onmessage = (e: MessageEvent<Positions & { key: string }>) => {
    const l = live.get(e.data.key);
    if (!l) return;
    const chosen = l.selected >= 0 ? l.pos?.ids[l.selected] : undefined;
    l.pos = { t: e.data.t, ids: e.data.ids, data: e.data.data };
    l.changed = true;
    l.index.clear();
    for (let i = 0; i < l.pos.ids.length; i++) l.index.set(l.pos.ids[i], i);
    if (chosen !== undefined) l.selected = l.index.get(chosen) ?? -1;
    stale(l);
    if (selected?.key === e.data.key) moved();
    nearby();
    drawPanel();
    map.triggerRepaint();
  };

  // [cheesecake] fade after three refresh periods, drop after ten
  function stale(l: Live) {
    if (!l.pos) return;
    const age = Date.now() / 1000 - l.pos.t;
    const alpha = age > Math.max(3 * l.def.period, 60) ? 0.35 : 1;
    if (age > Math.max(10 * l.def.period, 300) && l.pos.ids.length) { l.pos = { t: l.pos.t, ids: new Uint32Array(), data: new Float32Array() }; l.index.clear(); l.selected = -1; l.changed = true; map.triggerRepaint(); }
    if (alpha !== l.alpha) { l.alpha = alpha; map.triggerRepaint(); }
  }

  // ---- items
  function where({ key, id }: Ref) {
    const l = live.get(key), i = l?.index.get(id);
    if (!l?.pos || i === undefined) return null;
    const [lng0, lat0, alt, heading, speed] = l.pos.data.subarray(i * STRIDE, i * STRIDE + STRIDE);
    const [lng, lat] = advance(lng0, lat0, heading, speed, Math.min(l.def.period, Math.max(0, Date.now() / 1000 - l.pos.t)));
    return { l, i, lng, lat, alt, heading, speed };
  }
  const name = ({ key, id }: Ref) => text(live.get(key)?.meta[id]?.name) || `${key} ${id}`;
  const onScreen = (ref: Ref) => {
    const at = where(ref), c = map.getCanvas();
    return at?.l.gl.camera ? place(at.l.gl.camera, at.lng, at.lat, at.alt, c.clientWidth, c.clientHeight) : null;
  };
  function pick(x: number, y: number): Ref | null {
    let best: Ref | null = null;
    const near = { x, y, d: 9 * 9 };
    const c = map.getCanvas(), w = c.clientWidth, h = c.clientHeight;
    for (const [key, l] of live) {
      if (!l.pos || !l.gl.camera) continue;
      const { ids, data } = l.pos, dt = Math.min(l.def.period, Math.max(0, Date.now() / 1000 - l.pos.t));
      for (let i = 0, k = 0; i < ids.length; i++, k += STRIDE) {
        let lng = data[k], lat = data[k + 1];
        if (data[k + 3] >= 0) [lng, lat] = advance(lng, lat, data[k + 3], data[k + 4], dt);
        const at = place(l.gl.camera, lng, lat, data[k + 2], w, h, near);
        if (!at) continue;
        near.d = (at[0] - x) ** 2 + (at[1] - y) ** 2;
        best = { key, id: ids[i] };
      }
    }
    return best;
  }
  const offPick = addGlobeExtension({
    priority: 1,
    pick: (p) => {
      if (!running) return null;
      const hit = pick(p.x, p.y);
      if (hit) return () => select(hit);
      return selected ? () => select(null) : null;
    },
  });

  // ---- selection card
  const facts = make('dl'), more = make('details'), moreList = make('dl'), shot = make('img'), followBtn = make('button', '', 'Follow');
  more.append(make('summary', '', 'More'), moreList);
  function select(ref: Ref | null) {
    const old = selected && live.get(selected.key);
    if (old) old.selected = -1;
    selected = ref;
    follow = false;
    trail = [];
    drawTrail();
    clearInterval(picture);
    if (pictureUrl) URL.revokeObjectURL(pictureUrl);
    pictureUrl = '';
    card.hidden = !ref;
    card.replaceChildren();
    if (!ref) { map.triggerRepaint(); return; }
    const l = live.get(ref.key)!, meta = l.meta[ref.id] ?? {};
    l.selected = l.index.get(ref.id) ?? -1;
    const close = make('button', 'zworld-close', '×');
    close.setAttribute('aria-label', 'Close details');
    close.addEventListener('click', () => select(null));
    followBtn.type = close.type = 'button';
    followBtn.setAttribute('aria-pressed', 'false');
    card.append(close, make('h2', '', name(ref)), make('p', 'zworld-kind', l.def.label), facts, more, followBtn);
    more.open = false;
    const url = text(meta.url);
    if (url.startsWith('https://')) {
      const a = make('a', '', 'Open source page');
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      card.append(a);
    }
    if (ref.key === 'cameras') {
      shot.removeAttribute('src');
      shot.alt = 'Loading picture';
      card.append(shot);
      void look(ref);
      picture = window.setInterval(() => void look(ref), 60000);
    }
    moved();
    map.triggerRepaint();
  }
  async function look(ref: Ref) {
    const bytes = await net?.get(`zw/cameras/image/${ref.id}`, 12000).catch(() => null);
    if (selected !== ref) return;
    if (!bytes || bytes.length > 4e6 || bytes[0] !== 0xff || bytes[1] !== 0xd8) { shot.alt = 'No picture from this camera'; return; }
    if (pictureUrl) URL.revokeObjectURL(pictureUrl);
    pictureUrl = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }));
    shot.alt = `Live picture, ${name(ref)}`;
    shot.src = pictureUrl;
  }
  // [cheesecake] plain names only; a key not listed here is not shown
  const NAMES: Record<string, string> = {
    type: 'Type', mag: 'Magnitude', depth_km: 'Depth (km)', place: 'Place', time: 'Time', pack: 'Network', norad: 'NORAD number', group: 'Group',
    destination: 'Destination', mmsi: 'MMSI', operator: 'Operator', model: 'Model', zone: 'Zone', net: 'Launch time', status: 'Status', provider: 'Provider',
    pad: 'Pad', location: 'Location', frp_mw: 'Fire power (MW)', acquired_utc: 'Detected (UTC)', confidence: 'Confidence', satellite: 'Satellite',
  };
  const FOLDED: Record<string, string> = { hex: 'ICAO address', squawk: 'Squawk', registration: 'Registration' };
  const POINTS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const entries = (rows: [string, string][]) => rows.flatMap(([k, v]) => [make('dt', '', k), make('dd', '', v)]);
  function drawFacts() {
    if (!selected) return;
    const at = where(selected), meta = at?.l.meta[selected.id] ?? {};
    const value = (k: string) => (k === 'time' ? new Date(Number(meta[k]) * 1000).toLocaleString() : text(meta[k]).slice(0, 120));
    const named = (names: Record<string, string>): [string, string][] => Object.keys(names).flatMap((k) => (text(meta[k]) ? [[names[k], value(k)] as [string, string]] : []));
    const list: [string, string][] = [];
    if (at) {
      if (at.alt > 0) list.push(['Altitude', at.alt > 2e4 ? `${Math.round(at.alt / 1000)} km` : `${Math.round(at.alt)} m`]);
      if (at.speed > 0) list.push(['Speed', `${Math.round(at.speed * 3.6)} km/h`]);
      if (at.heading >= 0) list.push(['Heading', `${Math.round(at.heading * DEG) % 360}° ${POINTS[Math.round((at.heading * DEG) / 45) % 8]}`]);
    }
    list.push(...named(NAMES));
    if (at) {
      const moving = at.speed > 0 && at.heading >= 0;
      list.push(['Position', `${(at.lat * DEG).toFixed(3)}, ${(((at.lng * DEG + 540) % 360) - 180).toFixed(3)}${moving || meta.estimated ? ' (estimated)' : ''}`]);
      list.push(['Age', `${Math.max(0, Math.round(Date.now() / 1000 - at.l.pos!.t))} s`]);
    } else list.push(['Position', 'no longer reported']);
    list.push(['Source', text(meta.source) || 'unknown']);
    facts.replaceChildren(...entries(list));
    const rest = named(FOLDED);
    more.hidden = !rest.length;
    moreList.replaceChildren(...entries(rest));
  }
  function drawTrail() {
    const data = { type: 'Feature' as const, properties: {}, geometry: { type: 'LineString' as const, coordinates: trail } };
    const source = map.getSource('wx-trail') as GeoJSONSource | undefined;
    if (trail.length < 2) { if (source) { map.removeLayer('wx-trail'); map.removeSource('wx-trail'); } return; }
    if (source) return void source.setData(data);
    map.addSource('wx-trail', { type: 'geojson', data });
    map.addLayer({ id: 'wx-trail', type: 'line', source: 'wx-trail', paint: { 'line-color': host.colors().accent, 'line-width': 1.2, 'line-opacity': 0.7 } });
  }
  function moved() {
    drawFacts();
    const at = selected && where(selected);
    if (!at || !follow) return;
    let lng = at.lng * DEG;
    const last = trail[trail.length - 1];
    if (last) lng += 360 * Math.round((last[0] - lng) / 360); // [cheesecake] no line across the planet at 180
    if (!last || last[0] !== lng || last[1] !== at.lat * DEG) { trail.push([lng, at.lat * DEG]); if (trail.length > 600) trail.shift(); drawTrail(); }
    map.easeTo({ center: [at.lng * DEG, at.lat * DEG], duration: 300 });
  }
  followBtn.addEventListener('click', () => {
    follow = !follow;
    followBtn.setAttribute('aria-pressed', String(follow));
    moved();
  });

  // ---- search
  search.addEventListener('input', () => {
    const q = search.value.trim().toLowerCase(), found: Ref[] = [];
    if (q.length > 1) {
      for (const [key, l] of live) {
        for (const id of l.index.keys()) {
          const m = l.meta[id];
          if (found.length < 8 && m && [m.name, m.callsign, m.hex, m.registration, m.norad].some((v) => text(v).toLowerCase().includes(q))) found.push({ key, id });
        }
      }
    }
    results.replaceChildren(...found.map((ref) => {
      const li = make('li'), b = make('button', '', name(ref));
      b.type = 'button';
      b.append(make('small', '', live.get(ref.key)!.def.label));
      b.addEventListener('click', () => {
        const at = where(ref);
        if (!at) return;
        select(ref);
        map.flyTo({ center: [at.lng * DEG, at.lat * DEG], zoom: Math.max(map.getZoom(), at.alt > 2e4 ? 2.5 : 8) });
      });
      li.append(b);
      return li;
    }));
  });

  // ---- labels: hovered, selected, and a few near the centre at close range
  function nearby() {
    near = [];
    if (map.getZoom() < CLOSE_ZOOM) return;
    const c = map.getCenter(), lng = c.lng / DEG, lat = c.lat / DEG, k = Math.cos(lat) ** 2;
    const all: [number, Ref][] = [];
    const b = map.getBounds();
    for (const [key, l] of live) {
      if (!l.pos || l.def.size < 4) continue;
      const { ids, data } = l.pos;
      for (let i = 0; i < ids.length; i++) {
        const x = data[i * STRIDE], y = data[i * STRIDE + 1];
        if (b.contains([x * DEG, y * DEG])) all.push([(x - lng) ** 2 * k + (y - lat) ** 2, { key, id: ids[i] }]);
      }
    }
    near = all.sort((a, z) => a[0] - z[0]).slice(0, LABELS).map((a) => a[1]);
  }
  const measure = new OffscreenCanvas(1, 1).getContext('2d')!;
  measure.font = '11px system-ui, sans-serif';
  function drawLabels() {
    const want = [selected, hover, ...near].filter((r): r is Ref => !!r).filter((r, i, a) => a.findIndex((o) => o.key === r.key && o.id === r.id) === i);
    const out: HTMLElement[] = [], taken: [number, number, number][] = [];
    for (const ref of want) {
      const at = onScreen(ref);
      if (!at) continue;
      const label = name(ref), width = measure.measureText(label).width;
      if (taken.some(([x, y, wide]) => at[0] < x + wide + 4 && x < at[0] + width + 4 && Math.abs(y - at[1]) < 14)) continue; // [cheesecake] selected and hovered come first
      taken.push([at[0], at[1], width]);
      const el = make('span', '', label);
      el.style.transform = `translate(${Math.round(at[0]) + 10}px, ${Math.round(at[1]) - 8}px)`;
      out.push(el);
    }
    if (out.length || labels.childElementCount) labels.replaceChildren(...out);
  }
  let hovering = 0;
  const onMove = (e: { point: { x: number; y: number } }) => {
    if (hovering || !running || !live.size || map.isMoving()) return;
    hovering = requestAnimationFrame(() => {
      hovering = 0;
      const hit = pick(e.point.x, e.point.y);
      if (hit?.id === hover?.id && hit?.key === hover?.key) return;
      hover = hit;
      map.getCanvas().style.cursor = hit ? 'pointer' : '';
      drawLabels();
    });
  };

  // ---- view, lifecycle
  function sendView() {
    viewTimer = 0;
    if (!net || !enabled.size) return;
    const c = map.getCenter(), z = map.getZoom(), box = map.getCanvas();
    const metres = (40075016 * Math.cos(c.lat / DEG)) / (512 * 2 ** z);
    const view = JSON.stringify({ lat: +c.lat.toFixed(3), lng: +((((c.lng + 540) % 360) - 180)).toFixed(3), radius_nm: Math.round(Math.min(5000, Math.max(1, (metres * Math.hypot(box.clientWidth, box.clientHeight)) / 2 / 1852))), zoom: +z.toFixed(1) });
    if (view !== sentView) net.put('zw/view', (sentView = view));
  }
  const viewSoon = () => { if (net && !viewTimer) viewTimer = window.setTimeout(sendView, 1000); };
  // [cheesecake] interpolation repaints only as often as something can move half a pixel
  function animate() {
    tick = 0;
    if (!net || !enabled.size) return;
    const metres = (40075016 * Math.cos(map.getCenter().lat / DEG)) / (512 * 2 ** map.getZoom());
    const fastest = enabled.has('satellites') || enabled.has('starlink') ? 7800 : enabled.has('aircraft') || enabled.has('military') ? 300 : 15;
    map.triggerRepaint();
    tick = window.setTimeout(animate, Math.min(1000, Math.max(33, (500 * metres) / fastest)));
  }

  function disconnect() {
    generation++;
    for (const key of [...live.keys()]) stop(key);
    net?.close();
    net = null;
    connecting = service = false;
    status.clear();
    sentView = '';
    clearTimeout(tick); clearTimeout(viewTimer); clearInterval(sweep); clearTimeout(retry);
    tick = viewTimer = 0;
    hover = null;
    near = [];
    labels.replaceChildren();
    credit.hidden = allCredit.hidden = true;
  }
  async function connect() {
    const mine = ++generation;
    connecting = true;
    try {
      const n = await openNet();
      if (mine !== generation) return n.close();
      net = n;
      problem = '';
      const onStatus = (b: Uint8Array) => {
        for (const [k, v] of Object.entries(json(b) ?? {})) status.set(k, v as Status);
        drawPanel();
      };
      await n.alive((on) => { service = on; drawPanel(); if (on) { sentView = ''; viewSoon(); } });
      await n.subscribe('zw/status', onStatus);
      n.get('zw/status').then((b) => { if (b) { service = true; onStatus(b); } }, () => {});
      sweep = window.setInterval(() => { live.forEach(stale); drawFacts(); }, 1000);
    } catch (e) {
      if (mine !== generation) return;
      console.warn('world', e);
      problem = 'No connection to the router';
      retry = window.setTimeout(() => { connecting = false; sync(); }, 5000);
      drawPanel();
      return;
    }
    connecting = false;
    sync();
  }
  // [cheesecake] the only place that decides what is subscribed
  function sync() {
    if (!running || stopped || document.hidden || !(open || enabled.size)) {
      disconnect();
      if (selected) select(null);
      return;
    }
    if (!net) { if (!connecting) void connect(); drawPanel(); return; }
    for (const def of LAYERS) {
      if (enabled.has(def.key) && !live.has(def.key)) start(def);
      else if (!enabled.has(def.key)) stop(def.key);
    }
    sentView = '';
    sendView();
    clearTimeout(tick);
    animate();
    drawPanel();
    drawCredit();
  }

  const onVisible = () => sync();
  document.addEventListener('visibilitychange', onVisible);
  const unfollow = () => { if (follow) followBtn.click(); };
  map.on('dragstart', unfollow);
  map.on('move', viewSoon);
  map.on('moveend', nearby);
  map.on('render', drawLabels);
  map.on('mousemove', onMove);

  return {
    resume() { stopped = false; },
    toggle() {
      open = panel.hidden;
      panel.hidden = !open;
      host.button.setAttribute('aria-expanded', String(open));
      sync();
    },
    running(on) {
      if (on === running) return;
      running = on;
      sync();
    },
    theme() { theme(); map.triggerRepaint(); },
    dispose() {
      running = false;
      disconnect();
      offPick();
      worker.terminate();
      document.removeEventListener('visibilitychange', onVisible);
      map.off('dragstart', unfollow); map.off('move', viewSoon); map.off('moveend', nearby); map.off('render', drawLabels); map.off('mousemove', onMove);
      for (const e of [panel, card, credit, labels]) e.remove();
    },
  };
}
