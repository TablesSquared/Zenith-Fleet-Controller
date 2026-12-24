// [cheesecake] paints a Grid into canvases: level L holds 2^L-cell blocks, wall wins
import type { Grid } from './store';

export const LEVELS = 6;
export type Palette = ImageData['data'][]; // [cheesecake] rgba of unknown, fringe, free, wall

// [cheesecake] classes: 0 unknown, 1 fringe (free next to unknown), 2 free, 3 wall; max keeps walls
export function downsample(cls: Uint8Array, w: number, h: number): [Uint8Array, number, number] {
  const nw = Math.ceil(w / 2), nh = Math.ceil(h / 2), out = new Uint8Array(nw * nh);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y >> 1) * nw + (x >> 1);
      if (cls[y * w + x] > out[i]) out[i] = cls[y * w + x];
    }
  }
  return [out, nw, nh];
}

export class Raster {
  readonly levels: OffscreenCanvas[] = [];
  private ctx: OffscreenCanvasRenderingContext2D[] = [];
  private colors: Uint32Array;
  private paths = new Map<number, [Path2D, Path2D]>(); // [cheesecake] wall fill and outline per tile, built when first seen
  constructor(private grid: Grid, private palette: Palette) {
    this.colors = new Uint32Array(Uint8Array.from(palette.flatMap((c) => [...c])).buffer);
    for (let l = 0; l < LEVELS; l++) {
      const c = new OffscreenCanvas(Math.ceil(grid.meta.width / 2 ** l), Math.ceil(grid.meta.height / 2 ** l));
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = `rgb(${palette[0][0]},${palette[0][1]},${palette[0][2]})`;
      ctx.fillRect(0, 0, c.width, c.height);
      this.levels.push(c);
      this.ctx.push(ctx);
    }
    for (const key of grid.revs.keys()) grid.dirty.add(key); // [cheesecake] repaint after theme change
  }
  // [cheesecake] true = tiles still waiting; budget keeps a big first load off one frame
  flush(ms = 3): boolean {
    const { grid } = this, { tile, width } = grid.meta, end = performance.now() + ms;
    let n = 0;
    for (const key of grid.dirty) {
      if (n++ && performance.now() >= end) return true;
      grid.dirty.delete(key);
      const tx = key % grid.columns, ty = Math.floor(key / grid.columns);
      // [cheesecake] an edge belongs to the wall cell, so neighbours rebuild too
      for (const k of [key, key - 1, key + 1, key - grid.columns, key + grid.columns]) this.paths.delete(k);
      let [w, h] = grid.size(tx, ty);
      let cls: Uint8Array = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const v = grid.cells[(ty * tile + y) * width + tx * tile + x];
          const gx = tx * tile + x, gy = ty * tile + y;
          cls[y * w + x] = v === 255 ? 0 : v >= 50 ? 3 : unknownBeside(grid, gx, gy) ? 1 : 2;
        }
      }
      for (let l = 0; l < LEVELS && (tx * tile) % 2 ** l === 0 && (ty * tile) % 2 ** l === 0; l++) {
        const img = new ImageData(w, h);
        const px = new Uint32Array(img.data.buffer);
        for (let i = 0; i < cls.length; i++) px[i] = this.colors[cls[i]];
        this.ctx[l].putImageData(img, (tx * tile) >> l, (ty * tile) >> l);
        [cls, w, h] = downsample(cls, w, h);
      }
    }
    return false;
  }
  outline(tx: number, ty: number): [Path2D, Path2D] {
    const key = tx + ty * this.grid.columns;
    let p = this.paths.get(key);
    if (!p) {
      const { tile } = this.grid.meta, [w, h] = this.grid.size(tx, ty), { rects, edges } = wallOutline(this.grid, tx * tile, ty * tile, w, h);
      p = [new Path2D(), new Path2D()];
      for (const r of rects) p[0].rect(...r);
      for (const [x0, y0, x1, y1] of edges) { p[1].moveTo(x0, y0); p[1].lineTo(x1, y1); }
      this.paths.set(key, p);
    }
    return p;
  }
}

// [cheesecake] colour only: the cell stays where it is
function unknownBeside({ cells, meta: { width, height } }: Grid, x: number, y: number) {
  const i = y * width + x;
  return (x > 0 && cells[i - 1] === 255) || (x < width - 1 && cells[i + 1] === 255) || (y > 0 && cells[i - width] === 255) || (y < height - 1 && cells[i + width] === 255);
}

// [cheesecake] wall runs and the true wall/non-wall cell boundaries, in cell units
export function wallOutline({ cells, meta: { width, height } }: Grid, x0: number, y0: number, w: number, h: number) {
  const wall = (x: number, y: number) => x >= 0 && y >= 0 && x < width && y < height && cells[y * width + x] !== 255 && cells[y * width + x] >= 50;
  const rects: [number, number, number, number][] = [], edges: [number, number, number, number][] = [];
  // [cheesecake] calls done(from, to) for every unbroken run
  const runs = (from: number, to: number, on: (i: number) => boolean, done: (a: number, b: number) => void) => {
    for (let i = from, start = -1; i <= to; i++) {
      if (i < to && on(i)) { if (start < 0) start = i; }
      else if (start >= 0) { done(start, i); start = -1; }
    }
  };
  for (let y = y0; y < y0 + h; y++) {
    runs(x0, x0 + w, (x) => wall(x, y), (a, b) => rects.push([a, y, b - a, 1]));
    for (const side of [0, 1]) runs(x0, x0 + w, (x) => wall(x, y) && !wall(x, y + side * 2 - 1), (a, b) => edges.push([a, y + side, b, y + side]));
  }
  for (let x = x0; x < x0 + w; x++) for (const side of [0, 1]) runs(y0, y0 + h, (y) => wall(x, y) && !wall(x + side * 2 - 1, y), (a, b) => edges.push([x + side, a, x + side, b]));
  return { rects, edges };
}

// [cheesecake] coarsest level whose block is still at least one device pixel
export const levelFor = (cellPx: number) => Math.min(LEVELS - 1, Math.max(0, Math.ceil(Math.log2(1 / cellPx))));
