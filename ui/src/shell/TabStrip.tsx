import { useRef, useState } from 'react';
import type { App } from '../core/app';
import { useLive } from '../core/hooks';
import { moveTab, OVERVIEW } from '../core/tabs';
import { Icon } from './Icon';
import { RobotImage } from './RobotImage';
import { StatusIcon } from './StatusIcon';

export function TabStrip({ app }: { app: App }) {
  const { api, tabState, registry } = app;
  const [adding, setAdding] = useState(false);
  const drag = useRef<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const view = useLive(() => {
    const s = tabState.get(), robots = api.robots.get();
    const info = (id: string) => {
      const r = robots.get(id)!;
      const status = api.status(r);
      const seen = !r.online && r.lastSeen ? `, last seen ${new Date(r.lastSeen).toLocaleTimeString()}` : '';
      return { id, name: r.info?.name ?? id, level: status.level, text: status.text, title: status.text + seen };
    };
    return {
      active: s.active,
      tabs: s.order.filter((id) => robots.has(id)).map(info),
      closed: s.closed.filter((id) => robots.has(id)).map(info),
    };
  }, [tabState, api.robots, registry.statuses]);

  const focus = (id: string) => requestAnimationFrame(() => list.current?.querySelector<HTMLElement>(`[data-tab="${id}"]`)?.focus());
  const go = (id: string) => { api.tabs.open(id); focus(id); };
  const ids = [OVERVIEW, ...view.tabs.map((t) => t.id)];

  function onKey(e: React.KeyboardEvent, id: string) {
    const i = ids.indexOf(id);
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (step && e.shiftKey && (e.ctrlKey || e.altKey)) {
      e.preventDefault();
      if (id !== OVERVIEW && ids[i + step] && ids[i + step] !== OVERVIEW) { tabState.set(moveTab(tabState.get(), id, ids[i + step])); focus(id); }
    } else if (step) { e.preventDefault(); go(ids[(i + step + ids.length) % ids.length]); }
    else if (e.key === 'Home') { e.preventDefault(); go(ids[0]); }
    else if (e.key === 'End') { e.preventDefault(); go(ids[ids.length - 1]); }
    else if (e.key === 'Delete' && id !== OVERVIEW) { e.preventDefault(); api.tabs.close(id); focus(ids[i - 1]); }
  }

  const tab = (id: string) => ({
    id: `tab-${id}`, 'data-tab': id, role: 'tab', 'aria-selected': view.active === id, 'aria-controls': 'main',
    tabIndex: view.active === id ? 0 : -1, onKeyDown: (e: React.KeyboardEvent) => onKey(e, id),
  });

  return (
    <nav className="tabstrip">
      <div role="tablist" aria-label="Robots" className="tabs" ref={list}>
        <button {...tab(OVERVIEW)} className="tab" onClick={() => api.tabs.open(OVERVIEW)}>Overview</button>
        {view.tabs.map((t) => (
          <span key={t.id} role="presentation" className={`tabwrap${t.level === 'offline' ? ' offline' : ''}`} draggable
            onDragStart={(e) => { drag.current = t.id; e.dataTransfer.setData('text/plain', t.id); }}
            onDragOver={(e) => drag.current && e.preventDefault()}
            onDrop={(e) => { e.preventDefault(); if (drag.current) tabState.set(moveTab(tabState.get(), drag.current, t.id)); drag.current = null; }}
            onDragEnd={() => { drag.current = null; }}>
            <button {...tab(t.id)} onClick={() => { api.tabs.open(t.id); app.wheel.show(t.id); }} className={`tab s-${t.level}`} title={`${t.name}, ${t.title}`} aria-label={`${t.name}, ${t.title}`}>
              <span className="avatar"><RobotImage app={app} id={t.id} />{t.level !== 'idle' && <StatusIcon level={t.level} />}</span>
              {t.name}
              {['other', 'warning', 'estop', 'offline'].includes(t.level) && <small>{t.text}</small>}
            </button>
            <button className="close icon-button" tabIndex={-1} aria-label={`Close ${t.name}`} title={`Close ${t.name}`} onClick={() => api.tabs.close(t.id)}><Icon name="close" /></button>
          </span>
        ))}
      </div>
      {view.closed.length > 0 && (
        <div className="reopen" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setAdding(false); }}
          onKeyDown={(e) => e.key === 'Escape' && setAdding(false)}>
          <button className="icon-button" aria-label="Reopen a closed tab" title="Reopen a closed tab" aria-expanded={adding} onClick={() => setAdding(!adding)}><Icon name="plus" /></button>
          {adding && (
            <ul>{view.closed.map((t) => (
              <li key={t.id}><button onClick={() => { setAdding(false); go(t.id); }}><StatusIcon level={t.level} /> {t.name} <small>{t.text}</small></button></li>
            ))}</ul>
          )}
        </div>
      )}
    </nav>
  );
}
