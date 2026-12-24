// [cheesecake] which robots just turned bad enough to show their tab
import type { StatusLevel } from '../api';

export const ALERT_MS = 4000, LEAVE_MS = 600;
const BAD: StatusLevel[] = ['warning', 'estop', 'offline'];
export const newAlerts = (before: ReadonlyMap<string, StatusLevel>, now: ReadonlyMap<string, StatusLevel>) =>
  [...now].filter(([id, level]) => BAD.includes(level) && before.has(id) && before.get(id) !== level).map(([id]) => id);
