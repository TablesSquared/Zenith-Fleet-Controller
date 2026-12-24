import { describe, expect, it } from 'vitest';
import { scanPoints, tileCells, tileHeader } from './decode';
import { PoseTrack } from './interp';
import { downsample, levelFor, wallOutline } from './paint';
import { gridCorners, placeLabels } from './layers';
import { spreadGoals } from './spread';
import { Grid, SWAP_MS, TileStore, validMeta, type Meta } from './store';
import { cellToWorld, fitBounds, niceStep, toScreen, toWorld, worldToCell, zoomAt } from './view';

const meta = (epoch = 1, extra: Partial<Meta> = {}): Meta =>
  ({ frame: 'lab', resolution: 0.05, width: 100, height: 70, origin: { x: 0, y: 0, yaw: 0 }, tile: 64, epoch, ...extra });
async function tile(epoch: number, rev: number, w: number, h: number, value: number) {
  const zip = new Blob([new Uint8Array(w * h).fill(value)]).stream().pipeThrough(new CompressionStream('deflate'));
  const body = new Uint8Array(await new Response(zip).arrayBuffer());
  const out = new Uint8Array(12 + body.length);
  const d = new DataView(out.buffer);
  d.setUint32(0, epoch, true); d.setUint32(4, rev, true); d.setUint16(8, w, true); d.setUint16(10, h, true);
  out.set(body, 12);
  return out;
}
const fill = (s: TileStore, epoch: number, tx: number, ty: number, rev: number, v: number, now: number) => {
  const g = s.newest!, [w, h] = g.size(tx, ty);
  return s.put(tx, ty, epoch, rev, w, h, new Uint8Array(w * h).fill(v), now);
};

describe('decode', () => {
  it('inflates a zlib tile and rejects a wrong size', async () => {
    const b = await tile(3, 9, 4, 3, 100);
    const h = tileHeader(b)!;
    expect(h).toEqual({ epoch: 3, rev: 9, w: 4, h: 3 });
    expect([...(await tileCells(b, h))!]).toEqual(Array(12).fill(100));
    expect(await tileCells(b, { ...h, w: 2 })).toBeNull();
    expect(await tileCells(b, { ...h, w: 5 })).toBeNull();
  });
  it('reads scan centimetres', () => {
    const b = new Uint8Array(20), d = new DataView(b.buffer);
    d.setUint32(8, 1, true); d.setInt16(16, -150, true); d.setInt16(18, 25, true);
    expect([...scanPoints(b)!]).toEqual([-1.5, 0.25]);
    expect(scanPoints(b.subarray(0, 18))).toBeNull();
  });
});

describe('store', () => {
  it('keeps only the current epoch and newer revs', () => {
    const s = new TileStore();
    s.meta(meta(), 0);
    expect(s.newest!.total).toBe(4);
    expect(fill(s, 1, 0, 0, 2, 0, 0)).toBe(true);
    expect(fill(s, 1, 0, 0, 2, 100, 0)).toBe(false);
    expect(fill(s, 2, 1, 0, 3, 100, 0)).toBe(false);
    expect(s.put(1, 1, 1, 1, 64, 64, new Uint8Array(4096), 0)).toBe(false); // edge tile is smaller
  });
  it('swaps a new epoch when complete or after the deadline', () => {
    const s = new TileStore();
    s.meta(meta(1), 0);
    const old = s.current;
    expect(s.meta(meta(2), 10)).toBe(true);
    expect(s.meta(meta(2), 20)).toBe(false);
    for (const [x, y] of [[0, 0], [1, 0], [0, 1]]) fill(s, 2, x, y, 1, 0, 30);
    expect(s.current).toBe(old);
    fill(s, 2, 1, 1, 1, 0, 40);
    expect(s.current!.meta.epoch).toBe(2);
    s.meta(meta(2), 100, true); // new publisher, same epoch number
    expect(s.staged).not.toBeNull();
    expect(s.tick(100 + SWAP_MS - 1)).toBe(false);
    expect(s.tick(100 + SWAP_MS)).toBe(true);
  });
  it('probes walls and unknown with origin yaw', () => {
    const g = new Grid(meta(1, { width: 64, height: 64, origin: { x: 1, y: 2, yaw: Math.PI / 2 } }));
    const cells = new Uint8Array(4096);
    cells[10 * 64 + 20] = 100;
    g.put(0, 0, 1, 64, 64, cells);
    const [x, y] = cellToWorld(g.meta, 20.5, 10.5);
    expect([x, y]).toEqual([expect.closeTo(1 - 10.5 * 0.05), expect.closeTo(2 + 20.5 * 0.05)]);
    expect(g.probe(x, y, 0.1)).toBe('wall');
    expect(g.probe(...cellToWorld(g.meta, 40, 40), 0.1)).toBe('free');
    expect(g.probe(100, 100, 0.1)).toBe('unknown');
    expect(validMeta(meta())).toBe(true);
    expect(validMeta(meta(1, { width: 1e9 }))).toBe(false);
  });
});

describe('view', () => {
  const v = { x: 3, y: -2, scale: 40 }, size = { w: 800, h: 600 };
  it('round trips with y up', () => {
    expect(toScreen(v, size, 3, -1)).toEqual([400, 260]);
    expect(toWorld(v, size, ...toScreen(v, size, 7, 5))).toEqual([expect.closeTo(7), expect.closeTo(5)]);
  });
  it('zooms to the cursor, fits, picks scale steps and levels', () => {
    const before = toWorld(v, size, 100, 500);
    expect(toWorld(zoomAt(v, size, 100, 500, 90), size, 100, 500)).toEqual([expect.closeTo(before[0]), expect.closeTo(before[1])]);
    expect(fitBounds(size, [0, 0, 100, 100], { top: 0, right: 0, bottom: 0, left: 0 })).toEqual({ x: 50, y: 50, scale: 6 });
    expect(niceStep(40, 60)).toBe(2);
    expect(worldToCell(meta(), 1, 0.5)).toEqual([20, 10]);
    expect([levelFor(3), levelFor(1), levelFor(0.3), levelFor(0.001)]).toEqual([0, 0, 2, 5]);
  });
  it('keeps a one-cell wall through downsampling', () => {
    let cls: Uint8Array = new Uint8Array(64 * 64).fill(1), w = 64, h = 64;
    cls[64 * 33 + 17] = 2;
    for (let i = 0; i < 5; i++) [cls, w, h] = downsample(cls, w, h);
    expect([w, h, [...cls]]).toEqual([2, 2, [1, 1, 2, 1]]);
  });
});

describe('spread', () => {
  const robots = Array.from({ length: 6 }, (_, i) => ({ id: `r${i}`, x: i, y: -3, r: 0.2 }));
  it('separates goals by 2.5 radii and avoids walls', () => {
    const wall = (x: number) => x > 0.05;
    const goals = [...spreadGoals(0, 0, robots, wall).values()];
    expect(goals).toHaveLength(6);
    for (const [i, a] of goals.entries()) {
      expect(wall(a[0])).toBe(false);
      for (const b of goals.slice(i + 1)) expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeGreaterThanOrEqual(0.5 - 1e-9);
    }
    expect(spreadGoals(4, 5, robots.slice(0, 1), () => true).get('r0')).toEqual([4, 5]);
  });
});

describe('interp', () => {
  it('interpolates one period, never past the newest pose', () => {
    const t = new PoseTrack({ x: 0, y: 0, yaw: 3.1 }, 0);
    t.push({ x: 1, y: 0, yaw: -3.1 }, 200);
    expect(t.at(300).x).toBeCloseTo(0.5);
    expect(Math.abs(t.at(300).yaw)).toBeCloseTo(Math.PI);
    expect(t.at(5000).x).toBe(1);
    expect(t.moving(401)).toBe(false);
  });
});

it('outlines walls on the true cell boundaries, across tile edges', () => {
  const g = new Grid({ frame: 'm', resolution: 1, width: 4, height: 3, origin: { x: 0, y: 0, yaw: 0 }, tile: 2, epoch: 1 });
  g.cells.fill(0);
  g.cells.set([100, 100, 100], 4); // [cheesecake] row 1, x 0..2
  expect(wallOutline(g, 0, 0, 2, 3)).toEqual({ rects: [[0, 1, 2, 1]], edges: [[0, 1, 2, 1], [0, 2, 2, 2], [0, 1, 0, 2]] });
  expect(wallOutline(g, 2, 0, 2, 3).edges).toEqual([[2, 1, 3, 1], [2, 2, 3, 2], [3, 1, 3, 2]]);
});

it('keeps the more important of two overlapping names', () => {
  const at = (id: string, x: number, rank: number) => ({ id, x, y: 100, r: 20, w: 60, rank });
  const out = placeLabels([at('a', 100, 0), at('b', 110, 2)], []);
  expect(out.map((l) => [l.id, l.at])).toEqual([['b', 136], ['a', 72]]);
});

it('fits the known cells, not the whole grid', () => {
  const g = new Grid({ frame: 'm', resolution: 1, width: 8, height: 8, origin: { x: 0, y: 0, yaw: 0 }, tile: 4, epoch: 1 });
  expect(gridCorners(g)).toEqual([]);
  g.put(1, 1, 1, 4, 4, new Uint8Array(16).fill(255).fill(0, 5, 7));
  expect(gridCorners(g)).toEqual([[5, 5], [7, 5], [5, 6], [7, 6]]);
});
