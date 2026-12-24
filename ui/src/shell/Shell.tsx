import { useEffect, useRef } from 'react';
import type { Panel, Slot } from '../api';
import type { App } from '../core/app';
import { useLive } from '../core/hooks';
import { OVERVIEW } from '../core/tabs';
import { onFrame, robotScreen, setInsets } from '../map';
import { ControlsDialog } from '../panels/controls/Settings';
import type { EventLog } from '../panels/log';
import { ConfirmDialog, NameDialog, Palette } from './Dialogs';
import { Icon } from './Icon';
import { PanelHost } from './PanelHost';
import { TopBar } from './TopBar';
import { WheelLayer } from './wheel/Wheel';

const byOrder = (a: Panel, b: Panel) => (a.order ?? 100) - (b.order ?? 100);

function Center({ app, tab, panels }: { app: App; tab: string; panels: Panel[] }) {
  const { api } = app;
  const view = useLive(() => (tab === OVERVIEW ? '' : app.view(tab).current), [api.robots, app.views, app.registry.panels]);
  const shown = tab === OVERVIEW || view === 'split' || panels.length < 2 ? panels : panels.filter((p) => p.id === view);
  // [cheesecake] keys keep "both" panels mounted across tabs, remount robot ones per robot
  return <div className="center">{shown.map((p) => <PanelHost key={p.scope === 'robot' ? `${p.id}:${tab}` : p.id} panel={p} api={api} />)}</div>;
}

// [cheesecake] thin line from the detail card to its robot
function Leader({ id, card }: { id: string; card: React.RefObject<HTMLElement | null> }) {
  const line = useRef<SVGLineElement>(null);
  useEffect(() => {
    const draw = () => {
      const l = line.current, box = card.current?.getBoundingClientRect();
      const at = document.querySelector('.zmap canvas') ? robotScreen(id) : null;
      const on = !!l && !!box && !!at && at.x < box.left - at.r - 8;
      l?.setAttribute('visibility', on ? 'visible' : 'hidden');
      if (!on) return;
      for (const [k, v] of [['x1', box.left], ['y1', box.top + 24], ['x2', at.x + at.r + 4], ['y2', at.y]] as const) l.setAttribute(k, String(v));
    };
    const off = onFrame(draw);
    const t = setInterval(draw, 500);
    draw();
    return () => { off(); clearInterval(t); };
  }, [id, card]);
  return <svg className="leader" aria-hidden="true"><line ref={line} visibility="hidden" /></svg>;
}

export function Shell({ app, log }: { app: App; log: EventLog }) {
  const { api, registry, toasts, dismiss } = app;
  const card = useRef<HTMLElement>(null);
  const panels = useLive(() => registry.panels.get().map((p) => p.id), [registry.panels]);
  const tab = useLive(() => api.tabs.active.get(), [api.tabs.active]);
  const features = useLive(() => api.robots.get().get(api.tabs.active.get())?.info?.features ?? [], [api.robots, api.tabs.active]);
  const messages = useLive(() => toasts.get(), [toasts]);
  const ui = useLive(() => ({
    fleet: api.tabs.active.get() === OVERVIEW && app.fleetOpen(),
    robots: api.robots.get().size > 0,
    details: app.details.get(), driving: api.piloted.get().size > 0,
  }), [api.tabs.active, api.robots, api.piloted, app.fleet, app.details]);

  // [cheesecake] the map centres on what the cards leave free
  useEffect(() => {
    const wide = innerWidth > 700;
    setInsets({ top: 48, left: ui.fleet && wide ? 360 : 44, right: ui.details && wide ? 312 : 0, bottom: ui.driving ? 110 : 0 });
  }, [ui.fleet, ui.details, ui.driving, panels.length]);

  const all = panels.length ? [...registry.panels.get()].sort(byOrder) : [];
  const slot = (s: Slot) => all.filter((p) => p.slot === s
    && (p.scope === 'both' || p.scope === (tab === OVERVIEW ? 'overview' : 'robot'))
    && (tab === OVERVIEW || !p.requires || p.requires.every((f) => features.includes(f))));
  const host = (p: Panel) => <PanelHost key={p.scope === 'robot' ? `${p.id}:${tab}` : p.id} panel={p} api={api} />;
  // [cheesecake] right slot: overview panels are the fleet card, the rest the detail card
  const right = all.filter((p) => p.slot === 'right');
  const list = right.filter((p) => p.scope === 'overview');
  const detail = right.filter((p) => p.scope !== 'overview');

  return (
    <div className="app">
      <TopBar app={app} log={log} />
      <main id="main" role="tabpanel" aria-label={tab === OVERVIEW ? 'Overview' : undefined} aria-labelledby={tab === OVERVIEW ? undefined : `tab-${tab}`}>
        <Center app={app} tab={tab} panels={slot('center')} />
        {tab === OVERVIEW && ui.robots && (
          <button className="fleet-handle card icon-button" aria-label="Robot list" title="Robot list (L)" aria-expanded={ui.fleet}
            onClick={() => app.fleet.set(!ui.fleet)}><Icon name="list" size={20} /></button>
        )}
        {(ui.fleet || !ui.robots) && tab === OVERVIEW && <aside className="fleet-card card">{list.map(host)}</aside>}
        {ui.details && <><Leader id={ui.details} card={card} /><aside className="detail-card card" ref={card}>{detail.map(host)}</aside></>}
        <div className="overlay">{slot('overlay').map(host)}</div>
        <footer>{slot('bottom').map(host)}</footer>
      </main>
      <WheelLayer app={app} />
      <div className="toasts">
        {messages.map((t) => (
          <div key={t.id} className={`toast card ${t.level}`} role={t.level === 'error' ? 'alert' : 'status'}>
            <b>{t.level === 'error' ? 'Error' : t.level === 'warn' ? 'Warning' : 'Info'}</b> <span>{t.text}</span>
            <button className="icon-button" aria-label="Dismiss" title="Dismiss" onClick={() => dismiss(t.id)}><Icon name="close" /></button>
          </div>
        ))}
      </div>
      <ConfirmDialog app={app} />
      <NameDialog app={app} />
      <Palette app={app} />
      <ControlsDialog app={app} />
    </div>
  );
}
