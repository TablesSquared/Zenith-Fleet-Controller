import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Action, Api, Robot } from '../../api';
import { ACTIONS, effective, defaultProfile } from '../../core/bindings';
import { Input } from '../../core/input';
import { confirmPilot } from '../../core/pilot';
import { store } from '../../core/store';
import { newAlerts } from '../strip';
import { builtinActions, places, STOP_WAIT_MS } from './actions';
import { createWheel } from './controller';

const robot = (over: Partial<Robot['state'] & object> = {}, features = ['drive']) => ({
  id: 'r1', online: true, info: { name: 'R1', features }, state: { pose: { x: 1, y: 2, yaw: 0 }, estop: false, operator: null, ...over },
}) as unknown as Robot;

function setup(r = robot(), call = vi.fn(async (..._: unknown[]) => ({ ok: true, error: null as string | null }))) {
  const api = {
    operator: { id: 'me' }, robots: store(new Map([['r1', r]])), selection: store<ReadonlySet<string>>(new Set()), piloted: store(new Set<string>()),
    tabs: { open: vi.fn() }, call, pilot: vi.fn(async () => ({ ok: true, error: null })), toast: vi.fn(),
    map: { view: store({ x: 9, y: 8, scale: 7 }), follow: store<string | null>(null), flyTo: vi.fn(), flyToRobot: vi.fn(() => true) },
  };
  const deps = { confirmPilot: vi.fn(), goTo: vi.fn(() => true), showDetails: vi.fn(), pickView: vi.fn() };
  const actions: Action[] = builtinActions(deps);
  const hold = vi.fn();
  const wheel = createWheel({ api: api as unknown as Api, actions: () => actions, hold });
  return { api, deps, wheel, hold, r };
}
afterEach(() => vi.useRealTimers());

describe('command wheel', () => {
  it('opening sends nothing to the robot and zeroes driving', () => {
    const { api, deps, wheel, hold } = setup(robot({}, ['drive', 'nav', 'video']));
    wheel.show('r1');
    expect(api.call).not.toHaveBeenCalled();
    expect(api.pilot).not.toHaveBeenCalled();
    expect(deps.goTo).not.toHaveBeenCalled();
    expect(deps.confirmPilot).not.toHaveBeenCalled();
    expect(hold).toHaveBeenCalledWith(true);
  });
  it('Stop e-stops at once, once, and leaves the wheel open', () => {
    const { api, wheel } = setup();
    wheel.show('r1');
    wheel.choose('stop');
    expect(api.call.mock.calls).toEqual([['r1', 'estop']]);
    expect(wheel.open.get()).toBe('r1');
  });
  it('says so when the stop is not confirmed within 1 s', () => {
    vi.useFakeTimers();
    const { api, wheel } = setup(robot(), vi.fn(() => new Promise<never>(() => {})));
    wheel.show('r1');
    wheel.choose('stop');
    vi.advanceTimersByTime(STOP_WAIT_MS);
    expect(api.toast).toHaveBeenCalledWith('error', expect.stringContaining('NOT confirmed'));
  });
  it('a disabled choice gives its reason and does nothing', () => {
    const { api, deps, wheel } = setup(robot({ pose: null }, ['nav']));
    wheel.show('r1');
    const goto = wheel.items(api.robots.get().get('r1')!).find((i) => i.action.id === 'goto')!;
    expect(goto.reason).toBe('No position');
    wheel.choose('goto');
    expect(deps.goTo).not.toHaveBeenCalled();
    expect(api.toast).toHaveBeenCalledWith('warn', 'Go to: No position');
  });
  it('closing with Esc returns the view and selection; choosing does not', () => {
    const { api, wheel, hold } = setup();
    wheel.show('r1');
    wheel.close(true);
    expect(api.map.flyTo).toHaveBeenCalledWith(9, 8, 7);
    expect(api.selection.get().size).toBe(0);
    expect(hold).toHaveBeenLastCalledWith(false);
    api.map.flyTo.mockClear();
    wheel.show('r1');
    wheel.choose('details');
    expect(api.map.flyTo).not.toHaveBeenCalled();
  });
  it('taking a held robot needs a second, named confirmation', async () => {
    const { api } = setup(robot({ operator: 'other', operator_name: 'Alex' } as never));
    const ask = vi.fn(async () => false);
    await confirmPilot(api as unknown as Api, ask, 'r1');
    expect(ask).toHaveBeenCalledWith(expect.stringContaining('Alex'), 'Take from Alex');
    expect(api.pilot).not.toHaveBeenCalled();
    await confirmPilot(api as unknown as Api, async () => true, 'r1');
    expect(api.pilot).toHaveBeenCalledWith('r1', true);
  });
  it('puts Control on top and Stop opposite, never side by side', () => {
    const at = places(['control', 'goto', 'camera', 'stop', 'follow', 'details']);
    expect(at[0]).toBe(0);
    expect(at[3]).toBe(180);
    expect(new Set(at).size).toBe(6);
  });
});

describe('wheel keys', () => {
  function keys(open: boolean) {
    const run = vi.fn();
    const drive = { keyDown: vi.fn(), keyUp: vi.fn(), halt: vi.fn(), suspended: false };
    const set = effective(defaultProfile(), ACTIONS);
    const input = new Input({ drive: drive as never, run, wheel: () => open, bindings: () => set, pad: () => null, feel: () => ({ dead: 0.1, curve: 1 }), switches: () => ({ keys: true, pad: true, stick: true }) });
    const press = (code: string, button = false) => input.keyDown({ code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, repeat: false }, { typing: false, modal: false, select: false, button });
    return { run, drive, press };
  }
  it('letters win while open and driving keys do nothing', () => {
    const { run, drive, press } = keys(true);
    for (const code of ['KeyX', 'KeyG', 'KeyF', 'Enter', 'KeyW']) expect(press(code)).toBe(true);
    expect(run.mock.calls.flat()).toEqual(['wheel:stop', 'wheel:goto', 'wheel:follow', 'wheel:control']);
    expect(drive.keyDown).not.toHaveBeenCalled();
  });
  it('Space is still STOP ALL, arrows move, Esc closes, Enter on a choice clicks it', () => {
    const { run, press } = keys(true);
    press('Space'); press('ArrowRight'); press('ArrowUp'); press('Escape');
    expect(run.mock.calls.flat()).toEqual(['stopAll', 'wheelNext', 'wheelPrev', 'wheelClose']);
    expect(press('Enter', true)).toBe(false);
  });
  it('gamepad picks in the wheel and STOP ALL still works', () => {
    const run = vi.fn();
    const down = new Set<number>();
    const pad = () => ({ mapping: 'standard', axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: down.has(i) })) });
    const set = effective(defaultProfile(), ACTIONS);
    const input = new Input({ drive: {} as never, run, wheel: () => true, bindings: () => set, pad, feel: () => ({ dead: 0.1, curve: 1 }), switches: () => ({ keys: true, pad: true, stick: true }) });
    for (const i of [13, 0, 1, 5]) { down.add(i); input.poll(); down.clear(); input.poll(); }
    expect(run.mock.calls.flat()).toEqual(['wheelNext', 'wheelActivate', 'stopAll']);
  });
  it('closed: letters are the normal table again', () => {
    const { run, drive, press } = keys(false);
    press('KeyF'); press('KeyW'); press('Enter');
    expect(run.mock.calls.flat()).toEqual(['follow']);
    expect(drive.keyDown).toHaveBeenCalledWith('KeyW', 'forward');
  });
});

it('the strip opens for a robot that turns bad, not for one first seen', () => {
  const before = new Map([['a', 'idle'], ['b', 'warning']] as const);
  const now = new Map([['a', 'estop'], ['b', 'warning'], ['c', 'offline']] as const);
  expect(newAlerts(before, now)).toEqual(['a']);
});
