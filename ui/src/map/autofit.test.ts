import { describe, expect, it } from 'vitest';
import { AutoFit, fitAll, type Placed } from './autofit';
import { sizeWithin, toScreen, toWorld } from './view';

// [cheesecake] regression: two robots 1 m apart were left off-screen after the first fit
const robots: Placed[] = [{ id: 'a', radius: 0.3, pose: { x: 1, y: 1.2, yaw: 0 } }, { id: 'b', radius: 0.3, pose: { x: 2, y: 1.2, yaw: 0 } }];
const map: [number, number][] = [[0, 0], [12, 9]];
const big = { w: 1330, h: 830 }, small = { w: 458, h: 350 };

const clear = (size: typeof big, view: NonNullable<ReturnType<typeof fitAll>>) => {
  for (const r of robots) {
    const [x, y] = toScreen(view, size, r.pose.x, r.pose.y), radius = r.radius * view.scale;
    expect(x - radius).toBeGreaterThanOrEqual(0);
    expect(x + radius).toBeLessThanOrEqual(size.w);
    expect(y - radius).toBeGreaterThanOrEqual(40); // toolbar
    expect(y + radius + 16).toBeLessThanOrEqual(size.h - 24); // label above the scale bar
  }
};

describe('auto fit', () => {
  it('keeps footprint and label clear of the chrome, with and without a map', () => {
    for (const size of [big, small]) for (const corners of [map, []]) clear(size, fitAll(size, corners, robots)!);
    expect(fitAll({ w: 0, h: 0 }, map, robots)).toBeNull();
  });
  it('centres in the area the floating cards leave free', () => {
    const size = sizeWithin(1000, 800, { top: 100, right: 300, bottom: 0, left: 0 });
    const view = fitAll({ w: 700, h: 700 }, map, robots)!;
    for (const r of robots) { const [x, y] = toScreen(view, size, r.pose.x, r.pose.y); expect(x).toBeLessThan(700); expect(y).toBeGreaterThan(100); }
    expect(toScreen(view, size, view.x, view.y)).toEqual([350, 450]);
    expect(toWorld(view, size, 350, 450)).toEqual([view.x, view.y]);
  });
  it('refits on a shrunk canvas, a late map or robot, until the user takes over', () => {
    const fit = new AutoFit();
    expect(fit.due(big, '', ['a'])).toBe(true);
    expect(fit.due(big, '', ['a'])).toBe(false);
    expect(fit.due(big, '', ['b', 'a'])).toBe(true);
    expect(fit.due(big, '', ['a', 'b'])).toBe(false);
    expect(fit.due(big, 'epoch1', ['a', 'b'])).toBe(true);
    expect(fit.due(small, 'epoch1', ['a', 'b'])).toBe(true);
    fit.stop();
    expect(fit.due(big, 'epoch2', ['a'])).toBe(false);
    fit.start();
    expect(fit.due(big, 'epoch2', ['a'])).toBe(true);
  });
});
