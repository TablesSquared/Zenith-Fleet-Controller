import { describe, expect, it } from 'vitest';
import {
  ACTIONS, commandActions, conflicts, defaultControls, defaultProfile, effective, exportProfile, importProfile,
  inputName, padFamily, parseKeys, problems, readControls, refusal, type Profile,
} from './bindings';

const withB = (bindings: Profile['bindings']) => ({ ...defaultProfile(), bindings });
const file = (bindings: unknown, extra: object = {}) => JSON.stringify({ version: 1, name: 'x', dead: 0.1, curve: 1, bindings, ...extra });

describe('bindings', () => {
  it('has a clean default set', () => expect(problems(effective(defaultProfile(), ACTIONS), ACTIONS)).toEqual([]));
  it('rebinds and reports conflicts', () => {
    const set = effective(withB({ forward: [{ type: 'key', code: 'KeyS' }] }), ACTIONS);
    expect(set.forward).toEqual([{ type: 'key', code: 'KeyS' }]);
    expect(set.back.map((b) => b.type)).toEqual(['axis']); // [cheesecake] an untouched default yields to the override
    expect(conflicts({ a: [{ type: 'button', index: 2 }], b: [{ type: 'button', index: 2 }] })[0].actions).toEqual(['a', 'b']);
    expect(problems({ ...set, back: [{ type: 'key', code: 'KeyS' }] }, ACTIONS).join()).toContain('Drive forward and Drive backward');
  });
  it('never leaves STOP ALL without a key', () => {
    for (const stopAll of [[], [{ type: 'button' as const, index: 1 }]]) {
      expect(problems(effective(withB({ stopAll }), ACTIONS), ACTIONS)).toContain('STOP ALL needs at least one key.');
    }
    expect(importProfile(file({ stopAll: [] }), ACTIONS)).toContain('STOP ALL');
  });
  it('refuses browser and map keys with a reason', () => {
    expect(refusal({ type: 'key', code: 'KeyW', ctrl: true })).toMatch(/browser/);
    expect(refusal({ type: 'key', code: 'F12' })).toBeTruthy();
    expect(refusal({ type: 'key', code: 'Escape' })).toMatch(/Cancel/);
    expect(refusal({ type: 'key', code: 'KeyI' })).toBeNull();
  });
  it('round-trips an export and rejects bad imports whole', () => {
    const p = withB({ forward: [{ type: 'key', code: 'KeyI' }] });
    expect(importProfile(exportProfile(p, ACTIONS), ACTIONS)).toMatchObject({ name: 'Default', bindings: { forward: [{ code: 'KeyI' }] } });
    for (const bad of [
      'nope', '[]', file({}, { version: 2 }), file({}, { dead: 5 }), file({ fly: [] }), file({ forward: 'w' }),
      file({ forward: [{ type: 'key', code: 'KeyI' }], back: [{ type: 'axis', index: 1, dir: 2 }] }),
      file({ forward: [{ type: 'key', code: 'KeyI' }], back: [{ type: 'key', code: 'KeyI' }] }),
      file({}) + ' '.repeat(40_000),
    ]) expect(typeof importProfile(bad, ACTIONS), bad.slice(0, 60)).toBe('string');
  });
  it('tells broken stored settings from absent ones', () => {
    expect(readControls(undefined, ACTIONS)).toBeUndefined();
    expect(readControls({ active: 3, profiles: [] }, ACTIONS)).toBeNull();
    expect(readControls(defaultControls(), ACTIONS)).toEqual(defaultControls());
    expect(readControls({ active: 0, profiles: [withB({ 'cmd:later': [] })] }, ACTIONS)).toBeTruthy();
  });
  it('lists plugin commands with their keys as default, dropping colliding ones', () => {
    const actions = [...ACTIONS, ...commandActions([{ id: 'g', title: 'Grab', keys: 'G' }, { id: 'h', title: 'Hop', keys: 'w' }])];
    const set = effective(defaultProfile(), actions);
    expect(set['cmd:g']).toEqual([{ type: 'key', code: 'KeyG' }]);
    expect(set['cmd:h']).toEqual([]);
    expect(parseKeys('Ctrl+Shift+2')).toEqual({ type: 'key', code: 'Digit2', ctrl: true, shift: true });
  });
  it('names inputs for the layout and the pad', () => {
    expect(inputName({ type: 'key', code: 'KeyW' }, new Map([['KeyW', 'z']]))).toBe('Z');
    expect(inputName({ type: 'button', index: 1 }, null, padFamily('DualSense Wireless Controller (054c)'))).toBe('Circle');
    expect(inputName({ type: 'button', index: 1 }, null, padFamily('Xbox 360 (XInput)'))).toBe('B');
    expect(inputName({ type: 'button', index: 1 }, null, 'other')).toBe('B / Circle');
    expect(inputName({ type: 'axis', index: 1, dir: -1 })).toBe('Left stick up');
  });
});
