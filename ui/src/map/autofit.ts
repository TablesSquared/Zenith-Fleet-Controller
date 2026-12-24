// [cheesecake] fit-all framing, redone until the user takes over the view
import type { MapView, Pose } from '../api';
import { boundsOf, fitBounds, type Size } from './view';

// [cheesecake] px kept clear: toolbar on top, scale bar and name labels below, label half-width at the sides
const PAD = { top: 52, right: 44, bottom: 60, left: 44 };
const MIN_SPAN = 4; // [cheesecake] m

export interface Placed { id: string; pose: Pose; radius: number }

export function fitAll(size: Size, corners: [number, number][], robots: Placed[]): MapView | null {
  const points = [...corners];
  for (const { pose: p, radius: r } of robots) points.push([p.x - r, p.y - r], [p.x + r, p.y + r]);
  const b = boundsOf(points);
  if (!b || !size.w || !size.h) return null;
  for (const k of [0, 1]) { const grow = Math.max(0, MIN_SPAN - (b[k + 2] - b[k])) / 2; b[k] -= grow; b[k + 2] += grow; }
  return fitBounds(size, b, PAD);
}

export class AutoFit {
  private on = true;
  private key = '';
  stop(): void { this.on = false; }
  start(): void { this.on = true; this.key = ''; }
  // [cheesecake] true when canvas size, map geometry or the set of placed robots changed, not on plain motion
  due(size: Size, map: string, ids: string[]): boolean {
    const key = `${size.w}x${size.h}@${size.cx},${size.cy} ${map} ${[...ids].sort()}`;
    if (!this.on || key === this.key) return false;
    this.key = key;
    return true;
  }
}
