// [cheesecake] the built-in wheel choices, registered like any plugin's
import type { Action, Robot } from '../../api';

export interface ActionDeps {
  confirmPilot(id: string): void;
  goTo(id: string): boolean;
  showDetails(id: string): void;
  pickView(id: string, view: string): void;
}
export const STOP_WAIT_MS = 1000;

const has = (r: Robot, f: 'nav' | 'video') => !!r.info?.features.includes(f);
const online = (r: Robot) => (r.online ? true : 'Offline');
const placed = (r: Robot) => (!r.online ? 'Offline' : r.state?.pose ? true : 'No position');

export function builtinActions(d: ActionDeps): Action[] {
  return [
    { id: 'control', title: 'Control', icon: 'control', order: 0, when: online,
      run: (r, api) => (api.piloted.get().has(r.id) ? api.tabs.open(r.id) : d.confirmPilot(r.id)) },
    { id: 'goto', title: 'Go to', icon: 'goto', order: 10, when: (r) => has(r, 'nav') && placed(r),
      run: (r, api) => {
        d.pickView(r.id, 'map');
        if (d.goTo(r.id)) api.toast('info', 'Click the map to place the goal. Esc cancels.');
        else api.toast('warn', `${r.info?.name ?? r.id} cannot take a goal now`);
      } },
    { id: 'camera', title: 'Camera', icon: 'camera', order: 20, when: (r) => has(r, 'video') && online(r),
      run: (r, api) => { api.tabs.open(r.id); d.pickView(r.id, 'video'); } },
    { id: 'stop', title: 'Stop', icon: 'stop', order: 30, danger: true, when: (r) => !r.state?.estop && online(r),
      run: async (r, api) => {
        const name = r.info?.name ?? r.id;
        let done = false;
        setTimeout(() => { if (!done) api.toast('error', `${name} has NOT confirmed the stop. Use its physical stop.`); }, STOP_WAIT_MS);
        const res = await api.call(r.id, 'estop');
        done = true;
        if (!res.ok) api.toast('error', `${name} stop not confirmed: ${res.error}. Use its physical stop.`);
      } },
    { id: 'reset', title: 'Reset', icon: 'reset', order: 30, when: (r, api) => !!r.state?.estop && (!r.online ? 'Offline' : api.piloted.get().has(r.id) || 'Take control first'),
      run: (r, api) => { api.call(r.id, 'estop_reset'); } },
    { id: 'follow', title: 'Follow', icon: 'follow', order: 40, when: placed,
      run: (r, api) => { if (api.map.flyToRobot(r.id)) api.map.follow.set(r.id); } },
    { id: 'details', title: 'Details', icon: 'details', order: 50, run: (r) => d.showDetails(r.id) },
  ];
}

// [cheesecake] Control on top, Stop at the bottom, the rest down the two sides
export function places(ids: string[]): number[] {
  const rest = ids.filter((id) => id !== 'control' && id !== 'stop' && id !== 'reset');
  const right = Math.ceil(rest.length / 2), left = rest.length - right;
  const side = (i: number, n: number, sign: number) => (sign * 180 * (i + 1)) / (n + 1);
  return ids.map((id) => {
    if (id === 'control') return 0;
    if (id === 'stop' || id === 'reset') return 180;
    const i = rest.indexOf(id);
    return i < right ? side(i, right, 1) : side(left - 1 - (i - right), left, -1);
  });
}
