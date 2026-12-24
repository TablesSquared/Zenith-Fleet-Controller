// [cheesecake] built-in layers, registered through the public addLayer
import type { MapDraw, MapLayer, Pose, Robot } from '../api';
import { STALE_MS, type Core, type Goal } from './core';
import { topImages } from './images';
import { levelFor, Raster, type Palette } from './paint';
import type { Grid } from './store';
import { cellToWorld, niceStep, toWorld, worldToCell } from './view';

const MIN_SYMBOL = 20, FAR_SYMBOL = 9, FAR_SCALE = 10; // [cheesecake] px radius; zoomed out below FAR_SCALE px/m a small disc
const IMAGE_MIN = 18; // [cheesecake] px radius below which a picture is unreadable, so a disc
const GRID_MIN = 8; // [cheesecake] px/m, the grid is hidden further out
const SELECTED = 1.3;
const EDGE_MIN = 4; // [cheesecake] css px per cell; closer in, walls are dark with a light edge
export const symbolRadius = (radius: number, scale: number, selected: boolean) => Math.max(radius * scale, scale < FAR_SCALE ? FAR_SYMBOL : MIN_SYMBOL) * (selected ? SELECTED : 1);

interface Disc { id: string; x: number; y: number; r: number }
// [cheesecake] most important first: under its robot, else above it, else no label
export function placeLabels<T extends Disc & { w: number; rank: number }>(labels: T[], discs: Disc[]): (T & { at: number })[] {
  const boxes: [number, number, number, number][] = [], out: (T & { at: number })[] = [];
  for (const l of [...labels].sort((a, b) => b.rank - a.rank)) {
    for (const at of [l.y + l.r + 16, l.y - l.r - 8]) {
      const box: [number, number, number, number] = [l.x - l.w / 2, at - 10, l.x + l.w / 2, at + 3];
      if (boxes.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) continue;
      if (discs.some((c) => c.id !== l.id && Math.hypot(c.x - Math.max(box[0], Math.min(c.x, box[2])), c.y - Math.max(box[1], Math.min(c.y, box[3]))) < c.r)) continue;
      boxes.push(box);
      out.push({ ...l, at });
      break;
    }
  }
  return out;
}

export function builtinLayers(core: Core): MapLayer[] {
  let rasters = new WeakMap<Grid, Raster>();
  let paletteFor: unknown = null, palette: Palette, dark = '';
  const dpr = () => Math.min(2, devicePixelRatio || 1);

  const rgba = (css: string, over?: string, k = 1) => {
    const c = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })!;
    if (over) { c.fillStyle = over; c.fillRect(0, 0, 1, 1); c.globalAlpha = k; }
    c.fillStyle = css || 'transparent';
    c.fillRect(0, 0, 1, 1);
    return c.getImageData(0, 0, 1, 1).data;
  };
  const raster = (grid: Grid) => {
    if (paletteFor !== core.colors) {
      paletteFor = core.colors;
      palette = [rgba(core.colors['map-unknown']), rgba(core.colors['map-free'], core.colors['map-unknown'], 0.5), rgba(core.colors['map-free']), rgba(core.colors['map-wall'], core.colors['map-free'], 0.6)]; // [cheesecake] one light tone when far out
      const [r, g, b] = rgba(core.colors['map-wall'], core.colors['map-free'], 0.07);
      dark = `rgb(${r},${g},${b})`;
      rasters = new WeakMap();
    }
    let r = rasters.get(grid);
    if (!r) rasters.set(grid, (r = new Raster(grid, palette)));
    return r;
  };

  const tiles = (d: MapDraw) => {
    let more = !!core.tiles.staged;
    core.tiles.tick(d.now);
    if (core.tiles.staged) raster(core.tiles.staged).flush(); // [cheesecake] painted before it is swapped in
    const grid = core.tiles.current;
    if (!grid || grid.meta.frame !== d.frame) return more;
    const r = raster(grid);
    more = r.flush() || more;
    const { resolution, origin } = grid.meta, ratio = dpr();
    const k = resolution * d.view.scale * ratio, level = levelFor(k), kl = k * 2 ** level;
    const [ox, oy] = d.toScreen(origin.x, origin.y);
    const c = Math.cos(origin.yaw), s = Math.sin(origin.yaw);
    d.ctx.imageSmoothingEnabled = false;
    const sel = [...core.api.selection.get()];
    if (sel.length && core.api.tabs.active.get() === 'overview' && !core.goalFor && !sel.some(mineId)) d.ctx.globalAlpha = 0.55;
    d.ctx.setTransform(kl * c, -kl * s, -kl * s, -kl * c, ox * ratio, oy * ratio); // [cheesecake] row 0 is lowest y
    d.ctx.drawImage(r.levels[level], 0, 0);
    if (k >= EDGE_MIN * ratio) walls(d, grid, r, k, ratio);
    return more;
  };

  // [cheesecake] vector walls for the visible tiles only, exact to the cell
  const walls = (d: MapDraw, grid: Grid, r: Raster, k: number, ratio: number) => {
    const { origin, tile } = grid.meta;
    const at = [[0, 0], [d.width, 0], [0, d.height], [d.width, d.height]].map(([x, y]) => worldToCell(grid.meta, ...toWorld(d.view, core.size, x, y)));
    const range = (i: number, n: number): [number, number] => [Math.max(0, Math.floor(Math.min(...at.map((p) => p[i])) / tile)), Math.min(n - 1, Math.floor(Math.max(...at.map((p) => p[i])) / tile))];
    const [tx0, tx1] = range(0, grid.columns), [ty0, ty1] = range(1, grid.total / grid.columns);
    const fill = new Path2D(), edge = new Path2D();
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const [f, e] = r.outline(tx, ty);
        fill.addPath(f);
        edge.addPath(e);
      }
    }
    const [ox, oy] = d.toScreen(origin.x, origin.y), c = Math.cos(origin.yaw), s = Math.sin(origin.yaw);
    d.ctx.setTransform(k * c, -k * s, -k * s, -k * c, ox * ratio, oy * ratio);
    d.ctx.fillStyle = dark;
    d.ctx.fill(fill);
    d.ctx.strokeStyle = core.colors['map-wall'];
    d.ctx.lineWidth = (1.25 * ratio) / k;
    d.ctx.lineCap = 'square';
    d.ctx.stroke(edge);
  };

  const grid = (d: MapDraw) => {
    if (d.view.scale < GRID_MIN) return;
    const step = niceStep(d.view.scale, 64);
    const [x0, y1] = toWorld(d.view, core.size, 0, 0);
    const [x1, y0] = toWorld(d.view, core.size, d.width, d.height);
    d.ctx.strokeStyle = core.colors.line;
    d.ctx.globalCompositeOperation = 'lighten'; // [cheesecake] never darkens a wall cell
    d.ctx.globalAlpha = 0.3;
    d.ctx.lineWidth = 1;
    d.ctx.beginPath();
    for (let x = Math.ceil(x0 / step) * step; x <= x1; x += step) {
      const sx = Math.round(d.toScreen(x, 0)[0]) + 0.5;
      d.ctx.moveTo(sx, 0); d.ctx.lineTo(sx, d.height);
    }
    for (let y = Math.ceil(y0 / step) * step; y <= y1; y += step) {
      const sy = Math.round(d.toScreen(0, y)[1]) + 0.5;
      d.ctx.moveTo(0, sy); d.ctx.lineTo(d.width, sy);
    }
    d.ctx.stroke();
  };

  // [cheesecake] greys by default; teal means piloted by you or moving on a goal
  const mineId = (id: string) => core.api.piloted.get().has(id);
  const mine = (r: Robot) => mineId(r.id);
  const image = topImages(core.api, () => core.invalidate());
  const stale = (r: Robot, now: number) => !r.online || now - r.receivedAt > STALE_MS;
  const alpha = (r: Robot, now: number) => {
    const sel = core.api.selection.get();
    return (sel.size && !sel.has(r.id) && !mine(r) ? 0.3 : 1) * (stale(r, now) ? 0.45 : 1);
  };
  const line = (d: MapDraw, points: ArrayLike<readonly [number, number]>) => {
    d.ctx.beginPath();
    for (let i = 0; i < points.length; i++) {
      const [x, y] = d.toScreen(points[i][0], points[i][1]);
      if (i) d.ctx.lineTo(x, y); else d.ctx.moveTo(x, y);
    }
    d.ctx.stroke();
  };

  const scan = (d: MapDraw) => {
    d.ctx.fillStyle = core.colors.muted;
    const sel = core.api.selection.get();
    for (const r of core.robotsInFrame()) {
      const s = core.scans.get(r.id);
      if (!s || !(sel.has(r.id) || mine(r))) continue;
      d.ctx.globalAlpha = alpha(r, d.now) * (d.now - s.at > STALE_MS ? 0.15 : 0.45);
      d.ctx.beginPath();
      for (let i = 0; i < s.points.length; i += 2) {
        const [x, y] = d.toScreen(s.points[i], s.points[i + 1]);
        if (x >= 0 && y >= 0 && x <= d.width && y <= d.height) d.ctx.rect(x - 0.6, y - 0.6, 1.2, 1.2);
      }
      d.ctx.fill();
    }
  };

  const path = (d: MapDraw) => {
    d.ctx.lineWidth = 2;
    d.ctx.setLineDash([6, 4]);
    for (const r of core.robotsInFrame()) {
      d.ctx.globalAlpha = alpha(r, d.now);
      d.ctx.strokeStyle = r.state?.nav === 'active' ? core.colors.accent : core.colors.muted;
      line(d, r.path);
    }
    d.ctx.setLineDash([]);
  };

  const trail = (d: MapDraw) => {
    d.ctx.lineWidth = 1.5;
    for (const r of core.robotsInFrame()) {
      d.ctx.globalAlpha = alpha(r, d.now) * 0.45;
      d.ctx.strokeStyle = core.colors.muted;
      line(d, core.trails.get(r.id) ?? []);
    }
  };

  // [cheesecake] heading wedge at pose, symbol never below MIN_SYMBOL, true footprint outlined inside it
  const body = (d: MapDraw, p: Pose | Goal, radius: number, fill: string | null, stroke: string, big = false) => {
    const [x, y] = d.toScreen(p.x, p.y), real = radius * d.view.scale, size = symbolRadius(radius, d.view.scale, big);
    const c = d.ctx;
    c.lineWidth = 1.5;
    c.strokeStyle = stroke;
    c.beginPath(); c.arc(x, y, size, 0, 7);
    if (fill) { c.fillStyle = fill; c.fill(); }
    c.stroke();
    if (p.yaw !== null) {
      const at = (a: number, k: number): [number, number] => [x + Math.cos(-p.yaw! + a) * size * k, y + Math.sin(-p.yaw! + a) * size * k];
      c.fillStyle = fill ? core.colors.bg : stroke;
      c.beginPath(); c.moveTo(...at(0, 0.95)); c.lineTo(...at(2.5, 0.6)); c.lineTo(...at(-2.5, 0.6)); c.fill();
    }
    if (size > real) {
      c.strokeStyle = fill ? core.colors.bg : core.colors.text;
      c.lineWidth = 1;
      c.beginPath(); c.arc(x, y, Math.max(real, 0.5), 0, 7); c.stroke();
    }
    return [x, y, size] as const;
  };

  // [cheesecake] true footprint scale, nose up in the file = robot +x
  const picture = (d: MapDraw, p: Pose, img: OffscreenCanvas, radius: number, offline: boolean, big: boolean) => {
    const [x, y] = d.toScreen(p.x, p.y), size = symbolRadius(radius, d.view.scale, big), k = (2 * size) / Math.max(img.width, img.height);
    d.ctx.fillStyle = core.colors.raised; // [cheesecake] lifts thin line art off the floor
    d.ctx.beginPath(); d.ctx.arc(x, y, size, 0, 7); d.ctx.fill();
    d.ctx.save();
    d.ctx.translate(x, y);
    d.ctx.rotate(Math.PI / 2 - p.yaw);
    if (offline) d.ctx.filter = 'grayscale(1)';
    d.ctx.imageSmoothingEnabled = true;
    d.ctx.imageSmoothingQuality = 'high';
    d.ctx.drawImage(img, (-img.width * k) / 2, (-img.height * k) / 2, img.width * k, img.height * k);
    d.ctx.restore();
    d.ctx.strokeStyle = core.colors.muted; // [cheesecake] keeps a grey picture findable
    d.ctx.lineWidth = 1;
    d.ctx.beginPath(); d.ctx.arc(x, y, size, 0, 7); d.ctx.stroke();
    const real = radius * d.view.scale;
    if (size > real + 1) { d.ctx.beginPath(); d.ctx.arc(x, y, Math.max(real, 0.5), 0, 7); d.ctx.stroke(); }
    return [x, y, size] as const;
  };

  const robots = (d: MapDraw) => {
    let more = false;
    d.ctx.font = '11px system-ui, sans-serif';
    d.ctx.textAlign = 'center';
    const sel = core.api.selection.get();
    const labels: (Disc & { w: number; rank: number; text: string; alpha: number; bright: boolean })[] = [], discs: Disc[] = [];
    for (const r of core.robotsInFrame()) {
      const p = core.pose(r.id, d.now);
      if (!p) continue;
      more = !!core.tracks.get(r.id)?.moving(d.now) || more;
      d.ctx.globalAlpha = alpha(r, d.now);
      const radius = r.info?.footprint_radius ?? 0.2, big = sel.has(r.id);
      const across = symbolRadius(radius, d.view.scale, big), img = across >= IMAGE_MIN ? image(r, 2 * across * dpr()) : null;
      const [x, y, size] = img ? picture(d, p, img, radius, !r.online, big) : body(d, p, radius, core.colors.text, core.colors.bg, big);
      const bad = r.state?.estop ? core.colors.danger : r.state?.stop_reason ? core.colors.warn : null;
      if (bad) { d.ctx.strokeStyle = bad; d.ctx.lineWidth = 2; d.ctx.beginPath(); d.ctx.arc(x, y, size + 2, 0, 7); d.ctx.stroke(); }
      discs.push({ id: r.id, x, y, r: size });
      const age = d.now - r.receivedAt;
      const note = !r.online ? ' · offline' : age > STALE_MS ? ` · ${Math.round(age / 1000)} s old` : '';
      if (r.id === core.unlabelled) continue;
      const text = (r.info?.name ?? r.id) + note;
      labels.push({ id: r.id, x, y, r: size, w: d.ctx.measureText(text).width, text, rank: mine(r) ? 3 : sel.has(r.id) ? 2 : bad || note ? 1 : 0, alpha: alpha(r, d.now), bright: sel.has(r.id) || mine(r) });
    }
    for (const l of placeLabels(labels, discs)) {
      d.ctx.globalAlpha = l.alpha;
      d.ctx.fillStyle = l.bright ? core.colors.text : core.colors.muted;
      d.ctx.fillText(l.text, l.x, l.at);
    }
    return more;
  };

  const mark = (d: MapDraw, points: Goal[], radius: number, stroke: string, preview: boolean) => {
    d.ctx.lineWidth = 1.5;
    d.ctx.setLineDash([3, 3]);
    d.ctx.strokeStyle = stroke;
    line(d, points.map((p) => [p.x, p.y] as const));
    d.ctx.setLineDash([]);
    for (const p of points) {
      const hit = preview ? core.tiles.current?.probe(p.x, p.y, radius) : undefined;
      const [x, y, size] = body(d, p, radius, null, hit === 'wall' ? core.colors.danger : stroke);
      if (hit !== 'unknown') continue;
      d.ctx.save(); // [cheesecake] hatch = unknown ground
      d.ctx.beginPath(); d.ctx.arc(x, y, size, 0, 7); d.ctx.clip();
      d.ctx.beginPath();
      for (let k = -2 * size; k < 2 * size; k += 5) { d.ctx.moveTo(x + k - size, y + size); d.ctx.lineTo(x + k + size, y - size); }
      d.ctx.strokeStyle = core.colors.warn; d.ctx.lineWidth = 1; d.ctx.stroke();
      d.ctx.restore();
    }
  };

  const goals = (d: MapDraw) => {
    const all = core.api.robots.get();
    for (const [id, g] of core.sent) {
      const r = all.get(id);
      if (!r || r.info?.map_frame !== d.frame || (r.state?.nav !== 'active' && d.now - g.at > 2000)) { if (d.now - g.at > 2000) core.sent.delete(id); continue; }
      d.ctx.globalAlpha = 0.6;
      mark(d, g.points, r.info?.footprint_radius ?? 0.2, core.colors.muted, false);
    }
    d.ctx.globalAlpha = 1;
    for (const g of core.plan?.robots ?? []) {
      const r = all.get(g.id);
      mark(d, g.points, r?.info?.footprint_radius ?? 0.2, core.colors.accent, true);
    }
  };

  // [cheesecake] teal ring = you pilot it, light ring = selected
  const selection = (d: MapDraw) => {
    const sel = core.api.selection.get();
    d.ctx.lineWidth = 2;
    for (const r of core.robotsInFrame()) {
      const p = (sel.has(r.id) || mine(r)) && core.pose(r.id, d.now);
      if (!p) continue;
      const [x, y] = d.toScreen(p.x, p.y);
      d.ctx.strokeStyle = mine(r) ? core.colors.accent : core.colors.text;
      d.ctx.beginPath();
      d.ctx.arc(x, y, symbolRadius(r.info?.footprint_radius ?? 0.2, d.view.scale, sel.has(r.id)) + 5, 0, 7);
      d.ctx.stroke();
    }
  };

  return Object.entries({ tiles, grid, scan, path, trail, robots, goals, selection })
    .map(([id, draw], i) => ({ id, order: (i + 1) * 10, draw }));
}

// [cheesecake] corners of the known cells in world metres, for fit
export function gridCorners(g: Grid): [number, number][] {
  if (!g.known) return [];
  const [x0, y0, x1, y1] = g.known;
  return [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map(([x, y]) => cellToWorld(g.meta, x, y));
}
