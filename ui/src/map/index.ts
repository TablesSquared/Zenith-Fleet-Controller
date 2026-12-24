// [cheesecake] map engine: MapApi plus the built-in map panel
import type { Api, Geo, MapApi, MapLayer, MapView, Panel, Pose, Robot, StatusLevel } from '../api';
import { AutoFit, fitAll, type Placed } from './autofit';
import { attachControls, type Controls } from './controls';
import { writable, STALE_MS, type BaseApi, type Colors, type Core } from './core';
import { scanPoints, tileCells, tileHeader } from './decode';
import { PoseTrack } from './interp';
import type { Globe, Site } from './globe'; // [cheesecake] type only: the chunk loads on first zoom-out
import { builtinLayers, gridCorners, symbolRadius } from './layers';
import { TileStore, validMeta } from './store';
import { clampScale, MIN_SCALE, sizeWithin, toScreen, toWorld, zoomAt, type Insets } from './view';
import './map.css';

const TRAIL_STEP = 0.05, TRAIL_MAX = 300, FLY_MS = 300;
const STREETS_URL = 'https://tiles.openfreemap.org/styles/dark';
const WORST: StatusLevel[] = ['estop', 'warning', 'offline', 'other', 'piloting', 'navigating', 'moving', 'idle'];
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// [cheesecake] extras for the shell (not in api.ts): they act on the map made last
export interface MapExtras {
  setInsets(insets: Insets): void;                              // px covered by floating cards
  goTo(robotId: string, done?: (sent: boolean) => void): boolean; // goal mode; false = robot cannot take goals
  robotScreen(robotId: string): { x: number; y: number; r: number } | null; // drawn (interpolated) position
  hideName(robotId: string | null): void;                                     // while a menu covers it
  onFrame(fn: () => void): () => void;                          // after every drawn frame
}
let current: MapExtras | null = null;
export const setInsets: MapExtras['setInsets'] = (insets) => current?.setInsets(insets);
export const goTo: MapExtras['goTo'] = (id, done) => current?.goTo(id, done) ?? false;
export const robotScreen: MapExtras['robotScreen'] = (id) => current?.robotScreen(id) ?? null;
export const hideName: MapExtras['hideName'] = (id) => current?.hideName(id);
export const onFrame: MapExtras['onFrame'] = (fn) => current?.onFrame(fn) ?? (() => {});

export function createMap(base: BaseApi): { api: MapApi; panel: Panel } {
  const layers: MapLayer[] = [];
  const viewStore = writable<MapView>({ x: 0, y: 0, scale: 50 });
  const signatures = new Map<string, string>();
  let canvas: HTMLCanvasElement | null = null;
  let controls: Controls | null = null;
  let full: Api;
  let raf = 0, last = 0;
  const auto = new AutoFit();
  let insets: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
  const frameSubs = new Set<() => void>();
  let globe: Globe | null = null, inGeo = false, loading = false, warned = 0, failedAt = -Infinity;
  let host: HTMLElement | null = null;
  let source: string | null = null, offSource: (() => void)[] = [];
  const scanSubs = new Map<string, () => void>();
  // [cheesecake] motion state: at most one of fly, fling, zoom runs
  let fly: { from: MapView; to: MapView; start: number } | null = null;
  let fling: { vx: number; vy: number } | null = null;
  let zoom: { sx: number; sy: number; to: number } | null = null;

  const core: Core = {
    api: base,
    view: viewStore.get(),
    size: { w: 0, h: 0 },
    colors: {} as Colors,
    tiles: new TileStore(),
    frame: writable<string | null>(null),
    follow: writable<string | null>(null),
    tracks: new Map(), trails: new Map(), scans: new Map(), sent: new Map(),
    plan: null,
    goalFor: null,
    hidden: new Set(base.settings.get<string[]>('map.hidden', [])),
    invalidate: () => { if (!raf && canvas) raf = requestAnimationFrame(render); },
    robotsInFrame: () => {
      const f = core.frame.get();
      return [...base.robots.get().values()].filter((r) => f === null || r.info?.map_frame === f);
    },
    pose: (id, now) => core.tracks.get(id)?.at(now) ?? null,
  };

  const setView = (v: MapView) => { core.view = v; core.invalidate(); };
  const stopSliding = () => { fly = fling = zoom = null; };
  const stopMotion = () => { stopSliding(); auto.stop(); }; // [cheesecake] any user input wins over the auto fit

  function step(now: number, dt: number): boolean {
    let busy = false;
    if (fly) {
      const k = Math.min(1, (now - fly.start) / FLY_MS), e = 1 - (1 - k) ** 3, { from, to } = fly;
      core.view = { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, scale: from.scale * (to.scale / from.scale) ** e };
      if (k === 1) fly = null; else busy = true;
    }
    if (fling) {
      const v = core.view;
      core.view = { ...v, x: v.x - fling.vx * dt / v.scale, y: v.y + fling.vy * dt / v.scale };
      const decay = Math.exp(-dt / 250);
      fling.vx *= decay; fling.vy *= decay;
      if (Math.hypot(fling.vx, fling.vy) < 0.02) fling = null; else busy = true;
    }
    if (zoom) {
      let next = core.view.scale * (zoom.to / core.view.scale) ** (1 - Math.exp(-dt / 50));
      if (reducedMotion() || Math.abs(next / zoom.to - 1) < 0.003) next = zoom.to;
      const followed = core.follow.get() !== null;
      core.view = zoomAt(core.view, core.size, followed ? core.size.w / 2 : zoom.sx, followed ? core.size.h / 2 : zoom.sy, next);
      if (next === zoom.to) zoom = null; else busy = true;
    }
    const id = fly ? null : core.follow.get();
    const p = id && core.pose(id, now);
    if (p) core.view = { ...core.view, x: p.x, y: p.y };
    return busy;
  }

  function render(now: number) {
    raf = 0;
    if (!canvas || inGeo) return;
    const ratio = Math.min(2, devicePixelRatio || 1);
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    core.size = sizeWithin(w, h, insets);
    const bw = Math.round(w * ratio), bh = Math.round(h * ratio);
    if (canvas.width !== bw || canvas.height !== bh) { canvas.width = bw; canvas.height = bh; }
    const grid = core.tiles.current, gm = grid?.meta;
    if (auto.due(core.size, gm ? `${gm.epoch} ${gm.width}x${gm.height} ${gm.origin.x},${gm.origin.y},${gm.origin.yaw} ${grid!.known?.map((c) => Math.round(c * gm.resolution))}` : '', placed().map((p) => p.id))) core.view = fitView() ?? core.view;
    let busy = step(now, last ? Math.min(now - last, 50) : 16);
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.fillStyle = core.colors.bg;
    ctx.fillRect(0, 0, w, h);
    const view = core.view, size = core.size;
    const draw = { ctx, view, width: w, height: h, now, frame: core.frame.get() ?? '', toScreen: (x: number, y: number) => toScreen(view, size, x, y) };
    for (const layer of layers) {
      if (core.hidden.has(layer.id)) continue;
      ctx.save();
      try { busy = layer.draw(draw, full) === true || busy; }
      catch (e) { core.hidden.add(layer.id); console.error(`map layer ${layer.id} disabled`, e); } // [cheesecake] a bad plugin must not freeze the map
      ctx.restore();
    }
    controls?.frame(now);
    viewStore.set(core.view);
    frameSubs.forEach((fn) => fn()); // [cheesecake] same frame as the drawing, so overlays do not lag
    last = busy ? now : 0;
    if (busy) core.invalidate();
  }

  // [cheesecake] one publisher feeds the shared map: the focused robot if it has slam, else lowest id online
  function pickSource(): string | null {
    const able = core.robotsInFrame().filter((r) => r.online && r.info?.features.includes('slam')).map((r) => r.id).sort();
    const tab = base.tabs.active.get(), sel = [...base.selection.get()].pop();
    return [tab, sel].find((id) => id && able.includes(id)) ?? able[0] ?? null;
  }

  function subscribeMap(id: string) {
    let alive = true, force = true;
    const frame = core.frame.get();
    const onTile = async (data: Uint8Array, key: string) => {
      const m = /map\/tile\/(\d+)\/(\d+)$/.exec(key), head = tileHeader(data);
      const grid = core.tiles.newest;
      if (!m || !head || !grid || head.epoch !== grid.meta.epoch || !grid.newer(+m[1], +m[2], head.rev)) return;
      const cells = await tileCells(data, head);
      if (alive && cells && core.tiles.put(+m[1], +m[2], head.epoch, head.rev, head.w, head.h, cells, performance.now())) core.invalidate();
    };
    const fetch = (suffix: string, fn: (data: Uint8Array, key: string) => void) =>
      base.query(suffix, id).then((all) => { if (alive) all.forEach((s) => fn(s.data, s.key)); }, () => {});
    const onMeta = (data: Uint8Array) => {
      let meta: unknown;
      try { meta = JSON.parse(new TextDecoder().decode(data)); } catch { return; }
      if (!validMeta(meta) || (frame !== null && meta.frame !== frame)) return;
      if (core.tiles.meta(meta, performance.now(), force)) {
        force = false;
        void fetch('map/tile/**', onTile);
        setTimeout(() => core.invalidate(), 1600); // [cheesecake] staged swap deadline
      }
      core.invalidate();
    };
    const subs = [base.subscribe('map/meta', id, onMeta), base.subscribe('map/tile/**', id, onTile)];
    void fetch('map/meta', onMeta);
    return [() => { alive = false; }, ...subs];
  }

  function syncSubscriptions() {
    if (!canvas) return;
    const next = pickSource();
    if (next !== source) {
      offSource.forEach((off) => off());
      offSource = next ? subscribeMap(next) : [];
      source = next;
    }
    const want = new Set(core.hidden.has('scan') ? [] : core.robotsInFrame().filter((r) => r.online).map((r) => r.id));
    for (const [id, off] of scanSubs) if (!want.has(id)) { off(); scanSubs.delete(id); core.scans.delete(id); }
    for (const id of want) {
      if (scanSubs.has(id)) continue;
      scanSubs.set(id, base.subscribe('scan', id, (data) => {
        const points = scanPoints(data);
        if (points) { core.scans.set(id, { points, at: performance.now() }); core.invalidate(); }
      }));
    }
  }

  const frames = () => [...new Set([...base.robots.get().values()].map((r) => r.info?.map_frame).filter((f): f is string => !!f))].sort();

  function onRobots(robots: ReadonlyMap<string, Robot>) {
    let changed = false;
    for (const r of robots.values()) {
      const p: Pose | null | undefined = r.state?.pose;
      if (p) {
        const track = core.tracks.get(r.id);
        const sig = `${r.receivedAt}`;
        if (!track) core.tracks.set(r.id, new PoseTrack(p, r.receivedAt));
        else if (signatures.get(`t${r.id}`) !== sig) track.push(p, r.receivedAt);
        signatures.set(`t${r.id}`, sig);
        const trail = core.trails.get(r.id) ?? [];
        const tail = trail[trail.length - 1];
        if (!tail || Math.hypot(p.x - tail[0], p.y - tail[1]) >= TRAIL_STEP) {
          trail.push([p.x, p.y]);
          if (trail.length > TRAIL_MAX) trail.shift();
          core.trails.set(r.id, trail);
        }
      } else core.tracks.delete(r.id);
      // [cheesecake] redraw only when something visible changed
      const look = [p?.x, p?.y, p?.yaw, r.online, r.state?.estop, r.state?.stop_reason, r.state?.operator, r.state?.nav, r.path.length, r.path.at(-1), r.info?.name].join();
      if (signatures.get(r.id) !== look) { signatures.set(r.id, look); changed = true; }
    }
    for (const id of core.tracks.keys()) if (!robots.has(id)) { core.tracks.delete(id); changed = true; }
    if (core.frame.get() === null) core.frame.set(frames()[0] ?? null);
    syncSubscriptions();
    if (inGeo) globe?.refresh();
    if (changed) core.invalidate();
  }

  // [cheesecake] geographic view: a site is a map frame anchored by any of its robots' geo
  const valid = (g: Geo | null | undefined): g is Geo => !!g && Math.abs(g.lat) < 85 && Math.abs(g.lng) <= 180 && Number.isFinite(g.heading);
  function grouped() {
    const groups = new Map<string, Robot[]>();
    for (const r of [...base.robots.get().values()].sort((a, b) => a.id.localeCompare(b.id))) {
      const key = r.info?.map_frame ?? '';
      groups.set(key, [...(groups.get(key) ?? []), r]);
    }
    return [...groups].map(([frame, robots]) => ({ frame, robots, geo: robots.map((r) => r.info?.geo).find(valid) }));
  }
  const sites = (): Site[] => grouped().flatMap(({ frame, robots, geo }) => geo ? [{
    frame, geo, name: frame || robots[0].info?.name || robots[0].id, count: robots.length,
    worst: WORST[Math.min(...robots.map((r) => WORST.indexOf(full.status(r).level)).filter((n) => n >= 0), WORST.length - 1)],
  }] : []);
  const notPlaced = () => grouped().filter((g) => !g.geo).flatMap((g) => g.robots.map((r) => r.info?.name ?? r.id));

  function leaveGlobe() {
    if (!inGeo) return;
    inGeo = false;
    globe?.leave();
    core.invalidate();
  }
  function dropGlobe(why: string) {
    failedAt = performance.now();
    inGeo = false;
    globe?.dispose();
    globe = null;
    base.toast('warn', `Globe unavailable: ${why}`);
    core.invalidate();
  }
  async function enterGlobe() {
    const frame = core.frame.get() ?? '';
    const placed = () => sites().some((s) => s.frame === frame);
    if (loading || !host || performance.now() - failedAt < 10000) return; // [cheesecake] one toast per failure, not per wheel tick
    if (!placed()) {
      if (performance.now() - warned > 5000) { warned = performance.now(); base.toast('info', `Not placed on the globe: set robot.geo (${notPlaced().join(', ') || 'no robots'})`); }
      return;
    }
    loading = true;
    const into = host;
    try {
      if (!globe) {
        const { createGlobe } = await import('./globe');
        const made = await createGlobe(into, {
          colors: () => core.colors, sites, notPlaced,
          piloting: () => base.piloted.get().size > 0,
          streets: base.settings.get('map.streets', false),
          streetsUrl: base.settings.get('map.streetsUrl', STREETS_URL),
          zoom: (factor, sx, sy) => zoomTo(sx, sy, factor),
          back,
          openSite(key) {
            const view = key === (core.frame.get() ?? '') ? fitView() : null;
            const robots = grouped().find((g) => g.frame === key)?.robots.flatMap((r) => r.state?.pose ?? []) ?? [];
            const mid = robots.length ? robots.reduce((a, p) => ({ x: a.x + p.x / robots.length, y: a.y + p.y / robots.length }), { x: 0, y: 0 }) : { x: 0, y: 0 };
            globe?.flyDown(key, atScreen(view ?? { ...mid, scale: 20 }));
          },
          exit(view, key) {
            core.frame.set(key || null);
            auto.stop();
            core.view = fromScreen({ ...view, scale: clampScale(view.scale) });
            leaveGlobe();
          },
          saveStreets: (on) => base.settings.set('map.streets', on),
          fail: dropGlobe,
          warn: (text) => base.toast('warn', text),
        });
        if (host !== into) return made.dispose(); // [cheesecake] unmounted while loading
        globe = made;
      }
      if (host !== into || !placed()) return;
      stopMotion();
      core.follow.set(null);
      core.plan = null;
      inGeo = true;
      globe.enter(atScreen(core.view), frame);
    } catch (e) { dropGlobe(e instanceof Error ? e.message : String(e)); }
    finally { loading = false; }
  }

  // [cheesecake] the globe centres on the whole screen, the metric view on the free area
  const atScreen = (v: MapView): MapView => { const [x, y] = toWorld(v, core.size, core.size.w / 2, core.size.h / 2); return { x, y, scale: v.scale }; };
  const fromScreen = (v: MapView): MapView => {
    const { w, h, cx = w / 2, cy = h / 2 } = core.size;
    return { x: v.x + (cx - w / 2) / v.scale, y: v.y - (cy - h / 2) / v.scale, scale: v.scale };
  };
  function applyInsets() {
    for (const [side, px] of Object.entries(insets)) host?.style.setProperty(`--zi-${side}`, `${px}px`);
  }

  function zoomTo(sx: number, sy: number, factor: number) {
    if (inGeo) return globe?.zoomBy(factor, sx, sy);
    const from = zoom?.to ?? core.view.scale;
    if (factor < 1 && from <= MIN_SCALE * 1.001) return void enterGlobe(); // [cheesecake] past the metric limit
    fly = fling = null;
    auto.stop();
    zoom = { sx, sy, to: clampScale(from * factor) };
    core.invalidate();
  }

  const placed = (): Placed[] => core.robotsInFrame().flatMap((r) => r.state?.pose ? [{ id: r.id, pose: r.state.pose, radius: r.info?.footprint_radius ?? 0.2 }] : []);
  const fitView = (): MapView | null => fitAll({ w: core.size.w - insets.left - insets.right, h: core.size.h - insets.top - insets.bottom }, core.tiles.current ? gridCorners(core.tiles.current) : [], placed());
  function back() {
    globe?.flyDown(core.frame.get() ?? '', atScreen(fitView() ?? { ...core.view, scale: 20 }));
  }

  const frameOf = (id: string) => base.robots.get().get(id)?.info?.map_frame;
  core.frame.subscribe(() => {
    core.tiles = new TileStore(); // [cheesecake] never show one frame's map under another
    core.plan = null;
    auto.start();
    source = null;
    offSource.forEach((off) => off());
    offSource = [];
    syncSubscriptions();
    core.invalidate();
  });
  core.follow.subscribe((id) => { if (id) auto.stop(); core.invalidate(); });
  base.robots.subscribe(onRobots);
  base.selection.subscribe((sel) => { core.plan = null; if (core.goalFor && !sel.has(core.goalFor.id)) core.goalFor.end(false); syncSubscriptions(); core.invalidate(); });
  base.piloted.subscribe(() => { if (inGeo) globe?.refresh(); core.invalidate(); });
  base.tabs.active.subscribe((tab) => {
    leaveGlobe();
    const f = frameOf(tab);
    if (f) core.frame.set(f);
    core.plan = null;
    core.goalFor?.end(false);
    syncSubscriptions();
    core.invalidate();
  });

  const mapApi: MapApi = {
    frame: core.frame,
    view: viewStore,
    follow: core.follow,
    addLayer(layer) {
      layers.push(layer);
      layers.sort((a, b) => a.order - b.order);
      controls?.layers();
      core.invalidate();
      return () => {
        const i = layers.indexOf(layer);
        if (i >= 0) layers.splice(i, 1);
        controls?.layers();
        core.invalidate();
      };
    },
    invalidate: () => core.invalidate(),
    toWorld: (sx, sy) => toWorld(core.view, core.size, sx, sy),
    toScreen: (x, y) => toScreen(core.view, core.size, x, y),
    flyTo(x, y, scale = core.view.scale) {
      leaveGlobe();
      stopMotion();
      core.follow.set(null);
      const to = { x, y, scale: clampScale(scale) };
      if (reducedMotion() || !canvas) return setView(to);
      fly = { from: core.view, to, start: performance.now() };
      core.invalidate();
    },
    flyToRobot(id) {
      const p = base.robots.get().get(id)?.state?.pose;
      if (!p) return false;
      const f = frameOf(id);
      if (inGeo && sites().some((s) => s.frame === (f ?? ''))) {
        globe?.flyDown(f ?? '', atScreen({ x: p.x, y: p.y, scale: Math.max(core.view.scale, 40) }));
        return true;
      }
      leaveGlobe();
      if (f) core.frame.set(f);
      mapApi.flyTo(p.x, p.y);
      return true;
    },
    fit() {
      if (inGeo) return back();
      stopMotion();
      core.follow.set(null);
      auto.start(); // [cheesecake] fit all keeps fitting until the next pan or zoom
      core.invalidate();
      const view = fitView();
      if (view) setView(view);
    },
  };
  builtinLayers(core).forEach((l) => mapApi.addLayer(l));

  const readColors = () => {
    const style = getComputedStyle(document.documentElement);
    const names = ['bg', 'surface', 'raised', 'line', 'text', 'muted', 'accent', 'warn', 'danger', 'map-free', 'map-wall', 'map-unknown'] as const;
    core.colors = Object.fromEntries(names.map((n) => [n, style.getPropertyValue(`--${n}`).trim()])) as unknown as Colors;
    core.invalidate();
    globe?.theme();
  };

  const panel: Panel = {
    id: 'map', title: 'Map', slot: 'center', scope: 'both', order: 0,
    mount(el, api) {
      full = api;
      const root = document.createElement('div');
      root.className = 'zmap';
      const own = document.createElement('canvas');
      own.tabIndex = 0;
      own.setAttribute('aria-label', 'Map. Arrows pan.');
      root.append(own);
      el.append(root);
      canvas = own;
      host = root;
      core.size = sizeWithin(own.clientWidth, own.clientHeight, insets);
      applyInsets();
      readColors();
      controls = attachControls(core, root, own, {
        map: mapApi, layers, frames, stopMotion, setView, mapSource: () => source, syncSubscriptions, zoomTo,
        inGeo: () => inGeo,
        geoPan: (dx, dy) => globe?.pan(dx, dy),
        fling(vx, vy) { if (!reducedMotion()) { fling = { vx, vy }; core.invalidate(); } },
      });
      const resize = new ResizeObserver(() => { if (inGeo) globe?.resize(); else core.invalidate(); });
      resize.observe(own);
      const theme = new MutationObserver(readColors);
      for (const node of [document.documentElement, document.body]) theme.observe(node, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
      const scheme = matchMedia('(prefers-color-scheme: dark)');
      scheme.addEventListener('change', readColors);
      // [cheesecake] ages move without new data
      const clock = setInterval(() => {
        controls?.tick(performance.now());
        if (core.robotsInFrame().some((r) => performance.now() - r.receivedAt > STALE_MS)) core.invalidate();
      }, 500);
      onRobots(base.robots.get());
      core.invalidate();
      const mine = controls;
      return () => {
        mine.dispose();
        resize.disconnect();
        theme.disconnect();
        scheme.removeEventListener('change', readColors);
        clearInterval(clock);
        root.remove();
        if (canvas !== own) return;
        cancelAnimationFrame(raf);
        raf = 0;
        canvas = null;
        controls = null;
        host = null;
        inGeo = false;
        globe?.dispose();
        globe = null;
        stopMotion();
        offSource.forEach((off) => off());
        offSource = [];
        source = null;
        scanSubs.forEach((off) => off());
        scanSubs.clear();
      };
    },
  };

  current = {
    setInsets(next) {
      const before = core.size;
      insets = next;
      if (before.w) { // [cheesecake] keep the picture still; only later fits and glides use the new centre
        core.size = sizeWithin(before.w, before.h, insets);
        const [x, y] = toWorld(core.view, before, core.size.cx!, core.size.cy!);
        stopSliding();
        core.view = { ...core.view, x, y };
      }
      applyInsets();
      core.invalidate();
    },
    goTo(id, done) {
      const r = base.robots.get().get(id);
      if (!canvas || !r?.online || !r.info?.features.includes('nav') || !r.state?.pose) return false;
      leaveGlobe();
      if (r.info.map_frame) core.frame.set(r.info.map_frame);
      core.goalFor?.end(false);
      core.plan = null;
      core.goalFor = { id, end: (sent) => { if (core.goalFor?.id !== id) return; core.goalFor = null; core.plan = null; core.invalidate(); done?.(sent); } };
      canvas.focus({ preventScroll: true });
      core.invalidate();
      return true;
    },
    hideName(id) { core.unlabelled = id; core.invalidate(); },
    robotScreen(id) {
      const p = core.pose(id, performance.now()), r = base.robots.get().get(id);
      if (!p || !r || (core.frame.get() !== null && r.info?.map_frame !== core.frame.get())) return null;
      const [x, y] = toScreen(core.view, core.size, p.x, p.y);
      return { x, y, r: symbolRadius(r.info?.footprint_radius ?? 0.2, core.view.scale, base.selection.get().has(id)) };
    },
    onFrame(fn) { frameSubs.add(fn); return () => { frameSubs.delete(fn); }; },
  };

  return { api: mapApi, panel };
}
