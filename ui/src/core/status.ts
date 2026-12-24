import type { Api, Robot, Status, StatusRule } from '../api';

const rule = (id: string, order: number, test: StatusRule['test']): StatusRule => ({ id, order, test });

export const builtinStatuses: StatusRule[] = [
  rule('offline', 0, (r) => (r.online ? null : { level: 'offline', text: 'offline' })),
  rule('estop', 10, (r) => (r.state?.estop ? { level: 'estop', text: 'e-stop' } : null)),
  rule('link', 20, (r) => (r.state?.stop_reason === 'link' ? { level: 'warning', text: 'link lost' } : null)),
  rule('battery', 21, (r) => (r.state?.battery != null && r.state.battery < 0.15 ? { level: 'warning', text: 'low battery' } : null)),
  rule('piloting', 30, (r, api) => (r.state?.operator === api.operator.id ? { level: 'piloting', text: 'you' } : null)),
  rule('other', 40, (r) => (r.state?.operator ? { level: 'other', text: r.state.operator_name || 'piloted' } : null)),
  rule('navigating', 50, (r) => (r.state?.nav === 'active' ? { level: 'navigating', text: 'navigating' } : null)),
  rule('moving', 60, (r) => {
    const v = r.state?.vel;
    return v && (Math.hypot(v.vx, v.vy) > 0.02 || Math.abs(v.wz) > 0.05) ? { level: 'moving', text: 'moving' } : null;
  }),
];

export function statusOf(rules: StatusRule[], r: Robot, api: Api): Status {
  for (const s of [...rules].sort((a, b) => a.order - b.order)) {
    try {
      const out = s.test(r, api);
      if (out) return out;
    } catch (e) { console.warn('status rule', s.id, e); }
  }
  return { level: 'idle', text: r.state ? 'idle' : 'unknown' };
}
