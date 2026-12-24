import type { StatusLevel } from '../api';

// [cheesecake] one shape per level so status never relies on colour
const SHAPES: Record<StatusLevel, React.ReactNode> = {
  idle: <circle cx="6" cy="6" r="4" fill="none" />,
  moving: <path d="M3 2l7 4-7 4z" />,
  navigating: <path d="M6 1l5 5-5 5-5-5z" />,
  piloting: <circle cx="6" cy="6" r="5" />,
  other: <><circle cx="6" cy="6" r="4.5" fill="none" /><rect x="4" y="4" width="4" height="4" /></>,
  warning: <path d="M6 1l5.5 10H.5z" />,
  estop: <path d="M3.5 1h5L11 3.500v5L8.5 11h-5L1 8.5v-5z" />,
  offline: <circle cx="6" cy="6" r="4.500" fill="none" strokeDasharray="2.5 2" />,
};

export const StatusIcon = ({ level }: { level: StatusLevel }) => (
  <svg className={`status s-${level}`} viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">{SHAPES[level] ?? SHAPES.idle}</svg>
);
