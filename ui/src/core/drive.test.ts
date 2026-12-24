import { describe, expect, it } from 'vitest';
import { ACTIONS, defaultProfile, effective, type Bindings, type Switches } from './bindings';
import { Drive, mix, padValue, type Amounts, type Axes, type PadLike } from './drive';
import { Input, type KeyLike } from './input';

const none = Object.fromEntries(['forward', 'back', 'turnLeft', 'turnRight', 'strafeLeft', 'strafeRight'].map((a) => [a, 0])) as Amounts;
const pad = (axes: number[], ...down: number[]): PadLike => ({ axes, buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: down.includes(i) })), mapping: 'standard' });
const feel = { dead: 0.15, curve: 1 };
const k = (code: string, extra: Partial<KeyLike> = {}): KeyLike => ({ code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, repeat: false, ...extra });
const open = { typing: false, modal: false, select: false };

function rig() {
  const sent: [string, Axes & { seq: number }][] = [];
  const ran: string[] = [];
  const state = {
    targets: ['a'], pad: null as PadLike | null,
    bindings: effective(defaultProfile(), ACTIONS) as Bindings,
    switches: { keys: true, pad: true, stick: true } as Switches,
  };
  const deps = { pad: () => state.pad, bindings: () => state.bindings, feel: () => feel, switches: () => state.switches };
  const drive = new Drive({
    ...deps,
    targets: () => state.targets,
    limits: (id) => (id === 'a' ? { vx: 1, vy: 0.5, wz: 2 } : { vx: 0.2, vy: 0, wz: 1 }),
    send: (id, v) => sent.push([id, v]),
  });
  const input = new Input({ ...deps, drive, run: (a) => ran.push(a) });
  const tick = () => { input.poll(); drive.tick(); };
  const last = () => sent.at(-1)?.[1];
  return { drive, input, sent, ran, state, tick, last };
}

describe('mixer', () => {
  it('clamps the sum of sources', () => {
    expect(mix(new Set(['forward']), { ...none, forward: 1 }, { x: 0, y: -1 }).vx).toBe(1);
    expect(mix(new Set(['turnLeft', 'turnRight']), none, { x: 0, y: 0 }).wz).toBe(0);
  });
  it('applies dead zone and curve, ignores non-standard pads', () => {
    const fwd = { type: 'axis', index: 1, dir: -1 } as const;
    expect(padValue(pad([0, -0.1]), fwd, feel)).toBe(0);
    expect(padValue(pad([0, -1]), fwd, feel)).toBe(1);
    expect(padValue(pad([0, -0.575]), fwd, { dead: 0.15, curve: 2 })).toBeCloseTo(0.25);
    expect(padValue({ ...pad([0, -1]), mapping: '' }, fwd, feel)).toBe(0);
  });
});

describe('sender', () => {
  it('scales per robot, increases seq, sends one zero on release', () => {
    const { drive, input, sent, state, tick } = rig();
    state.targets = ['a', 'b'];
    drive.speed = 0.5;
    input.keyDown(k('KeyW'), open);
    tick();
    expect(sent.map(([id, v]) => [id, v.vx])).toEqual([['a', 0.5], ['b', 0.1]]);
    input.keyUp('KeyW');
    tick();
    expect(sent.slice(2).map(([, v]) => v.vx)).toEqual([0, 0]);
    const seqs = sent.map(([, v]) => v.seq);
    expect(seqs).toEqual([...new Set(seqs)].sort((a, b) => a - b));
  });
  it('halt forgets held keys, stick and pad until released', () => {
    const { drive, input, sent, state, tick, last } = rig();
    tick();
    input.keyDown(k('KeyW'), open);
    drive.stickStart();
    drive.stickMove(0, -1);
    state.pad = pad([0, -1, 0]);
    tick();
    drive.halt();
    expect(last()!.vx).toBe(0);
    const n = sent.length;
    input.keyDown(k('KeyW', { repeat: true }), open);
    drive.stickMove(0, -1);
    tick();
    expect(sent.length).toBe(n);
    state.pad = pad([0, 0, 0]);
    tick();
    state.pad = pad([0, -1, 0]);
    tick();
    expect(last()!.vx).toBeGreaterThan(0);
    state.pad = null;
    tick();
    expect(last()!.vx).toBe(0);
  });
  it('a switch turned off while driving sends zero, and STOP ALL still works', () => {
    const { drive, input, ran, state, tick, last, sent } = rig();
    input.keyDown(k('KeyW'), open);
    tick();
    state.switches = { keys: false, pad: false, stick: false };
    drive.halt(); // [cheesecake] the app calls this on every switch change
    expect(last()!.vx).toBe(0);
    const n = sent.length;
    expect(input.keyDown(k('KeyW'), open)).toBe(false);
    drive.stickStart();
    drive.stickMove(0, -1);
    state.pad = pad([0, -1, 0], 1);
    tick();
    input.keyDown(k('Space'), open);
    expect(sent.length).toBe(n);
    expect(ran).toEqual(['stopAll', 'stopAll']);
  });
});

describe('dispatch', () => {
  it('runs commands once per press, keeps STOP ALL under modifiers and dialogs', () => {
    const { input, ran, state, tick } = rig();
    state.pad = pad([0, 0], 1);
    tick();
    tick();
    input.keyDown(k('Space', { ctrlKey: true }), { ...open, modal: true });
    input.keyDown(k('Space'), { ...open, typing: true });
    input.keyDown(k('BracketRight'), { ...open, modal: true });
    input.keyDown(k('Digit2', { altKey: true }), open);
    input.keyDown(k('Slash', { shiftKey: true }), open);
    expect(ran).toEqual(['stopAll', 'stopAll', 'tab2', 'guide']);
  });
});

describe('capture', () => {
  it('suppresses driving and commands until an input arrives, Esc cancels', () => {
    const { input, ran, state, tick, sent, last } = rig();
    tick();
    input.keyDown(k('KeyW'), open);
    tick();
    let got: unknown = 'nothing';
    input.capture((b) => { got = b; });
    expect(last()!.vx).toBe(0);
    const n = sent.length;
    state.pad = pad([0, -1, 0]);
    input.keyDown(k('KeyS', { repeat: true }), open);
    expect(sent.length).toBe(n);
    tick();
    expect(got).toEqual({ type: 'axis', index: 1, dir: -1 });
    tick();
    expect(sent.length).toBe(n); // [cheesecake] the captured stick is still held, so it must not drive
    input.capture((b) => { got = b; });
    expect(input.keyDown(k('Space'), open)).toBe(true);
    expect(got).toEqual({ type: 'key', code: 'Space' });
    expect(input.keyUp('Space')).toBe(true);
    expect(ran).toEqual([]);
    input.capture((b) => { got = b; });
    input.keyDown(k('Escape'), open);
    expect(got).toBeNull();
  });
  it('a held key that is rebound does not stay stuck', () => {
    const { drive, input, state, tick, last, sent } = rig();
    input.keyDown(k('KeyW'), open);
    tick();
    state.bindings = effective({ ...defaultProfile(), bindings: { forward: [{ type: 'key', code: 'KeyI' }] } }, ACTIONS);
    drive.halt(); // [cheesecake] the app calls this on every bindings change
    expect(last()!.vx).toBe(0);
    const n = sent.length;
    tick();
    input.keyUp('KeyW');
    tick();
    expect(sent.length).toBe(n);
  });
});
