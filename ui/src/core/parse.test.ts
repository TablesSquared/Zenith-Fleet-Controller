import { describe, expect, it } from 'vitest';
import { keyRobot, parseInfo, parsePath, parseReply, parseState } from './parse';

const info = { v: 1, id: 'r1', name: 'R1', kind: 'sim', features: ['nav', 'bogus'], limits: { vx: 1, vy: 0, wz: 1 }, modes: [1, 'walk'] };

describe('untrusted input', () => {
  it('rejects bad shapes', () => {
    expect(parseInfo(null, 'r1')).toBeNull();
    expect(parseInfo(info, 'other')).toBeNull();
    expect(parseState({ t: 1, estop: 'no', vel: { vx: 0, vy: 0, wz: 0 } })).toBeNull();
    expect(keyRobot('zf/BAD ID/state')).toBeNull();
    expect(parseReply('x')).toMatchObject({ ok: false });
  });
  it('cleans what it keeps', () => {
    expect(parseInfo(info, 'r1')).toMatchObject({ features: ['nav'], modes: ['walk'], cameras: [] });
    expect(parseState({ t: 1, estop: false, vel: { vx: 0, vy: 0, wz: 0 }, battery: 4, pose: { x: 'a' } })).toMatchObject({ battery: 1, pose: null, nav: 'idle' });
    expect(parsePath({ points: [[1, 2], [1], 'x'] })).toEqual([[1, 2]]);
  });
});
