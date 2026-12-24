// [cheesecake] one icon set: 16 grid, 1.5 stroke, currentColor. Names live on the button around it.
const PATHS = {
  close: 'M4 4l8 8M12 4l-8 8',
  plus: 'M8 3v10M3 8h10',
  more: 'M3.5 8h.01M8 8h.01M12.5 8h.01',
  log: 'M5.500 4h8M5.500 8h8M5.500 12h8M2.500 4h.01M2.500 8h.01M2.500 12h.01',
  columns: 'M2.500 3.500h11v9h-11zM6.500 3.500v9M10 3.500v9',
  settings: 'M2 5h7M12 5h2M2 11h2M7 11h7M10.500 3.500v3M5.500 9.500v3',
  invert: 'M5 13V3M2.500 5.500L5 3l2.500 2.500M11 3v10M8.500 10.500L11 13l2.500-2.500',
  chevron: 'M6 4l4 4-4 4',
  check: 'M3 8.500l3 3 7-7',
  control: 'M8 2.500a5.500 5.500 0 1 0 0 11a5.500 5.500 0 0 0 0-11zM8 6.500a1.500 1.500 0 1 0 0 3a1.500 1.500 0 0 0 0-3zM2.500 8h4M9.500 8h4M8 9.500v4',
  stop: 'M5.500 2.500h5l3 3v5l-3 3h-5l-3-3v-5zM6 8h4',
  goto: 'M8 14s4.500-4.200 4.500-7.500a4.500 4.500 0 0 0-9 0C3.500 9.800 8 14 8 14zM8 6.500h.01',
  camera: 'M2 5.500h3l1-2h4l1 2h3v7H2zM8 7a2 2 0 1 0 0 4a2 2 0 0 0 0-4z',
  follow: 'M8 2.500v2.500M8 11v2.500M2.500 8H5M11 8h2.500M8 6a2 2 0 1 0 0 4a2 2 0 0 0 0-4z',
  details: 'M8 2.500a5.500 5.500 0 1 0 0 11a5.500 5.500 0 0 0 0-11zM8 7.500v3.500M8 5h.01',
  reset: 'M3.500 8a4.500 4.500 0 1 0 1.500-3.300M5 2v3h3',
  list: 'M2.500 3.500h11v3.500h-11zM2.500 9.500h11V13h-11z',
};
export type IconName = keyof typeof PATHS;

// [cheesecake] a plugin may pass its own SVG path data instead of a name
export const Icon = ({ name, size = 16 }: { name: IconName | (string & {}); size?: 16 | 20 }) => (
  <svg className="icon" viewBox="0 0 16 16" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={name === 'more' ? 2.2 : 1.5}
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={Object.hasOwn(PATHS, name) ? PATHS[name as IconName] : name} /></svg>
);
