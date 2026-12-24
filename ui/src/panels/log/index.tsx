import type { Api, Readable } from '../../api';
import { useLive } from '../../core/hooks';
import { json, keyRobot } from '../../core/parse';
import { store } from '../../core/store';
import { Icon } from '../../shell/Icon';
import { useState } from 'react';

interface Event { n: number; t: number; robot: string; level: 'info' | 'warn' | 'error'; text: string }
export interface EventLog { events: Readable<readonly Event[]>; unseen: ReturnType<typeof store<boolean>> }

export function createEventLog(api: Api): EventLog {
  const events = store<readonly Event[]>([]);
  const unseen = store(false);
  const last = new Map<string, number>(); // [cheesecake] a repeating warning toasts once per 30 s
  let n = 0;
  api.subscribe('event', '*', (data, key) => {
    const robot = keyRobot(key);
    const e = json(data) as { level?: unknown; text?: unknown } | null;
    if (!robot || !e || typeof e.text !== 'string') return;
    const level = e.level === 'warn' || e.level === 'error' ? e.level : 'info';
    const text = e.text.slice(0, 500);
    events.set([{ n: ++n, t: Date.now(), robot, level, text } as Event, ...events.get()].slice(0, 200));
    if (level === 'info') return;
    unseen.set(true);
    const same = `${robot}:${text}`;
    if (Date.now() - (last.get(same) ?? 0) < 30_000) return;
    if (last.size > 200) last.clear();
    last.set(same, Date.now());
    api.toast(level, `${api.robots.get().get(robot)?.info?.name ?? robot}: ${text}`);
  });
  return { events, unseen };
}

export function LogButton({ log }: { log: EventLog }) {
  const [open, setOpen] = useState(false);
  const events = useLive(() => (open ? log.events.get() : []), [log.events]);
  const unseen = useLive(() => log.unseen.get(), [log.unseen]);
  const list = open ? log.events.get() : events;
  const label = unseen ? 'Events, new warnings' : 'Events';
  return (
    <div className="menu" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}
      onKeyDown={(e) => { if (e.key === 'Escape') { setOpen(false); (e.currentTarget.firstChild as HTMLElement).focus(); } }}>
      <button className="icon-button" aria-label={label} title={label} aria-expanded={open} onClick={() => { setOpen(!open); log.unseen.set(false); }}>
        <Icon name="log" />{unseen && <span className="badge" />}
      </button>
      {open && (
        <div className="menu-list events" tabIndex={0} aria-label="Event list">
          {!list.length ? <p className="muted">No events.</p> : (
            <ul className="log">{list.map((e) => (
              <li key={e.n} className={e.level}>
                <time>{new Date(e.t).toLocaleTimeString()}</time> <b>{e.robot}</b> {e.level !== 'info' && <em>{e.level}</em>} {e.text}
              </li>
            ))}</ul>
          )}
        </div>
      )}
    </div>
  );
}
