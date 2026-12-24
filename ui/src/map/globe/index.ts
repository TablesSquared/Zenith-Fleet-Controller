// [cheesecake] lazy chunk: MapLibre globe, offline coastline, opt-in streets, site pins
import * as gl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import coastUrl from 'world-atlas/countries-50m.json?url';
import type { Geo, MapView, StatusLevel } from '../../api';
import type { Colors } from '../core';
import { extensions, pickAt, watchExtensions, type GlobeExtension } from './hooks';
import { bearingAt, EXIT_SCALE, geoToMetric, metricToGeo, zoomFor } from './project';
import { streetStyle, type Palette } from './style';
import { topoFeatures } from './topo';
import './globe.css';

export interface Site { frame: string; name: string; geo: Geo; count: number; worst: StatusLevel }
export interface GlobeHost {
  colors(): Colors;
  sites(): Site[];
  notPlaced(): string[];
  streets: boolean;
  streetsUrl: string;
  zoom(factor: number, sx: number, sy: number): void;
  back(): void;
  openSite(frame: string): void;
  exit(view: MapView, frame: string): void;
  saveStreets(on: boolean): void;
  fail(why: string): void;   // [cheesecake] WebGL gone: show the metric map
  warn(text: string): void;
}
export interface Globe {
  enter(view: MapView, frame: string): void;
  leave(): void;
  zoomBy(factor: number, sx: number, sy: number): void;
  pan(dx: number, dy: number): void;
  flyDown(frame: string, view: MapView): void;
  refresh(): void;
  theme(): void;
  resize(): void;
  dispose(): void;
}

const NEAR_M = 1000, FLY_MS = 350;
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// [cheesecake] css colour, optionally blended over another (opaque, so road joins do not dot)
function rgb(css: string, over = css, k = 1): string {
  const c = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })!;
  c.fillStyle = over;
  c.fillRect(0, 0, 1, 1);
  c.globalAlpha = k;
  c.fillStyle = css;
  c.fillRect(0, 0, 1, 1);
  const [r, g, b] = c.getImageData(0, 0, 1, 1).data;
  return `rgb(${r},${g},${b})`;
}

export async function createGlobe(root: HTMLElement, host: GlobeHost): Promise<Globe> {
  if (!document.createElement('canvas').getContext('webgl2')) throw new Error('WebGL 2 is not available');
  gl.setWorkerUrl(workerUrl);
  const coast = topoFeatures(await (await fetch(coastUrl)).json(), 'countries');
  const palette = (): Palette => {
    const c = host.colors();
    return { land: rgb(c['map-free']), water: rgb(c['map-unknown']), road: rgb(c.muted, c['map-free'], 0.45), major: rgb(c.muted, c['map-free'], 0.75), motorway: rgb(c.text, c['map-free'], 0.7), building: rgb(c.text, c['map-free'], 0.04), border: rgb(c.muted, c['map-free'], 0.35), text: rgb(c.muted), halo: rgb(c.bg) };
  };

  const el = document.createElement('div');
  el.className = 'zglobe';
  const box = document.createElement('div');
  box.className = 'zglobe-map';
  const tools = document.createElement('div');
  tools.className = 'zmap-tools';
  const note = document.createElement('div');
  note.className = 'zglobe-note';
  el.append(box, tools, note);
  root.append(el);

  const p = palette();
  let map: gl.Map;
  try {
    map = new gl.Map({
      container: box, center: [0, 0], zoom: 1, maxZoom: 19, attributionControl: false, trackResize: false,
      dragRotate: false, scrollZoom: false, boxZoom: false, doubleClickZoom: false, touchZoomRotate: false, touchPitch: false, keyboard: false, pitchWithRotate: false,
      style: {
        version: 8, projection: { type: 'globe' },
        sources: { coast: { type: 'geojson', data: coast } },
        layers: [
          { id: 'sea', type: 'background', paint: { 'background-color': p.water } },
          { id: 'land', type: 'fill', source: 'coast', paint: { 'fill-color': p.land } },
          { id: 'shore', type: 'line', source: 'coast', paint: { 'line-color': p.major, 'line-width': 0.7 } },
        ],
      },
    });
    map.addControl(new gl.AttributionControl({ compact: false }), 'bottom-right');
    await new Promise<void>((done, failed) => {
      const timer = setTimeout(() => failed(new Error('globe did not load')), 15000);
      map.once('load', () => { clearTimeout(timer); done(); });
    });
  } catch (e) { el.remove(); throw e; }

  let active = false, frame = '', flight = 0;
  let streets = host.streets, styleLoad = 0, loadedTile = false, errors = 0, watchdog = 0;
  const pins = new Map<string, gl.Marker>();

  const button = (text: string, label: string, click: () => void) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    b.title = label;
    b.setAttribute('aria-label', label);
    b.addEventListener('click', click);
    tools.append(b);
    return b;
  };
  const size = () => [el.clientWidth / 2, el.clientHeight / 2] as const;
  if (matchMedia('(pointer: coarse)').matches) {
    button('−', 'Zoom out', () => host.zoom(1 / 1.5, ...size()));
    button('+', 'Zoom in', () => host.zoom(1.5, ...size()));
  }
  const streetBtn = button('Streets', 'Load street map (the tile server sees which area is on screen)', () => {
    streets = !streets;
    host.saveStreets(streets);
    void applyStreets();
  });
  button('Back to robots', 'Back to robots', () => host.back());

  // [cheesecake] streets: nothing is requested until switched on
  function removeStreets() {
    styleLoad++;
    clearTimeout(watchdog);
    for (const l of map.getStyle().layers) if (l.id.startsWith('st-')) map.removeLayer(l.id);
    for (const id of Object.keys(map.getStyle().sources)) if (id.startsWith('st-')) map.removeSource(id);
    streetBtn.setAttribute('aria-pressed', 'false');
  }
  function streetsFailed() {
    removeStreets();
    streets = false; // [cheesecake] saved choice stays, retried next session or on click
    host.warn('Street tiles unavailable, showing coastline');
  }
  async function applyStreets() {
    removeStreets();
    if (!streets) return;
    streetBtn.setAttribute('aria-pressed', 'true');
    const mine = ++styleLoad;
    loadedTile = false;
    errors = 0;
    try {
      const res = await fetch(host.streetsUrl, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(String(res.status));
      const s = streetStyle(await res.json(), new URL(host.streetsUrl, location.href).href, palette());
      if (mine !== styleLoad) return;
      if (s.glyphs) map.setGlyphs(s.glyphs);
      for (const [id, source] of Object.entries(s.sources)) map.addSource(id, source);
      const above = extensions().find((e) => e.layer && map.getLayer(e.layer.id))?.layer!.id; // [cheesecake] streets stay under extension layers
      for (const layer of s.layers) map.addLayer(layer.type === 'background' ? { ...layer, layout: { visibility: 'none' } } : layer, above);
      watchdog = window.setTimeout(() => { if (!loadedTile && active) streetsFailed(); }, 10000);
    } catch { if (mine === styleLoad) streetsFailed(); }
  }
  map.on('sourcedata', (e: any) => {
    if (loadedTile || !e.tile || !String(e.sourceId).startsWith('st-')) return;
    loadedTile = true; // [cheesecake] only now may the street land cover the coastline
    for (const l of map.getStyle().layers) if (l.id.startsWith('st-') && l.type === 'background') map.setLayoutProperty(l.id, 'visibility', 'visible');
  });
  map.on('error', (e: any) => {
    console.warn('globe:', e.error?.message ?? e);
    if (streets && (!loadedTile || ++errors >= 5)) streetsFailed();
  });
  map.on('webglcontextlost', () => host.fail('WebGL context lost'));

  const nearest = () => {
    const at = map.getCenter();
    return host.sites().map((s) => ({ s, d: at.distanceTo(new gl.LngLat(s.geo.lng, s.geo.lat)) })).sort((a, b) => a.d - b.d)[0];
  };

  function refresh() {
    const sites = host.sites();
    for (const [key, pin] of pins) if (!sites.some((s) => s.frame === key)) { pin.remove(); pins.delete(key); }
    for (const s of sites) {
      let pin = pins.get(s.frame);
      if (!pin) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'zglobe-pin';
        b.addEventListener('click', () => host.openSite(s.frame));
        pin = new gl.Marker({ element: b }).setLngLat([s.geo.lng, s.geo.lat]).addTo(map);
        pins.set(s.frame, pin);
      }
      pin.setLngLat([s.geo.lng, s.geo.lat]);
      const b = pin.getElement();
      const label = `${s.name}: ${s.count} robot${s.count === 1 ? '' : 's'}, ${s.worst}`;
      if (b.getAttribute('aria-label') === label) continue;
      b.setAttribute('aria-label', label);
      b.dataset.worst = s.worst;
      const count = document.createElement('b');
      count.textContent = String(s.count);
      b.replaceChildren(count, `${s.name}${s.worst === 'idle' ? '' : ` · ${s.worst}`}`);
    }
    const lost = host.notPlaced();
    const text = lost.length ? `not placed: ${lost.join(', ')}` : '';
    if (note.textContent !== text) note.textContent = text;
  }

  function zoomBy(factor: number, sx: number, sy: number) {
    flight++;
    map.stop();
    const site = nearest()?.s;
    const hand = zoomFor(2, site?.geo.lat ?? 0), z = map.getZoom();
    const rate = Math.min(3, Math.max(1, 1 + (hand - z) / 3)); // [cheesecake] faster far out, 1:1 at hand-over
    const zoom = Math.min(19, Math.max(0.5, z + Math.log2(factor) * rate));
    map.easeTo({ zoom, duration: 0, ...(z > 4 && { around: map.unproject([sx, sy]) }) });
    const near = nearest();
    if (!near) return;
    const cam = metricToGeo({ x: 0, y: 0, scale: 2 }, near.s.geo);
    map.setBearing(bearingAt(map.getZoom(), cam.zoom, cam.bearing));
    if (factor <= 1 || near.d > NEAR_M) return;
    const view = geoToMetric({ ...map.getCenter(), zoom: map.getZoom() }, near.s.geo);
    if (view.scale >= EXIT_SCALE) host.exit(view, near.s.frame);
  }

  // [cheesecake] drag pans (MapLibre); wheel and pinch go through the engine so hand-over is one gesture
  const touches = new Map<number, [number, number]>();
  const local = (e: MouseEvent): [number, number] => { const r = el.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  box.addEventListener('wheel', (e) => {
    e.preventDefault();
    const dy = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1);
    host.zoom(Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0015)), ...local(e));
  }, { passive: false });
  box.addEventListener('dblclick', (e) => host.zoom(2, ...local(e)));
  box.addEventListener('pointerdown', (e) => { flight++; touches.set(e.pointerId, local(e)); });
  box.addEventListener('pointermove', (e) => {
    const prev = touches.get(e.pointerId);
    if (!prev) return;
    const at = local(e);
    touches.set(e.pointerId, at);
    if (touches.size !== 2) return;
    const other = [...touches].find(([id]) => id !== e.pointerId)![1];
    const before = Math.hypot(prev[0] - other[0], prev[1] - other[1]);
    if (before > 0) host.zoom(Math.hypot(at[0] - other[0], at[1] - other[1]) / before, (at[0] + other[0]) / 2, (at[1] + other[1]) / 2);
  });
  for (const type of ['pointerup', 'pointercancel'] as const) box.addEventListener(type, (e) => touches.delete(e.pointerId));

  const unwatch = watchExtensions(({ layer }: GlobeExtension, added) => {
    if (!layer) return;
    try {
      if (added) map.addLayer(layer);
      else if (map.getLayer(layer.id)) map.removeLayer(layer.id);
    } catch (e) { console.warn('globe extension', layer.id, e); }
  });
  // [cheesecake] site pins are the robots here, so a click on a marker never reaches extensions
  map.on('click', (e) => {
    if (active && !(e.originalEvent.target as Element).closest('.maplibregl-marker')) pickAt({ x: e.point.x, y: e.point.y, lng: e.lngLat.lng, lat: e.lngLat.lat });
  });

  return {
    enter(view, key) {
      active = true;
      frame = key;
      flight++;
      const site = host.sites().find((s) => s.frame === frame)!;
      map.resize();
      map.jumpTo((({ lng, lat, zoom, bearing }) => ({ center: [lng, lat] as [number, number], zoom, bearing }))(metricToGeo(view, site.geo)));
      root.classList.add('geo');
      el.classList.add('on');
      refresh();
      if (streets && !map.getStyle().layers.some((l) => l.id.startsWith('st-'))) void applyStreets();
    },
    leave() {
      active = false;
      flight++;
      touches.clear();
      map.stop();
      clearTimeout(watchdog);
      root.classList.remove('geo');
      el.classList.remove('on');
    },
    zoomBy,
    pan(dx, dy) { flight++; map.panBy([dx, dy], { duration: 0 }); },
    flyDown(key, view) {
      const site = host.sites().find((s) => s.frame === key);
      if (!site || reduced()) return host.exit(view, key);
      const { lng, lat, zoom, bearing } = metricToGeo(view, site.geo), mine = ++flight;
      map.stop();
      map.once('moveend', () => { if (mine === flight && active) host.exit(view, key); });
      map.easeTo({ center: [lng, lat], zoom, bearing, duration: FLY_MS });
    },
    refresh,
    theme() {
      const c = palette();
      map.setPaintProperty('sea', 'background-color', c.water);
      map.setPaintProperty('land', 'fill-color', c.land);
      map.setPaintProperty('shore', 'line-color', c.major);
      if (streets && active) void applyStreets();
      else removeStreets();
    },
    resize() { map.resize(); },
    dispose() {
      active = false;
      clearTimeout(watchdog);
      styleLoad++;
      unwatch();
      root.classList.remove('geo');
      map.remove();
      el.remove();
    },
  };
}
