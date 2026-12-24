// [cheesecake] input mixing and the 20 Hz velocity sender; no DOM, no network
import { DRIVE_ACTIONS, type Binding, type Bindings, type DriveAction, type Switches } from './bindings';

export interface Axes { vx: number; vy: number; wz: number }
export interface PadLike { id?: string; axes: readonly number[]; buttons: readonly { pressed: boolean; value?: number }[]; mapping: string }
export interface Stick { x: number; y: number }   // [cheesecake] screen sense: +x right, +y down
export interface Feel { dead: number; curve: number }
export type Amounts = Record<DriveAction, number>;

const ZERO: Axes = { vx: 0, vy: 0, wz: 0 };
const clamp = (v: number) => Math.min(1, Math.max(-1, v)) || 0; // [cheesecake] || 0 drops -0 and NaN
export const shape = (v: number, { dead, curve }: Feel) =>
  Math.abs(v) <= dead ? 0 : Math.sign(v) * Math.min(1, (Math.abs(v) - dead) / (1 - dead)) ** curve;
export const moving = (a: Axes) => a.vx !== 0 || a.vy !== 0 || a.wz !== 0;

// [cheesecake] how far a pad input is pushed, 0..1
export function padValue(pad: PadLike | null, b: Binding, feel: Feel): number {
  if (!pad || pad.mapping !== 'standard') return 0;
  if (b.type === 'button') {
    const x = pad.buttons[b.index];
    return x ? Math.min(1, x.value ?? (x.pressed ? 1 : 0)) || 0 : 0;
  }
  if (b.type === 'axis') return Math.max(0, shape(pad.axes[b.index] ?? 0, feel) * b.dir) || 0;
  return 0;
}

export function mix(held: ReadonlySet<string>, pad: Amounts, stick: Stick): Axes {
  const k = (plus: DriveAction, minus: DriveAction) => Number(held.has(plus)) - Number(held.has(minus)) + pad[plus] - pad[minus];
  return {
    vx: clamp(k('forward', 'back') - stick.y),
    vy: clamp(k('strafeLeft', 'strafeRight')),
    wz: clamp(k('turnLeft', 'turnRight') - stick.x),
  };
}

export interface DriveDeps {
  targets(): string[];
  limits(id: string): Axes | null;
  send(id: string, vel: Axes & { seq: number }): void;
  pad(): PadLike | null;
  bindings(): Bindings;
  feel(): Feel;
  switches(): Switches;
}

export class Drive {
  speed = 0.5;
  suspended = false;                       // [cheesecake] true while an input is being captured
  private keys = new Map<string, DriveAction>();
  private stick: Stick = { x: 0, y: 0 };
  private stickLive = false;
  private padArmed = false;                // [cheesecake] pad must be neutral before it may drive
  private driven = new Set<string>();
  private seq = Date.now();                // [cheesecake] stays monotonic across reloads

  constructor(private deps: DriveDeps) {}

  keyDown(code: string, action: DriveAction) {
    if (!this.suspended && this.deps.switches().keys) this.keys.set(code, action);
  }
  keyUp(code: string) { if (this.keys.delete(code)) this.tick(); }
  stickStart() { this.stickLive = !this.suspended && this.deps.switches().stick; }
  stickMove(x: number, y: number) { if (this.stickLive) this.stick = { x: clamp(x), y: clamp(y) }; }
  stickEnd() { this.stickLive = false; this.stick = { x: 0, y: 0 }; this.tick(); }

  private send(id: string, a: Axes) {
    const l = this.deps.limits(id) ?? ZERO;
    const s = Math.min(1, Math.max(0.1, this.speed));
    this.deps.send(id, { vx: a.vx * s * l.vx || 0, vy: a.vy * s * l.vy || 0, wz: a.wz * s * l.wz || 0, seq: ++this.seq });
  }

  private padAmounts(): Amounts {
    const pad = this.deps.switches().pad ? this.deps.pad() : null;
    const set = this.deps.bindings(), feel = this.deps.feel();
    const out = Object.fromEntries(DRIVE_ACTIONS.map((a) => [a, Math.max(0, ...(set[a] ?? []).map((b) => padValue(pad, b, feel)))])) as Amounts;
    const pushed = DRIVE_ACTIONS.some((a) => out[a] > 0);
    if (!pushed) this.padArmed = true;
    if (!this.padArmed) for (const a of DRIVE_ACTIONS) out[a] = 0;
    return out;
  }

  tick() {
    const pad = this.padAmounts();
    const axes = this.suspended ? ZERO : mix(new Set(this.keys.values()), pad, this.stick);
    const targets = moving(axes) ? this.deps.targets() : [];
    for (const id of this.driven) {
      if (!targets.includes(id)) { this.driven.delete(id); this.send(id, ZERO); } // [cheesecake] one zero on release
    }
    for (const id of targets) { this.driven.add(id); this.send(id, axes); }
  }

  // [cheesecake] zero now and forget all held input
  halt() {
    for (const id of this.driven) this.send(id, ZERO);
    this.driven.clear();
    this.keys.clear();
    this.stick = { x: 0, y: 0 };
    this.stickLive = false;
    this.padArmed = false;
  }

  zero(id: string) { this.send(id, ZERO); }
}
