// [cheesecake] pure view and grid maths; world y up, screen y down
import type { MapView, Pose } from '../api';

export interface Size { w: number; h: number; cx?: number; cy?: number } // [cheesecake] cx,cy: screen point that view.x,y lands on
const mid = (s: Size): [number, number] => [s.cx ?? s.w / 2, s.cy ?? s.h / 2];
export interface Insets { top: number; right: number; bottom: number; left: number }
export const sizeWithin = (w: number, h: number, i: Insets): Size => ({ w, h, cx: i.left + (w - i.left - i.right) / 2, cy: i.top + (h - i.top - i.bottom) / 2 });
export interface GridGeom { resolution: number; width: number; height: number; origin: Pose }
export const MIN_SCALE = 2, MAX_SCALE = 2000;
export const clampScale = (s: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, s));

export const toScreen = (v: MapView, s: Size, x: number, y: number): [number, number] =>
  [mid(s)[0] + (x - v.x) * v.scale, mid(s)[1] - (y - v.y) * v.scale];
export const toWorld = (v: MapView, s: Size, sx: number, sy: number): [number, number] =>
  [v.x + (sx - mid(s)[0]) / v.scale, v.y - (sy - mid(s)[1]) / v.scale];

// [cheesecake] keeps the world point under (sx,sy) fixed
export function zoomAt(v: MapView, s: Size, sx: number, sy: number, scale: number): MapView {
  const next = clampScale(scale);
  const [wx, wy] = toWorld(v, s, sx, sy);
  return { x: wx - (sx - mid(s)[0]) / next, y: wy + (sy - mid(s)[1]) / next, scale: next };
}

export function cellToWorld(g: GridGeom, cx: number, cy: number): [number, number] {
  const c = Math.cos(g.origin.yaw), s = Math.sin(g.origin.yaw), x = cx * g.resolution, y = cy * g.resolution;
  return [g.origin.x + c * x - s * y, g.origin.y + s * x + c * y];
}
export function worldToCell(g: GridGeom, x: number, y: number): [number, number] {
  const c = Math.cos(g.origin.yaw), s = Math.sin(g.origin.yaw), dx = x - g.origin.x, dy = y - g.origin.y;
  return [(c * dx + s * dy) / g.resolution, (-s * dx + c * dy) / g.resolution];
}

export type Bounds = [number, number, number, number];
export function boundsOf(points: [number, number][]): Bounds | null {
  if (!points.length) return null;
  const b: Bounds = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y);
  }
  return b;
}
export function fitBounds(s: Size, b: Bounds, pad = { top: 32, right: 32, bottom: 32, left: 32 }): MapView {
  const scale = clampScale(Math.min((s.w - pad.left - pad.right) / Math.max(b[2] - b[0], 1e-3), (s.h - pad.top - pad.bottom) / Math.max(b[3] - b[1], 1e-3)));
  return { x: (b[0] + b[2]) / 2 - (pad.left - pad.right) / 2 / scale, y: (b[1] + b[3]) / 2 + (pad.top - pad.bottom) / 2 / scale, scale };
}

// [cheesecake] smallest 1/2/5 step in metres that spans at least minPx
export function niceStep(scale: number, minPx: number): number {
  const raw = minPx / scale, p = 10 ** Math.floor(Math.log10(raw));
  return (raw <= p ? 1 : raw <= 2 * p ? 2 : raw <= 5 * p ? 5 : 10) * p;
}
