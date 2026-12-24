import { useRef } from 'react';
import type { Panel } from '../../api';
import type { App } from '../../core/app';
import { useLive } from '../../core/hooks';
import { reactPanel } from '../../core/react-panel';
import { RobotImage } from '../../shell/RobotImage';

function Stick({ app }: { app: App }) {
  const knob = useRef<HTMLSpanElement>(null);
  const place = (x: number, y: number) => { knob.current!.style.transform = `translate(${x * 24}px, ${y * 24}px)`; };
  const move = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const box = e.currentTarget.getBoundingClientRect();
    let x = (e.clientX - box.left - box.width / 2) / (box.width / 2);
    let y = (e.clientY - box.top - box.height / 2) / (box.height / 2);
    const len = Math.max(1, Math.hypot(x, y));
    x /= len; y /= len;
    place(x, y);
    app.drive.stickMove(x, y);
  };
  const end = () => { place(0, 0); app.drive.stickEnd(); };
  return (
    <div className="stick" role="img" aria-label="Drive stick"
      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); app.drive.stickStart(); move(e); }}
      onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}>
      <span ref={knob} />
    </div>
  );
}

function DriveStrip({ app }: { app: App }) {
  const { api, group, setGroup } = app;
  const speed = useLive(() => Math.round(app.speed.get() * 100), [app.speed]);
  const sw = useLive(() => app.controls.switches.get(), [app.controls.switches]);
  const off = !sw.keys && !sw.pad && !sw.stick;
  const v = useLive(() => {
    const ids = app.targets();
    const tab = api.tabs.active.get();
    const view = tab === 'overview' ? null : app.view(tab);
    return {
      names: ids.map((id) => api.robots.get().get(id)?.info?.name ?? id).join(', '),
      piloted: api.piloted.get().size,
      group: group.get(),
      tab, views: view?.choices ?? [], view: view?.current ?? '',
      tabName: tab === 'overview' ? '' : api.robots.get().get(tab)?.info?.name ?? tab,
      online: !!api.robots.get().get(tab)?.online, mine: api.piloted.get().has(tab),
      rtt: Math.round(api.robots.get().get(ids[0] ?? '')?.rtt ?? -1),
    };
  }, [api.robots, api.piloted, api.tabs.active, api.selection, app.views, group], 500);
  const views = v.views.length > 0 && (
    <div className="segmented" role="group" aria-label="View">
      {v.views.map((c) => <button key={c.id} aria-pressed={v.view === c.id} onClick={() => app.pickView(v.tab, c.id)}>{c.title}</button>)}
    </div>
  );
  // [cheesecake] not driving: a robot tab only offers Pilot for its robot
  if (!v.piloted) {
    return v.tabName ? (
      <div className="drive pill" role="group" aria-label={v.tabName}>
        <RobotImage app={app} id={v.tab} /><b>{v.tabName}</b>
        <button className="primary" disabled={!v.online} onClick={() => app.confirmPilot(v.tab)}>Pilot</button>
        {views}
      </div>
    ) : null;
  }
  return (
    <div className="drive" role="group" aria-label="Drive">
      {sw.stick && <Stick app={app} />}
      <div className="drive-info">
        <div>{v.names ? <>Driving <b>{v.names}</b>{v.rtt >= 0 && <small> {v.rtt} ms</small>}</> : <span className="muted">Not driving this robot</span>}</div>
        {off && <div className="warn" role="status">Manual driving is off. STOP ALL still works.</div>}
        <label>Speed
          <input type="range" min="10" max="100" step="5" value={speed} onChange={(e) => app.setSpeed(Number(e.target.value) / 100)} />
          <output>{speed}%</output>
        </label>
        <div className="row">
          {views}
          {v.tabName && !v.mine ? <button disabled={!v.online} onClick={() => app.confirmPilot(v.tab)}>Pilot {v.tabName}</button>
            : <button onClick={() => app.targets().forEach((id) => api.release(id))}>Release</button>}
          {(v.group || v.piloted > 1) && (
            <button aria-pressed={v.group} onClick={() => setGroup(!v.group)} title="Send the same input to every robot you pilot">Group drive {v.group ? 'on' : 'off'}</button>
          )}
        </div>
      </div>
    </div>
  );
}

export const drivePanel = (app: App): Panel =>
  reactPanel({ id: 'drive', title: 'Drive', slot: 'overlay', scope: 'both', order: 10 }, () => <DriveStrip app={app} />);
