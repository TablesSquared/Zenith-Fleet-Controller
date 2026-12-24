export interface TabState { order: string[]; closed: string[]; active: string }
export const OVERVIEW = 'overview';

export const addLive = (s: TabState, id: string): TabState =>
  s.order.includes(id) || s.closed.includes(id) ? s : { ...s, order: [...s.order, id] };

export const openTab = (s: TabState, id: string): TabState =>
  id === OVERVIEW ? { ...s, active: id }
    : { order: s.order.includes(id) ? s.order : [...s.order, id], closed: s.closed.filter((c) => c !== id), active: id };

export function closeTab(s: TabState, id: string): TabState {
  const i = s.order.indexOf(id);
  if (i < 0) return s;
  const order = s.order.filter((c) => c !== id);
  return { order, closed: [...s.closed, id], active: s.active === id ? (order[i - 1] ?? OVERVIEW) : s.active };
}

// [cheesecake] put `id` where `target` is
export function moveTab(s: TabState, id: string, target: string): TabState {
  const from = s.order.indexOf(id), to = s.order.indexOf(target);
  if (from < 0 || to < 0 || from === to) return s;
  const order = s.order.filter((c) => c !== id);
  order.splice(to, 0, id);
  return { ...s, order };
}
