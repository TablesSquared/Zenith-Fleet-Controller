import { useEffect, useRef, useState } from 'react';
import type { StatusLevel } from '../api';
import type { App } from '../core/app';
import { useLive } from '../core/hooks';
import { useKeyName } from '../core/names';
import { LogButton, type EventLog } from '../panels/log';
import { Menu, type MenuItem } from './Menu';
import { StatusIcon } from './StatusIcon';
import { ALERT_MS, LEAVE_MS, newAlerts } from './strip';
import { TabStrip } from './TabStrip';

// [cheesecake] slim status line that opens into the tab strip
function Strip({ app }: { app: App }) {
  const { api } = app;
  const [keep, setKeep] = useState(() => api.settings.get<unknown>('stripOpen', false) === true);
  const [shown, setShown] = useState(false);
  const [alert, setAlert] = useState('');
  const hold = useRef({ hover: false, focus: false });
  const timer = useRef(0);
  const root = useRef<HTMLDivElement>(null);
  const open = (ms: number) => {
    clearTimeout(timer.current);
    setShown(true);
    if (ms) timer.current = window.setTimeout(() => { if (!hold.current.hover && !hold.current.focus) { setShown(false); setAlert(''); } }, ms);
  };

  const robots = useLive(() => [...api.robots.get().values()].map((r) => ({ id: r.id, name: r.info?.name ?? r.id, level: api.status(r).level, text: api.status(r).text })),
    [api.robots, app.registry.statuses]);
  const before = useRef(new Map<string, StatusLevel>());
  useEffect(() => {
    const now = new Map(robots.map((r) => [r.id, r.level]));
    const bad = newAlerts(before.current, now);
    before.current = now;
    if (!bad.length) return;
    const r = robots.find((x) => x.id === bad[0])!;
    setAlert(`${r.name}: ${r.text}`);
    open(ALERT_MS);
  });

  useEffect(() => {
    let last = app.strip.get();
    const offPoke = app.strip.subscribe((poke) => {
      if (poke === last) return;
      last = poke;
      open(ALERT_MS);
      if (poke.focus) requestAnimationFrame(() => root.current?.querySelector<HTMLElement>('[role=tab][tabindex="0"]')?.focus());
    });
    return () => { offPoke(); clearTimeout(timer.current); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const stripKey = useKeyName(app, 'strip');
  const visible = keep || shown;
  return (
    <div className={`strip${visible ? ' open' : ''}`} ref={root}
      onPointerEnter={(e) => { if (e.pointerType !== 'mouse') return; hold.current.hover = true; open(0); }}
      onPointerLeave={(e) => { if (e.pointerType !== 'mouse') return; hold.current.hover = false; open(LEAVE_MS); }}
      onFocus={(e) => { if (!e.target.matches(':focus-visible')) return; hold.current.focus = true; open(0); }}
      onKeyDown={(e) => { if (e.key === 'Escape') { (document.activeElement as HTMLElement).blur(); hold.current = { hover: false, focus: false }; setShown(false); } }}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) { hold.current.focus = false; open(LEAVE_MS); } }}>
      <button className="marks" aria-label={`Show robot tabs${stripKey ? ` (${stripKey})` : ''}. ${robots.map((r) => `${r.name} ${r.text}`).join(', ')}`}
        aria-expanded={visible} tabIndex={visible ? -1 : 0} onClick={() => open(ALERT_MS)}>
        {robots.map((r) => <span key={r.id} title={`${r.name}, ${r.text}`}><StatusIcon level={r.level} /></span>)}
      </button>
      <div className="strip-body">
        <TabStrip app={app} />
        <button className="keep" aria-pressed={keep} onClick={() => { api.settings.set('stripOpen', !keep); setKeep(!keep); }}>Keep open</button>
      </div>
      <span className="sr-only" role="status">{alert}</span>
    </div>
  );
}

export function TopBar({ app, log }: { app: App; log: EventLog }) {
  const { api } = app;
  const link = useLive(() => api.link.get(), [api.link]);
  const stopKey = useKeyName(app, 'stopAll');
  const items = (): MenuItem[] => [
    { label: 'Command palette', run: () => app.palette.set(true) },
    { label: 'Controls guide', checked: app.controls.guide.get() === 'open', run: () => app.controls.guide.set(app.controls.guide.get() === 'open' ? 'collapsed' : 'open') },
    { label: 'Controls settings', run: () => app.editing.set(true) },
  ];
  return (
    <header>
      <Strip app={app} />
      <div className="corner">
        {link !== 'open' && <b className="warn card" role="status">router {link}</b>}
        <div className="tools card">
          <LogButton log={log} />
          <Menu label="Menu" icon="settings" items={items} />
        </div>
        <button className="stop" title={stopKey} aria-keyshortcuts={stopKey} onClick={() => api.stopAll()}>STOP ALL</button>
      </div>
    </header>
  );
}
