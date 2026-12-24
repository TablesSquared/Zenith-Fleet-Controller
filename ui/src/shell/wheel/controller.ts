// [cheesecake] wheel state; opening it never sends anything to a robot
import type { Action, Api, MapView, Robot } from '../../api';
import { store } from '../../core/store';

export interface Item { action: Action; reason: string | null }
export type Wheel = ReturnType<typeof createWheel>;

// [cheesecake] hold(true) zeroes driving and keeps it zero
export function createWheel(d: { api: Api; actions(): readonly Action[]; hold(on: boolean): void }) {
  const { api } = d;
  const open = store<string | null>(null);
  let back: { view: MapView; follow: string | null; selection: ReadonlySet<string> } | null = null;

  // [cheesecake] `was` = selection before the click that opened it
  function show(id: string, was = api.selection.get()) {
    if (!api.robots.get().has(id)) return;
    back ??= { view: api.map.view.get(), follow: api.map.follow.get(), selection: was };
    d.hold(true);
    api.selection.set(new Set([id]));
    api.map.follow.set(null);
    api.map.flyToRobot(id);
    open.set(id);
  }
  function close(restore: boolean) {
    if (!open.get()) return;
    open.set(null);
    d.hold(false);
    const to = back;
    back = null;
    if (!restore || !to) return;
    api.map.flyTo(to.view.x, to.view.y, to.view.scale);
    api.map.follow.set(to.follow); // [cheesecake] after flyTo, which clears it
    api.selection.set(to.selection);
  }
  function items(r: Robot): Item[] {
    return [...d.actions()].sort((a, b) => a.order - b.order).flatMap((action) => {
      let when: true | false | string = true;
      try { when = action.when?.(r, api) ?? true; } catch (e) { console.warn('action', action.id, e); when = false; }
      return when === false ? [] : [{ action, reason: when === true ? null : when }];
    });
  }
  function choose(actionId: string) {
    const r = api.robots.get().get(open.get() ?? '');
    const item = r && items(r).find((i) => i.action.id === actionId);
    if (!r || !item) return;
    if (item.reason) return api.toast('warn', `${item.action.title}: ${item.reason}`);
    if (actionId !== 'stop') close(false); // [cheesecake] Stop keeps the wheel, so Reset shows
    try { item.action.run(r, api); } catch (e) { api.toast('error', `${item.action.title}: ${e instanceof Error ? e.message : e}`); }
  }
  // [cheesecake] filled by the component: arrows and gamepad move focus
  const ui = { move: (_step: number) => {}, activate: () => {} };
  return { open, show, close, items, choose, ui };
}
