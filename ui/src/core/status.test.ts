import { describe, expect, it } from 'vitest';
import type { Api, Robot } from '../api';
import { builtinStatuses, statusOf } from './status';

const api = { operator: { id: 'me' } } as Api;
const robot = (online: boolean, state: object) => ({ online, state: { vel: { vx: 0, vy: 0, wz: 0 }, ...state } }) as unknown as Robot;

describe('status', () => {
  it('lowest order wins and a throwing rule is skipped', () => {
    expect(statusOf(builtinStatuses, robot(false, { estop: true }), api).level).toBe('offline');
    expect(statusOf(builtinStatuses, robot(true, { estop: true, operator: 'me' }), api).level).toBe('estop');
    const bad = { id: 'bad', order: -1, test: () => { throw new Error('x'); } };
    expect(statusOf([bad, ...builtinStatuses], robot(true, { operator: 'me' }), api).level).toBe('piloting');
  });
});
