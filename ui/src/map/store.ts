// [cheesecake] epoch/rev tile store with staged swap (DESIGN.md "Map snapshot")
import type { Pose } from '../api';
import { worldToCell } from './view';

export interface Meta { frame: string; resolution: number; width: number; height: number; origin: Pose; tile: number; epoch: number }
export const SWAP_MS = 1500;
const int = (v: unknown, max: number) => Number.isInteger(v) && (v as number) > 0 && (v as number) <= max;

export function validMeta(m: any): m is Meta {
  return !!m && int(m.width, 8192) && int(m.height, 8192) && int(m.tile, 256) && m.resolution > 0 && Number.isFinite(m.resolution)
    && Number.isFinite(m.epoch) && !!m.origin && [m.origin.x, m.origin.y, m.origin.yaw].every(Number.isFinite);
}

export class Grid {
  readonly cells: Uint8Array;
  readonly columns: number;
  readonly total: number;
  readonly revs = new Map<number, number>();
  readonly dirty = new Set<number>(); // [cheesecake] tiles waiting to be painted
  known: [number, number, number, number] | null = null; // [cheesecake] cell box of everything seen; shortcut: only grows
  constructor(readonly meta: Meta) {
    this.cells = new Uint8Array(meta.width * meta.height).fill(255);
    this.columns = Math.ceil(meta.width / meta.tile);
    this.total = this.columns * Math.ceil(meta.height / meta.tile);
  }
  size(tx: number, ty: number): [number, number] {
    const { tile, width, height } = this.meta;
    return [Math.min(tile, width - tx * tile), Math.min(tile, height - ty * tile)];
  }
  newer(tx: number, ty: number, rev: number): boolean {
    return tx >= 0 && ty >= 0 && tx < this.columns && tx + ty * this.columns < this.total && rev > (this.revs.get(tx + ty * this.columns) ?? -1);
  }
  put(tx: number, ty: number, rev: number, w: number, h: number, data: Uint8Array): boolean {
    if (!this.newer(tx, ty, rev)) return false;
    const [ew, eh] = this.size(tx, ty), { tile, width } = this.meta;
    if (w !== ew || h !== eh || data.length !== w * h) return false;
    for (let y = 0; y < h; y++) this.cells.set(data.subarray(y * w, (y + 1) * w), (ty * tile + y) * width + tx * tile);
    const key = tx + ty * this.columns;
    this.revs.set(key, rev);
    this.dirty.add(key);
    // [cheesecake] neighbours repaint: their fringe depends on this tile
    for (const k of [tx > 0 ? key - 1 : -1, tx < this.columns - 1 ? key + 1 : -1, key - this.columns, key + this.columns]) if (this.revs.has(k)) this.dirty.add(k);
    for (let i = 0; i < data.length; i++) {
      if (data[i] === 255) continue;
      const x = tx * tile + (i % w), y = ty * tile + Math.floor(i / w), b = (this.known ??= [x, y, x + 1, y + 1]);
      b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x + 1); b[3] = Math.max(b[3], y + 1);
    }
    return true;
  }
  // [cheesecake] what a disk of radius r covers; outside the map counts as unknown
  probe(x: number, y: number, r: number): 'free' | 'unknown' | 'wall' {
    const { width, height, resolution } = this.meta;
    const [cx, cy] = worldToCell(this.meta, x, y), rc = r / resolution;
    let unknown = false;
    for (let j = Math.floor(cy - rc); j <= Math.floor(cy + rc); j++) {
      for (let i = Math.floor(cx - rc); i <= Math.floor(cx + rc); i++) {
        const dx = Math.max(i - cx, 0, cx - i - 1), dy = Math.max(j - cy, 0, cy - j - 1); // [cheesecake] disk to cell square
        if (dx * dx + dy * dy > rc * rc) continue;
        const v = i < 0 || j < 0 || i >= width || j >= height ? 255 : this.cells[j * width + i];
        if (v === 255) unknown = true;
        else if (v >= 50) return 'wall';
      }
    }
    return unknown ? 'unknown' : 'free';
  }
}

export class TileStore {
  current: Grid | null = null;
  staged: Grid | null = null;
  private since = 0;
  updatedAt: number | null = null;
  get newest(): Grid | null { return this.staged ?? this.current; }

  // [cheesecake] true = new grid, caller should fetch all tiles; force = new publisher
  meta(m: Meta, now: number, force = false): boolean {
    const have = this.newest?.meta;
    this.updatedAt = now;
    if (!force && have && have.epoch === m.epoch && have.width === m.width && have.height === m.height) return false;
    const grid = new Grid(m);
    if (this.current) { this.staged = grid; this.since = now; }
    else this.current = grid;
    return true;
  }
  put(tx: number, ty: number, epoch: number, rev: number, w: number, h: number, data: Uint8Array, now: number): boolean {
    const grid = this.newest;
    if (!grid || grid.meta.epoch !== epoch || !grid.put(tx, ty, rev, w, h, data)) return false;
    this.updatedAt = now;
    this.tick(now);
    return true;
  }
  tick(now: number): boolean {
    const s = this.staged;
    if (!s || (s.revs.size < s.total && now - this.since < SWAP_MS)) return false;
    this.current = s;
    this.staged = null;
    return true;
  }
}
