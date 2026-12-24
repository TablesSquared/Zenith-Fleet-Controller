import { useRef, useState } from 'react';
import type { Column, Panel, Robot } from '../../api';
import type { App } from '../../core/app';
import { useLive } from '../../core/hooks';
import { reactPanel } from '../../core/react-panel';
import { Menu, type MenuItem } from '../../shell/Menu';
import { RobotImage } from '../../shell/RobotImage';
import { StatusIcon } from '../../shell/StatusIcon';

const ago = (ms: number) => {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  return s < 90 ? `${s} s ago` : `${Math.round(s / 60)} min ago`;
};

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// [cheesecake] one plain line: what the robot is doing
export function activity(r: Robot, api: App['api']): string {
  const s = api.status(r);
  if (s.level === 'offline') return r.lastSeen ? `Offline, seen ${ago(r.lastSeen)}` : 'Offline';
  if (s.level === 'estop') return 'E-stopped';
  if (s.level === 'piloting') return 'Piloted by you';
  if (s.level === 'other') return `Piloted by ${s.text}`;
  return cap(s.text);
}

const DEFAULT = ['name', 'activity', 'battery'];
export const overviewColumns: Column[] = [
  { id: 'name', title: 'Name', order: 20, text: (r) => r.info?.name ?? r.id },
  { id: 'activity', title: 'Activity', order: 30, text: (r, api) => activity(r, api as App['api']) },
  { id: 'battery', title: 'Battery', order: 40, text: (r) => (r.state?.battery == null ? '' : `${Math.round(r.state.battery * 100)}%`), sort: (r) => r.state?.battery ?? -1 },
  { id: 'status', title: 'Status', order: 50, text: (r, api) => api.status(r).text, sort: (r) => (r.online ? 0 : 1) },
  { id: 'rtt', title: 'Link RTT', order: 60, text: (r) => (r.rtt == null ? '' : `${Math.round(r.rtt)} ms`), sort: (r) => r.rtt ?? Infinity },
  { id: 'pilot', title: 'Pilot', order: 70, text: (r, api) => (!r.state?.operator ? '' : r.state.operator === api.operator.id ? 'You' : r.state.operator_name || r.state.operator) },
];

function Table({ app }: { app: App }) {
  const { api, registry } = app;
  const [sort, setSort] = useState<{ col: string; dir: 1 | -1 }>({ col: 'name', dir: 1 });
  const [extra, setExtra] = useState<string[]>(() => api.settings.get<string[]>('columns', []));
  const body = useRef<HTMLTableSectionElement>(null);
  const shownExtra = Array.isArray(extra) ? extra : [];
  const view = useLive(() => {
    const cols = [...registry.columns.get()].sort((a, b) => a.order - b.order);
    const safe = <T,>(fn: () => T, or: T): T => { try { return fn(); } catch { return or; } };
    const key = (c: Column, r: Robot) => safe(() => (c.sort ? c.sort(r) : c.text(r, api)), '' as string | number);
    const by = cols.find((c) => c.id === sort.col);
    const robots = [...api.robots.get().values()].sort((a, b) => {
      if (!by) return 0;
      const x = key(by, a), y = key(by, b);
      return sort.dir * (typeof x === 'number' && typeof y === 'number' ? (x === y ? 0 : x < y ? -1 : 1) : String(x).localeCompare(String(y)));
    });
    const text = (id: string, r: Robot) => safe(() => cols.find((c) => c.id === id)!.text(r, api), '');
    const more = cols.filter((c) => !DEFAULT.includes(c.id));
    const on = more.filter((c) => shownExtra.includes(c.id));
    return {
      all: cols.map((c) => ({ id: c.id, title: c.title })),
      more: more.map((c) => ({ id: c.id, title: c.title })),
      on: on.map((c) => ({ id: c.id, title: c.title })),
      rows: robots.map((r) => ({
        id: r.id, name: r.info?.name ?? r.id, level: api.status(r).level, online: r.online, pose: !!r.state?.pose,
        mine: api.piloted.get().has(r.id), selected: api.selection.get().has(r.id),
        activity: text('activity', r), battery: text('battery', r), cells: on.map((c) => text(c.id, r)),
      })),
    };
  }, [api.robots, api.selection, api.piloted, registry.columns], 1000);

  // [cheesecake] a row opens the wheel; only Control takes the robot
  const move = (i: number) => body.current?.querySelectorAll<HTMLElement>('tr.robot')[i]?.focus();
  const menu = (): MenuItem[] => [
    ...(view.more.length ? [{ heading: 'Columns' }, ...view.more.map((c) => ({
      label: c.title, checked: shownExtra.includes(c.id), keepOpen: true,
      run: () => {
        const next = shownExtra.includes(c.id) ? shownExtra.filter((x) => x !== c.id) : [...shownExtra, c.id];
        api.settings.set('columns', next);
        setExtra(next);
      },
    }))] : []),
    { heading: 'Sort by' },
    ...view.all.map((c) => ({
      label: c.title + (sort.col === c.id ? (sort.dir === 1 ? ', ascending' : ', descending') : ''), checked: sort.col === c.id,
      run: () => setSort({ col: c.id, dir: sort.col === c.id && sort.dir === 1 ? -1 : 1 }),
    })),
  ];

  if (!view.rows.length) return <p className="muted pad">No robots yet. Start an agent, or run <code>zfleet demo</code>.</p>;
  return (
    <div className="fleet">
      <div className="fleet-head">
        <span><b>{view.rows.length}</b> robot{view.rows.length === 1 ? '' : 's'}</span>
        <Menu className="reveal" label="Columns and sorting" icon="columns" items={menu} />
      </div>
      <table className="robots">
        <thead className={view.on.length ? undefined : 'sr-only'}>
          <tr><th>Robot</th>{view.on.map((c) => <th key={c.id}>{c.title}</th>)}<th><span className="sr-only">Battery</span></th></tr>
        </thead>
        <tbody ref={body}>
          {view.rows.map((r, i) => (
            <tr key={r.id} className={`robot${r.online ? '' : ' offline'} s-${r.level}`} tabIndex={0} aria-selected={r.selected}
              onClick={() => app.wheel.show(r.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); app.wheel.show(r.id); }
                else if (e.key === 'ArrowDown') { e.preventDefault(); move(i + 1); }
                else if (e.key === 'ArrowUp') { e.preventDefault(); move(i - 1); }
              }}>
              <td>
                <span className="who">
                  <span className="avatar big"><RobotImage app={app} id={r.id} />{r.level !== 'idle' && <StatusIcon level={r.level} />}</span>
                  <span className="who-text">
                    <b>{r.name}</b>
                    <small>{[r.activity, r.selected && !r.pose ? 'no position' : ''].filter(Boolean).join(' · ')}</small>
                  </span>
                </span>
              </td>
              {view.on.map((c, j) => <td key={c.id}>{r.cells[j]}</td>)}
              <td className="charge" aria-label={r.battery ? `Battery ${r.battery}` : undefined}>{r.battery.replace('%', '')}{r.battery && <small>%</small>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export const overviewPanel = (app: App): Panel =>
  reactPanel({ id: 'overview', title: 'Robots', slot: 'right', scope: 'overview', order: 0 }, () => <Table app={app} />);
