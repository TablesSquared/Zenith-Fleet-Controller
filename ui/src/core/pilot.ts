// [cheesecake] take a robot; a held one needs a second, named confirmation
import type { Api } from '../api';

export async function confirmPilot(api: Api, ask: (text: string, action: string) => Promise<boolean>, id: string) {
  const r = api.robots.get().get(id);
  const name = r?.info?.name ?? id;
  if (!r?.online) return api.toast('warn', `${name} is offline`);
  const op = r.state?.operator;
  const other = op && op !== api.operator.id ? r.state!.operator_name || op : null;
  if (other && !(await ask(`${other} is piloting ${name}. Take control from ${other}?`, `Take from ${other}`))) return;
  const res = await api.pilot(id, !!other);
  if (!res.ok) api.toast('warn', `${name}: pilot refused (${res.error})`);
}
