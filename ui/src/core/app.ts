// [cheesecake] wires net, registry, drive and the public Api together
import type { Api, MapApi, Panel, Robot, RpcResult } from '../api';
import { createControls } from './controls';
import { Drive } from './drive';
import { createImages } from './images';
import { confirmPilot as takeRobot } from './pilot';
import { createWheel } from '../shell/wheel/controller';
import { Input } from './input';
import { createNet } from './net';
import { createRegistry } from './registry';
import { settings } from './settings';
import { builtinStatuses, statusOf } from './status';
import { store } from './store';
import { currentView, viewChoices } from './views';
import { addLive, closeTab, openTab, OVERVIEW, type TabState } from './tabs';

export interface Toast { id: number; level: 'info' | 'warn' | 'error'; text: string }
export interface LogEntry { id: number; t: number; robot: string; rpc: string; outcome: 'sent' | 'accepted' | 'refused' | 'timed out'; reason: string | null }
export interface Confirm { text: string; action: string; resolve(ok: boolean): void }

const STALE_MS = 2000;

const TEXT_INPUTS = ['text', 'search', 'number', 'password', 'email', 'url', 'tel'];
export const isTyping = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || t.tagName === 'TEXTAREA' || (t instanceof HTMLInputElement && TEXT_INPUTS.includes(t.type)));

function operatorId(): string {
  try {
    const old = sessionStorage.getItem('zf.op');
    if (old) return old;
    const id = 'op-' + crypto.randomUUID().slice(0, 8);
    sessionStorage.setItem('zf.op', id);
    return id;
  } catch { return 'op-' + Math.random().toString(36).slice(2, 10); }
}

export function createApp(createMap: (api: Omit<Api, 'map'>) => { api: MapApi; panel: Panel }, videoPanel: Panel) {
  const router = new URLSearchParams(location.search).get('router') || 'ws/127.0.0.1:10000';
  const net = createNet(router);
  const registry = createRegistry();
  const opId = operatorId();

  const name = store<string>(String(settings.get('name', 'Operator')).slice(0, 40));
  name.subscribe((v) => settings.set('name', v));

  const toasts = store<readonly Toast[]>([]);
  const commandLog = store<readonly LogEntry[]>([]);
  const confirm = store<Confirm | null>(null);
  const namePrompt = store<((value: string | null) => void) | null>(null);
  let asking: Promise<void> | null = null;
  let asked = settings.get<unknown>('nameAsked', false) === true;
  // [cheesecake] once, on the first Pilot; skipping keeps the default name
  const askName = () => asked ? Promise.resolve() : (asking ??= new Promise<void>((resolve) => {
    namePrompt.set((value) => {
      if (value?.trim()) name.set(value.trim().slice(0, 40));
      asked = true;
      settings.set('nameAsked', true);
      namePrompt.set(null);
      resolve();
    });
  }));
  let nextId = 0;

  const dismiss = (id: number) => toasts.set(toasts.get().filter((t) => t.id !== id));
  const toast: Api['toast'] = (level, text) => {
    const id = ++nextId;
    toasts.set([...toasts.get(), { id, level, text }].slice(-6));
    if (level !== 'error') setTimeout(() => dismiss(id), 5000);
  };

  const ask = (text: string, action: string) => new Promise<boolean>((resolve) => {
    confirm.get()?.resolve(false);
    confirm.set({ text, action, resolve: (ok) => { confirm.set(null); resolve(ok); } });
  });

  const saved = settings.get<Partial<TabState>>('tabs', {});
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const tabState = store<TabState>({ order: strings(saved.order), closed: strings(saved.closed), active: OVERVIEW });
  tabState.subscribe((s) => settings.set('tabs', s));
  const active = store(OVERVIEW);
  const selection = store<ReadonlySet<string>>(new Set());
  const piloted = store<ReadonlySet<string>>(new Set());
  const since = new Map<string, number>(); // [cheesecake] when each lease was won

  const robot = (id: string) => net.robots.get().get(id);
  const label = (id: string) => robot(id)?.info?.name ?? id;
  const healthy = (id: string) => {
    const r = robot(id);
    return !!r && r.online && performance.now() - r.receivedAt < STALE_MS;
  };

  function setPiloted(id: string, on: boolean) {
    if (piloted.get().has(id) === on) return;
    const next = new Set(piloted.get());
    if (on) { next.add(id); since.set(id, performance.now()); } else next.delete(id);
    piloted.set(next);
    drive.tick(); // [cheesecake] zero anything just dropped
  }

  const group = store(false);
  let members = new Set<string>();
  function setGroup(on: boolean) {
    drive.halt();
    members = new Set(on ? piloted.get() : []);
    group.set(on);
  }

  function targets(): string[] {
    const mine = [...piloted.get()].filter(healthy);
    if (group.get()) return mine;
    const tab = active.get();
    if (tab !== OVERVIEW) return mine.includes(tab) ? [tab] : [];
    const one = mine.find((id) => selection.get().has(id)) ?? mine[mine.length - 1];
    return one ? [one] : [];
  }

  const controls = createControls(registry.commands, (level, text) => toast(level, text));
  const palette = store(false);
  const editing = store(false); // [cheesecake] controls settings dialog
  const feel = () => controls.profile();
  const pad = () => [...(navigator.getGamepads?.() ?? [])].find((p) => p?.mapping === 'standard') ?? null;
  const speed = store(Math.min(1, Math.max(0.1, Number(settings.get('speed', 0.5)) || 0.5)));

  const drive: Drive = new Drive({
    targets,
    limits: (id) => robot(id)?.info?.limits ?? null,
    send: (id, v) => net.publishVel(id, { op: opId, ...v }, !v.vx && !v.vy && !v.wz),
    pad,
    bindings: () => controls.bindings.get(),
    feel,
    switches: () => controls.switches.get(),
  });
  drive.speed = speed.get();
  speed.subscribe((v) => { drive.speed = v; settings.set('speed', v); });
  const input = new Input({ drive, pad, feel, bindings: () => controls.bindings.get(), switches: () => controls.switches.get(), run, wheel: () => !!wheel.open.get() });
  const strip = store(0);                                  // [cheesecake] bumped to show the tab strip
  const fleet = store<boolean | null>(null);               // [cheesecake] null = open when more than 3 robots
  const details = store<string | null>(null);              // [cheesecake] robot shown in the inspector card
  const fleetOpen = () => fleet.get() ?? net.robots.get().size > 3;
  // [cheesecake] a rebind or a switch never leaves anything held
  controls.bindings.subscribe(() => drive.halt());
  controls.switches.subscribe(() => drive.halt());

  const setSpeed = (v: number) => speed.set(Math.round(Math.min(1, Math.max(0.1, v)) * 100) / 100);

  function cycle(step: number) {
    const ids = tabState.get().order.filter((id) => net.robots.get().has(id));
    if (!ids.length) return;
    const i = ids.indexOf(active.get());
    api.tabs.open(ids[i < 0 ? (step > 0 ? 0 : ids.length - 1) : (i + step + ids.length) % ids.length]);
  }

  // [cheesecake] what each bound action does
  function run(action: string) {
    const tabNo = /^tab([1-9])$/.exec(action)?.[1];
    if (action.startsWith('wheel:')) {
      const id = action.slice(6);
      const r = robot(wheel.open.get() ?? '');
      wheel.choose(id === 'stop' && r?.state?.estop ? 'reset' : id);
    } else if (action === 'wheelNext') wheel.ui.move(1);
    else if (action === 'wheelPrev') wheel.ui.move(-1);
    else if (action === 'wheelActivate') wheel.ui.activate();
    else if (action === 'wheelClose') wheel.close(true);
    else if (tabNo) {
      strip.set(strip.get() + 1);
      wheel.close(false);
      const id = [OVERVIEW, ...tabState.get().order.filter((x) => net.robots.get().has(x))][Number(tabNo) - 1];
      if (id) api.tabs.open(id);
    } else if (action === 'stopAll') api.stopAll();
    else if (action === 'strip') strip.set(strip.get() + 1);
    else if (action === 'fleet') { api.tabs.open(OVERVIEW); fleet.set(!fleetOpen()); }
    else if (action === 'estop') {
      const ids = targets().length ? targets() : active.get() !== OVERVIEW ? [active.get()] : [...selection.get()];
      if (!ids.length) toast('warn', 'E-stop: no robot chosen. Use STOP ALL.');
      for (const id of ids) api.call(id, 'estop');
    } else if (action === 'speedUp') setSpeed(speed.get() + 0.1);
    else if (action === 'speedDown') setSpeed(speed.get() - 0.1);
    else if (action === 'nextRobot') cycle(1);
    else if (action === 'prevRobot') cycle(-1);
    else if (action === 'fit') api.map.fit();
    else if (action === 'follow') {
      const id = [...selection.get()].pop() ?? active.get();
      if (api.map.follow.get()) api.map.follow.set(null);
      else if (api.map.flyToRobot(id)) api.map.follow.set(id);
    } else if (action === 'palette') { wheel.close(true); drive.halt(); palette.set(!palette.get()); }
    else if (action === 'guide') controls.guide.set(controls.guide.get() === 'open' ? 'collapsed' : 'open');
    else {
      const c = registry.commands.get().find((x) => `cmd:${x.id}` === action);
      try { c?.run(api); } catch (e) { toast('error', `${c?.title}: ${e instanceof Error ? e.message : e}`); }
    }
  }

  function log(e: Omit<LogEntry, 'id' | 't'>): number {
    const id = ++nextId;
    commandLog.set([...commandLog.get(), { id, t: Date.now(), ...e }].slice(-200));
    return id;
  }

  async function call<T>(id: string, rpc: string, params: Record<string, unknown> = {}): Promise<RpcResult<T>> {
    if (rpc === 'estop') drive.halt();
    const entry = log({ robot: id, rpc, outcome: 'sent', reason: null });
    const body = rpc === 'ping' || rpc === 'estop' ? params : { ...params, op: opId };
    const res = (await net.rpc(id, rpc, body)) as RpcResult<T>;
    const outcome = res.ok ? 'accepted' : res.error === 'timed out' ? 'timed out' : 'refused';
    commandLog.set(commandLog.get().map((e) => (e.id === entry ? { ...e, outcome, reason: res.error } : e)));
    if (res.ok && rpc === 'estop_reset') { drive.halt(); drive.zero(id); } // [cheesecake] agent waits for a zero after reset
    return res;
  }

  const base: Omit<Api, 'map'> = {
    operator: { id: opId, name },
    link: net.link,
    robots: net.robots,
    selection,
    piloted,
    tabs: {
      active,
      open: (id) => tabState.set(openTab(tabState.get(), id)),
      close: (id) => tabState.set(closeTab(tabState.get(), id)),
    },
    status: (r: Robot) => statusOf([...registry.statuses.get()], r, api),
    call,
    async pilot(id, force = false) {
      await askName();
      const res = await call(id, 'acquire', { name: name.get(), force });
      if (res.ok) {
        drive.halt(); // [cheesecake] held keys never carry over to a new robot
        setPiloted(id, true);
        base.tabs.open(id);
      }
      return res;
    },
    async release(id) {
      setPiloted(id, false);
      return call(id, 'release');
    },
    async stopAll() {
      setGroup(false);
      const all = [...net.robots.get().values()];
      const up = all.filter((r) => r.online);
      if (net.link.get() !== 'open') {
        toast('error', `STOP ALL not sent, no router link. Unconfirmed: ${all.map((r) => label(r.id)).join(', ') || 'all robots'}. Use the physical stop.`);
        return;
      }
      const results = await Promise.all(up.map(async (r) => ({ id: r.id, res: await call(r.id, 'estop') })));
      const failed = results.filter((x) => !x.res.ok).map((x) => `${label(x.id)} (${x.res.error})`);
      if (failed.length) toast('error', `STOP ALL not confirmed by: ${failed.join(', ')}`);
      else toast(up.length ? 'info' : 'warn', up.length ? `STOP ALL confirmed by ${up.length}` : 'STOP ALL: no robot online');
    },
    subscribe: net.subscribe,
    query: net.query,
    settings,
    toast,
    definePanel: (p) => registry.panels.add(p),
    defineMapLayer: (l) => { registry.layers.add(l); api.map.addLayer(l); },
    defineCommand: (c) => registry.commands.add(c),
    defineColumn: (c) => registry.columns.add(c),
    defineStatus: (r) => registry.statuses.add(r),
    defineAction: (a) => registry.actions.add(a),
  };
  const api = base as Api; // [cheesecake] map is attached to the same object below
  const map = createMap(base);
  api.map = map.api;

  for (const s of builtinStatuses) api.defineStatus(s);
  api.definePanel(map.panel);
  api.definePanel(videoPanel);

  const confirmPilot = (id: string) => takeRobot(api, ask, id);
  const wheel = createWheel({
    api,
    actions: () => registry.actions.get(),
    hold: (on) => { drive.halt(); drive.suspended = on; },
  });

  // [cheesecake] tab switch sends zero before anything else
  tabState.subscribe((s) => {
    if (s.active === active.get()) return;
    wheel.close(false);
    drive.halt();
    active.set(s.active);
    if (s.active !== OVERVIEW) selection.set(new Set([s.active])); // [cheesecake] map acts on the robot you are looking at
  });

  net.robots.subscribe((all) => {
    let tabs = tabState.get();
    for (const r of all.values()) if (r.online) tabs = addLive(tabs, r.id);
    tabState.set(tabs);
    for (const id of piloted.get()) {
      const r = all.get(id);
      const lost = !r?.online || (performance.now() - (since.get(id) ?? 0) > 1000 && r.state && r.state.operator !== opId);
      if (lost) {
        setPiloted(id, false);
        toast('warn', `Lost control of ${label(id)}`);
      }
    }
  });
  net.link.subscribe((l) => { if (l !== 'open') { drive.halt(); piloted.set(new Set()); } });

  setInterval(() => {
    if (group.get()) {
      const broken = [...members].some((id) => !piloted.get().has(id) || !healthy(id) || robot(id)?.state?.estop);
      if (broken) { setGroup(false); toast('warn', 'Group drive off: a member lost control, link or e-stopped'); }
      else members = new Set(piloted.get());
    }
    input.poll();
    drive.tick();
  }, 50);

  setInterval(() => {
    for (const id of piloted.get()) {
      net.rpc(id, 'acquire', { op: opId, name: name.get(), force: false }).then((res) => {
        if (!res.ok && res.error !== 'timed out' && piloted.get().has(id)) {
          setPiloted(id, false);
          toast('warn', `Lost control of ${label(id)}: ${res.error}`);
        }
      });
    }
  }, 1000);

  addEventListener('keydown', (e) => {
    const where = {
      typing: isTyping(e.target), modal: !!document.querySelector('dialog[open]'), select: e.target instanceof HTMLSelectElement,
      button: e.target instanceof HTMLElement && !!e.target.closest('.wheel button'),
    };
    const wheelOpen = !!wheel.open.get();
    const wasCapturing = input.capturing;
    const used = input.keyDown(e, where);
    if (used) e.preventDefault();
    if (wasCapturing || (wheelOpen && used)) e.stopPropagation(); // [cheesecake] the map must not see a captured or wheel key
  }, true);
  addEventListener('keyup', (e) => { if (input.keyUp(e.code)) e.preventDefault(); }, true);
  addEventListener('blur', () => input.release());
  addEventListener('pagehide', () => input.release());
  addEventListener('gamepaddisconnected', () => drive.halt());
  document.addEventListener('visibilitychange', () => { if (document.hidden) input.release(); });

  const images = createImages(api);
  const views = store<Readonly<Record<string, string>>>(settings.get('views', {}));
  views.subscribe((v) => settings.set('views', v));
  function view(id: string) {
    const features = robot(id)?.info?.features ?? [];
    const found = viewChoices(registry.panels.get(), features);
    return { ...found, current: currentView(views.get()?.[id], found.panels, features) };
  }
  const pickView = (id: string, v: string) => views.set({ ...views.get(), [id]: v });

  return { wheel, strip, fleet, fleetOpen, details, images, views, view, pickView, api, registry, tabState, toasts, dismiss, commandLog, confirm, namePrompt, drive, input, controls, speed, setSpeed, palette, editing, group, setGroup, targets, confirmPilot };
}
export type App = ReturnType<typeof createApp>;
