// [cheesecake] the one binding table: driving, commands, guide and shortcut texts all read this
export type Device = 'key' | 'button' | 'axis';
export type Binding =
  | { type: 'key'; code: string; ctrl?: boolean; alt?: boolean; shift?: boolean; meta?: boolean }
  | { type: 'button'; index: number }
  | { type: 'axis'; index: number; dir: 1 | -1 };
export type DriveAction = 'forward' | 'back' | 'turnLeft' | 'turnRight' | 'strafeLeft' | 'strafeRight';
export interface Action { id: string; title: string; short: string; defaults: Binding[] }
export type Bindings = Record<string, Binding[]>;
export interface Profile { name: string; bindings: Bindings; dead: number; curve: number }
export interface Controls { active: number; profiles: Profile[] }
export interface Switches { keys: boolean; pad: boolean; stick: boolean }

const key = (code: string, mods: Partial<Extract<Binding, { type: 'key' }>> = {}): Binding => ({ type: 'key', code, ...mods });
const btn = (index: number): Binding => ({ type: 'button', index });
const axis = (index: number, dir: 1 | -1): Binding => ({ type: 'axis', index, dir });
const act = (id: string, title: string, short: string, ...defaults: Binding[]): Action => ({ id, title, short, defaults });

export const DRIVE_ACTIONS: DriveAction[] = ['forward', 'back', 'turnLeft', 'turnRight', 'strafeLeft', 'strafeRight'];
export const STOP = 'stopAll';
export const ACTIONS: Action[] = [
  act('forward', 'Drive forward', 'fwd', key('KeyW'), axis(1, -1)),
  act('back', 'Drive backward', 'back', key('KeyS'), axis(1, 1)),
  act('turnLeft', 'Turn left', 'turn L', key('KeyA'), axis(2, -1)),
  act('turnRight', 'Turn right', 'turn R', key('KeyD'), axis(2, 1)),
  act('strafeLeft', 'Strafe left', 'left', key('KeyQ'), axis(0, -1)),
  act('strafeRight', 'Strafe right', 'right', key('KeyE'), axis(0, 1)),
  act(STOP, 'STOP ALL', 'STOP', key('Space'), btn(1)),
  act('estop', 'E-stop this robot', 'e-stop'),
  act('speedUp', 'Speed up', 'faster', key('Equal'), btn(5)),
  act('speedDown', 'Speed down', 'slower', key('Minus'), btn(4)),
  act('nextRobot', 'Next robot', 'next', key('BracketRight'), btn(15)),
  act('prevRobot', 'Previous robot', 'prev', key('BracketLeft'), btn(14)),
  act('fit', 'Fit all on the map', 'fit', key('Digit0'), key('Numpad0')),
  act('follow', 'Follow robot on the map', 'follow', key('KeyF')),
  act('strip', 'Show robot tabs', 'tabs', key('KeyT')),
  act('fleet', 'Robot list', 'list', key('KeyL')),
  act('palette', 'Command palette', 'cmds', key('KeyK', { ctrl: true }), key('KeyK', { meta: true })),
  act('guide', 'Toggle guide', 'guide', key('Slash', { shift: true })),
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) =>
    act(`tab${n}`, n === 1 ? 'Go to Overview' : `Go to tab ${n}`, `tab ${n}`, key(`Digit${n}`, { alt: true }), key(`Digit${n}`, { ctrl: true }))),
  // [cheesecake] these work only while the command wheel is open
  act('wheel:control', 'Wheel: Control', 'control', key('Enter')),
  act('wheel:stop', 'Wheel: Stop or Reset', 'stop', key('KeyX')),
  act('wheel:goto', 'Wheel: Go to', 'go to', key('KeyG')),
  act('wheel:camera', 'Wheel: Camera', 'camera', key('KeyC')),
  act('wheel:follow', 'Wheel: Follow', 'follow', key('KeyF')),
  act('wheel:details', 'Wheel: Details', 'details', key('KeyI')),
];

// [cheesecake] handled by the map or by widgets, listed in the guide but not bindable yet
export const FIXED: { codes: string[]; title: string; short: string; refuse: boolean }[] = [
  { codes: ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'], title: 'Pan (map focused)', short: 'pan', refuse: false },
  { codes: ['Escape'], title: 'Cancel', short: 'cancel', refuse: true },
  { codes: ['Enter', 'NumpadEnter'], title: 'Confirm', short: 'ok', refuse: true },
  { codes: ['Tab'], title: 'Move focus', short: 'focus', refuse: true },
];

export const isModifier = (code: string) => /^(Shift|Control|Alt|Meta)(Left|Right)$/.test(code);

// [cheesecake] reason the input cannot be bound, or null
export function refusal(b: Binding, wheel = false): string | null {
  if (b.type !== 'key') return null;
  if (!/^[A-Za-z0-9]{1,24}$/.test(b.code) || b.code === 'Unidentified') return 'the browser does not identify this key';
  if (b.meta && !(b.code === 'KeyK')) return 'the operating system keeps Meta shortcuts';
  if (/^Meta/.test(b.code)) return 'the operating system keeps the Meta key';
  if (b.code === 'F11' || b.code === 'F12' || b.code === 'F5') return 'the browser keeps this function key';
  if (b.alt && b.code === 'F4') return 'it closes the window';
  if (b.alt && (b.code === 'ArrowLeft' || b.code === 'ArrowRight')) return 'the browser uses it for back and forward';
  if (b.ctrl && ['KeyW', 'KeyT', 'KeyN', 'Tab', 'PageUp', 'PageDown', 'F4'].includes(b.code)) return 'the browser uses it for tabs and windows';
  const fixed = !b.ctrl && !b.alt && FIXED.find((f) => f.refuse && f.codes.includes(b.code) && !(wheel && f.short === 'ok'));
  return fixed ? `already used for "${fixed.title}"` : null;
}

export const bindingId = (b: Binding): string =>
  b.type === 'key' ? `key:${b.ctrl ? 'C+' : ''}${b.alt ? 'A+' : ''}${b.shift ? 'S+' : ''}${b.meta ? 'M+' : ''}${b.code}`
    : b.type === 'button' ? `btn:${b.index}` : `axis:${b.index}:${b.dir}`;
// [cheesecake] what lights up in the guide: the physical input, without modifiers
export const physicalId = (b: Binding): string => (b.type === 'key' ? `key:${b.code}` : bindingId(b));

// [cheesecake] "Ctrl+Shift+G", "g", "?" or a KeyboardEvent.code
export function parseKeys(text: string | undefined): Binding | null {
  if (!text) return null;
  const parts = text.split('+').map((p) => p.trim()).filter(Boolean);
  let code = parts.pop();
  if (!code) return null;
  const has = (m: string) => parts.some((p) => p.toLowerCase() === m);
  const b = { type: 'key' as const, code, ctrl: has('ctrl'), alt: has('alt'), shift: has('shift'), meta: has('meta') };
  if (/^[a-z]$/i.test(code)) code = `Key${code.toUpperCase()}`;
  else if (/^\d$/.test(code)) code = `Digit${code}`;
  else if (code === '?') { code = 'Slash'; b.shift = true; }
  return { type: 'key', code, ...(b.ctrl && { ctrl: true }), ...(b.alt && { alt: true }), ...(b.shift && { shift: true }), ...(b.meta && { meta: true }) };
}

export const commandActions = (commands: readonly { id: string; title: string; keys?: string }[]): Action[] =>
  commands.map((c) => {
    const b = parseKeys(c.keys);
    return act(`cmd:${c.id}`, c.title, c.title.slice(0, 8), ...(b && !refusal(b) ? [b] : []));
  });

// [cheesecake] saved overrides win; a default that collides with something is left unbound
export function effective(profile: Profile, actions: Action[]): Bindings {
  const out: Bindings = {};
  const used = new Set<string>();
  const taken = (id: string, b: Binding) => `${id.startsWith('wheel:')}${bindingId(b)}`;
  for (const a of actions) {
    if (!Object.hasOwn(profile.bindings, a.id)) continue;
    out[a.id] = profile.bindings[a.id];
    out[a.id].forEach((b) => used.add(taken(a.id, b)));
  }
  for (const a of actions) {
    if (out[a.id]) continue;
    out[a.id] = a.defaults.filter((b) => !used.has(taken(a.id, b)));
    out[a.id].forEach((b) => used.add(taken(a.id, b)));
  }
  return out;
}

export function conflicts(set: Bindings): { input: Binding; actions: string[] }[] {
  const seen = new Map<string, { input: Binding; actions: string[] }>();
  for (const [id, list] of Object.entries(set)) {
    for (const b of list) {
      const slot = `${id.startsWith('wheel:')}${bindingId(b)}`;
      const e = seen.get(slot) ?? { input: b, actions: [] };
      if (!e.actions.includes(id)) e.actions.push(id);
      seen.set(slot, e);
    }
  }
  return [...seen.values()].filter((e) => e.actions.length > 1);
}

// [cheesecake] every reason a set may not be saved
export function problems(set: Bindings, actions: Action[]): string[] {
  const title = (id: string) => actions.find((a) => a.id === id)?.title ?? id;
  const out: string[] = [];
  if (!set[STOP]?.some((b) => b.type === 'key')) out.push('STOP ALL needs at least one key.');
  for (const [id, list] of Object.entries(set)) {
    for (const b of list) {
      const why = refusal(b, id.startsWith('wheel:'));
      if (why) out.push(`${title(id)}: ${inputName(b)} refused, ${why}.`);
    }
  }
  for (const c of conflicts(set)) out.push(`${inputName(c.input)} is bound to ${c.actions.map(title).join(' and ')}.`);
  return out;
}

export const defaultProfile = (name = 'Default'): Profile => ({ name, bindings: {}, dead: 0.15, curve: 1 });
export const defaultControls = (): Controls => ({ active: 0, profiles: [defaultProfile()] });

const MAX_BYTES = 32_000;
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const inRange = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && v >= lo && v <= hi;
const isIndex = (v: unknown): v is number => Number.isInteger(v) && inRange(v, 0, 63);

function readBinding(v: unknown): Binding | null {
  if (!isObj(v)) return null;
  if (v.type === 'key' && typeof v.code === 'string') {
    const flags = ['ctrl', 'alt', 'shift', 'meta'] as const;
    if (flags.some((f) => v[f] !== undefined && typeof v[f] !== 'boolean')) return null;
    return { type: 'key', code: v.code, ...Object.fromEntries(flags.filter((f) => v[f]).map((f) => [f, true])) };
  }
  if (v.type === 'button' && isIndex(v.index)) return { type: 'button', index: v.index };
  if (v.type === 'axis' && isIndex(v.index) && (v.dir === 1 || v.dir === -1)) return { type: 'axis', index: v.index, dir: v.dir };
  return null;
}

// [cheesecake] all or nothing: any fault rejects the whole profile
export function readProfile(v: unknown, actions: Action[], allowUnknown = false): Profile | string {
  if (!isObj(v) || typeof v.name !== 'string' || !v.name.trim() || v.name.length > 40) return 'not a controls profile (bad name)';
  if (!inRange(v.dead, 0, 0.9) || !inRange(v.curve, 1, 3)) return 'dead zone or curve out of range';
  if (!isObj(v.bindings) || Object.keys(v.bindings).length > 200) return 'no bindings object';
  const known = new Set(actions.map((a) => a.id));
  const bindings: Bindings = {};
  for (const [id, list] of Object.entries(v.bindings)) {
    if (!known.has(id) && !(allowUnknown && id.startsWith('cmd:'))) return `unknown action "${id.slice(0, 40)}"`;
    if (!Array.isArray(list) || list.length > 8) return `bad input list for "${id.slice(0, 40)}"`;
    const read = list.map(readBinding);
    if (read.some((b) => !b)) return `bad input for "${id.slice(0, 40)}"`;
    bindings[id] = read as Binding[];
  }
  const profile = { name: v.name.trim(), bindings, dead: v.dead, curve: v.curve };
  const bad = problems(effective(profile, actions), actions);
  return bad.length ? bad[0] : profile;
}

export function importProfile(text: string, actions: Action[]): Profile | string {
  if (text.length > MAX_BYTES) return 'file is too large';
  let v: unknown;
  try { v = JSON.parse(text); } catch { return 'not valid JSON'; }
  return isObj(v) && v.version === 1 ? readProfile(v, actions) : 'not a version 1 controls file';
}

export const exportProfile = (p: Profile, actions: Action[]): string =>
  JSON.stringify({ version: 1, name: p.name, dead: p.dead, curve: p.curve, bindings: effective(p, actions) }, null, 1);

// [cheesecake] stored settings: undefined = nothing saved, null = broken
export function readControls(v: unknown, actions: Action[]): Controls | null | undefined {
  if (v === undefined) return undefined;
  if (!isObj(v) || !Array.isArray(v.profiles) || !v.profiles.length || v.profiles.length > 20 || !isIndex(v.active)) return null;
  const profiles = v.profiles.map((p) => readProfile(p, actions, true)); // [cheesecake] plugins load later
  if (v.active >= profiles.length || profiles.some((p) => typeof p === 'string')) return null;
  return { active: v.active, profiles: profiles as Profile[] };
}

const NAMES: Record<string, string> = {
  Space: 'Space', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Slash: '/', Backslash: '\\', Semicolon: ';', Quote: "'",
  Comma: ',', Period: '.', Backquote: '`', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Escape: 'Esc',
  ShiftLeft: 'Shift', ShiftRight: 'R Shift', ControlLeft: 'Ctrl', ControlRight: 'R Ctrl', AltLeft: 'Alt', AltRight: 'R Alt',
};
const XBOX = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'View', 'Menu', 'LS', 'RS', 'D-up', 'D-down', 'D-left', 'D-right', 'Xbox'];
const PLAYSTATION = ['Cross', 'Circle', 'Square', 'Triangle', 'L1', 'R1', 'L2', 'R2', 'Share', 'Options', 'L3', 'R3', 'D-up', 'D-down', 'D-left', 'D-right', 'PS'];

export type PadFamily = 'xbox' | 'playstation' | 'other';
export const padFamily = (id: string): PadFamily =>
  /054c|playstation|dualshock|dualsense/i.test(id) ? 'playstation' : /045e|xbox|xinput/i.test(id) ? 'xbox' : 'other';

// [cheesecake] `layout` is what the user's keyboard prints on that physical key
export function keyName(code: string, layout?: ReadonlyMap<string, string> | null): string {
  const c = layout?.get(code);
  if (c && c.trim()) return c.toUpperCase();
  return NAMES[code] ?? code.replace(/^(Key|Digit)/, '').replace(/^Numpad/, 'Num ');
}

export function inputName(b: Binding, layout?: ReadonlyMap<string, string> | null, pad: PadFamily = 'other'): string {
  if (b.type === 'key') {
    return [b.ctrl && 'Ctrl', b.alt && 'Alt', b.shift && 'Shift', b.meta && 'Meta', keyName(b.code, layout)].filter(Boolean).join('+');
  }
  if (b.type === 'button') {
    const x = XBOX[b.index], p = PLAYSTATION[b.index];
    if (!x) return `Button ${b.index}`;
    return pad === 'xbox' ? x : pad === 'playstation' ? p : x === p || b.index === 16 ? x : `${x} / ${p}`;
  }
  if (b.index > 3) return `Axis ${b.index} ${b.dir < 0 ? 'minus' : 'plus'}`;
  return `${b.index < 2 ? 'Left' : 'Right'} stick ${b.index % 2 ? (b.dir < 0 ? 'up' : 'down') : (b.dir < 0 ? 'left' : 'right')}`;
}
