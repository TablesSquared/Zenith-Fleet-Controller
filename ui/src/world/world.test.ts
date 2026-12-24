import { describe, expect, it } from 'vitest';
import { advance, decodePos, EARTH, eyeFrom, hidden, mercator } from './math';

const wire = (rows: number[][], count = rows.length) => {
  const buf = new ArrayBuffer(16 + 24 * rows.length), v = new DataView(buf);
  v.setUint32(0, 1, true); v.setUint32(4, count, true); v.setFloat64(8, 100, true);
  rows.forEach(([id, ...f], i) => { v.setUint32(16 + i * 24, id, true); f.forEach((x, k) => v.setFloat32(20 + i * 24 + k * 4, x, true)); });
  return buf;
};

describe('world wire', () => {
  it('decodes positions and drops bad rows', () => {
    const out = decodePos(wire([[7, 1, 2, NaN, NaN, 5], [8, 95, 0, 0, 0, 0]]))!;
    expect([out.t, [...out.ids], out.data[2], out.data[3], out.data[4]]).toEqual([100, [7], 0, -1, 5]);
  });
  it('rejects a wrong length or version', () => {
    expect(decodePos(wire([[1, 0, 0, 0, 0, 0]], 2))).toBeNull();
    expect(decodePos(new ArrayBuffer(16))).toBeNull();
  });
});

describe('world maths', () => {
  it('moves along the heading and stays put without one', () => {
    expect(advance(0, 0, Math.PI / 2, EARTH, 0.1)[0]).toBeCloseTo(0.1);
    expect(advance(1, 1, -1, 300, 10)).toEqual([1, 1]);
  });
  it('hides what is behind the planet but not a high satellite beside it', () => {
    const eye = eyeFrom([0, 0, 1, -0.25]); // [cheesecake] camera 4 radii out on +z
    expect(eye).toEqual([0, 0, 4]);
    expect(hidden(0, 0, 1, eye)).toBe(false);
    expect(hidden(0, 0, -1, eye)).toBe(true);
    expect(hidden(1.5, 0, -0.2, eye)).toBe(false);
  });
  it('maps to mercator 0..1', () => expect(mercator(0, 0)).toEqual([0.5, expect.closeTo(0.5)]));
});
