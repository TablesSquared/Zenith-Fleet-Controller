// [cheesecake] turns key and pad events into bound actions; also captures new bindings. No DOM.
import { bindingId, DRIVE_ACTIONS, isModifier, physicalId, STOP, type Binding, type Bindings, type DriveAction, type Switches } from './bindings';
import { padValue, type Drive, type Feel, type PadLike } from './drive';
import { store } from './store';

export interface KeyLike { code: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean; repeat: boolean }
export interface Where { typing: boolean; modal: boolean; select: boolean; button?: boolean }
export interface InputDeps {
  drive: Drive;
  bindings(): Bindings;
  feel(): Feel;
  switches(): Switches;
  pad(): PadLike | null;
  run(action: string): void;
  wheel?(): boolean;
}

const ALWAYS = [STOP, 'estop'];                         // [cheesecake] safety actions ignore switches and dialogs
const isDrive = (a: string): a is DriveAction => (DRIVE_ACTIONS as string[]).includes(a);
// [cheesecake] wheel letters and normal actions are separate tables
const pick = (set: Bindings, wheel: boolean): Bindings => Object.fromEntries(Object.entries(set).filter(([id]) => id.startsWith('wheel:') === wheel));
const PAD_WHEEL: Record<string, string> = {
  'btn:0': 'wheelActivate', 'btn:3': 'wheelClose', 'btn:12': 'wheelPrev', 'btn:14': 'wheelPrev', 'btn:13': 'wheelNext', 'btn:15': 'wheelNext',
  'axis:0:-1': 'wheelPrev', 'axis:1:-1': 'wheelPrev', 'axis:0:1': 'wheelNext', 'axis:1:1': 'wheelNext',
};

export function actionFor(set: Bindings, e: KeyLike): string | null {
  const find = (b: Partial<Extract<Binding, { type: 'key' }>>) => {
    const want = bindingId({ type: 'key', code: e.code, ...b });
    return Object.keys(set).find((a) => set[a].some((x) => bindingId(x) === want)) ?? null;
  };
  const mods = { ctrl: e.ctrlKey, alt: e.altKey, meta: e.metaKey };
  if (isModifier(e.code)) return find({});
  return find({ ...mods, shift: e.shiftKey }) ?? (e.shiftKey ? find(mods) : null)
    ?? (set[STOP]?.some((b) => b.type === 'key' && b.code === e.code) ? STOP : null); // [cheesecake] a held modifier never blocks STOP ALL
}

export class Input {
  readonly pressed = store<ReadonlySet<string>>(new Set()); // [cheesecake] physical ids, for the guide
  private keys = new Set<string>();
  private padIds = new Set<string>();
  private captured: ((b: Binding | null) => void) | null = null;
  private pending: string | null = null;                // [cheesecake] modifier waiting to see if it is a chord
  private baseline = new Set<string>();
  private swallow = new Set<string>();

  constructor(private deps: InputDeps) {}

  get capturing() { return !!this.captured; }

  capture(done: (b: Binding | null) => void) {
    this.cancelCapture();
    this.deps.drive.suspended = true;
    this.deps.drive.halt();
    this.captured = done;
    this.pending = null;
    this.baseline = new Set(this.padIds);
    return () => { if (this.captured === done) this.finish(null); };
  }

  cancelCapture() { if (this.captured) this.finish(null); }

  private finish(b: Binding | null) {
    const done = this.captured;
    this.captured = null;
    this.pending = null;
    this.deps.drive.halt();
    this.deps.drive.suspended = false;
    done?.(b);
  }

  private show() {
    const next = new Set([...this.keys].map((c) => `key:${c}`).concat([...this.padIds]));
    const now = this.pressed.get();
    if (next.size !== now.size || [...next].some((x) => !now.has(x))) this.pressed.set(next);
  }

  // [cheesecake] true = the caller must preventDefault
  keyDown(e: KeyLike, where: Where): boolean {
    this.keys.add(e.code);
    this.show();
    if (this.captured) {
      this.swallow.add(e.code);
      if (e.repeat) return true;
      if (e.code === 'Escape') this.finish(null);
      else if (isModifier(e.code)) this.pending = e.code;
      else this.finish({ type: 'key', code: e.code, ...(e.ctrlKey && { ctrl: true }), ...(e.altKey && { alt: true }), ...(e.shiftKey && { shift: true }), ...(e.metaKey && { meta: true }) });
      return true;
    }
    const chord = e.ctrlKey || e.altKey || e.metaKey;
    const set = pick(this.deps.bindings(), false);
    if (this.deps.wheel?.() && !where.modal) return this.wheelKey(e, where, set);
    if (where.typing && !chord) return false;
    const action = actionFor(set, e);
    if (!action) return false;
    if (isDrive(action)) {
      if (where.modal || where.select || !this.deps.switches().keys) return false;
      if (!e.repeat) this.deps.drive.keyDown(e.code, action);
      return true;
    }
    if (!ALWAYS.includes(action) && action !== 'palette' && (where.modal || (where.select && !chord))) return false;
    if (!e.repeat) this.deps.run(action);
    return true;
  }

  // [cheesecake] wheel open: its letters beat driving keys, STOP ALL still works
  private wheelKey(e: KeyLike, where: Where, set: Bindings): boolean {
    const run = (a: string) => { if (!e.repeat) this.deps.run(a); return true; };
    const action = actionFor(set, e);
    if (action === STOP) return run(STOP);
    if (e.code === 'Escape') return run('wheelClose');
    if (e.code === 'ArrowRight' || e.code === 'ArrowDown') { this.deps.run('wheelNext'); return true; }
    if (e.code === 'ArrowLeft' || e.code === 'ArrowUp') { this.deps.run('wheelPrev'); return true; }
    if ((e.code === 'Enter' || e.code === 'NumpadEnter') && where.button) return false; // [cheesecake] the focused choice
    const own = actionFor(pick(this.deps.bindings(), true), e);
    if (own) return run(own);
    if (!action) return false;
    return isDrive(action) ? true : run(action);
  }

  keyUp(code: string): boolean {
    this.keys.delete(code);
    this.show();
    if (this.captured && this.pending === code) { this.finish({ type: 'key', code }); return true; }
    this.deps.drive.keyUp(code);
    return this.swallow.delete(code); // [cheesecake] a captured Space must not click the button it came from
  }

  // [cheesecake] once per tick: new presses trigger, or are captured
  poll() {
    const pad = this.deps.pad(), set = this.deps.bindings(), feel = this.deps.feel();
    const down = new Set<string>();
    if (pad && pad.mapping === 'standard') {
      pad.buttons.forEach((_, index) => { if (padValue(pad, { type: 'button', index }, feel) > 0.5) down.add(`btn:${index}`); });
      pad.axes.forEach((v, index) => { if (Math.abs(v) > 0.6) down.add(`axis:${index}:${v > 0 ? 1 : -1}`); });
    }
    const fresh = [...down].filter((id) => !this.padIds.has(id));
    this.padIds = down;
    this.show();
    if (this.captured) {
      for (const id of this.baseline) if (!down.has(id)) this.baseline.delete(id);
      const id = fresh.find((x) => !this.baseline.has(x));
      if (id) {
        const [type, index, dir] = id.split(':');
        this.finish(type === 'btn' ? { type: 'button', index: Number(index) } : { type: 'axis', index: Number(index), dir: dir === '1' ? 1 : -1 });
      }
      return;
    }
    const on = this.deps.switches().pad;
    const wheel = this.deps.wheel?.();
    for (const id of fresh) {
      if (wheel) {
        if (set[STOP]?.some((b) => physicalId(b) === id)) this.deps.run(STOP);
        else if (on && PAD_WHEEL[id]) this.deps.run(PAD_WHEEL[id]);
        continue;
      }
      for (const [action, list] of Object.entries(pick(set, false))) {
        if (!isDrive(action) && (on || ALWAYS.includes(action)) && list.some((b) => physicalId(b) === id)) this.deps.run(action);
      }
    }
  }

  // [cheesecake] focus lost: nothing is held any more
  release() {
    this.keys.clear();
    this.cancelCapture();
    this.deps.drive.halt();
    this.show();
  }
}
