import type { Panel } from '../../api';
import type { App } from '../../core/app';
import { useLive } from '../../core/hooks';
import { reactPanel } from '../../core/react-panel';
import { Icon } from '../../shell/Icon';
import { Menu, type MenuItem } from '../../shell/Menu';
import { RobotImage } from '../../shell/RobotImage';
import { StatusIcon } from '../../shell/StatusIcon';
import { activity } from '../overview';

function Inspector({ app }: { app: App }) {
  const { api, commandLog } = app;
  const v = useLive(() => {
    const id = app.details.get() ?? '';
    const r = api.robots.get().get(id);
    if (!r) return null;
    const s = r.state, l = r.info?.limits, scale = app.speed.get();
    const speeds = (k: number) => `${(l!.vx * k).toFixed(2)} m/s · side ${(l!.vy * k).toFixed(2)} · ${(l!.wz * k).toFixed(2)} rad/s`;
    // [cheesecake] unknown rows are left out, not shown empty
    const rows: [string, string | null | undefined][] = [
      ['Pose', s?.pose && `${s.pose.x.toFixed(2)}, ${s.pose.y.toFixed(2)} m · yaw ${Math.round((s.pose.yaw * 180) / Math.PI)}°`],
      ['Velocity', s && `${s.vel.vx.toFixed(2)}, ${s.vel.vy.toFixed(2)} m/s · ${s.vel.wz.toFixed(2)} rad/s`],
      ['Navigation', s && s.nav !== 'idle' ? s.nav : null],
      ['Mode', s?.mode],
      ['Pilot', s?.operator === api.operator.id ? 'You' : s?.operator ? s.operator_name || s.operator : null],
      ['Stop reason', s?.stop_reason],
      ['Command age', s?.cmd_age == null ? null : `${s.cmd_age.toFixed(1)} s`],
      ['Link RTT', r.rtt == null ? null : `${Math.round(r.rtt)} ms`],
      ['Limits', l && speeds(1)],
      [`At ${Math.round(scale * 100)}% speed`, l && speeds(scale)],
      ['Kind', r.info?.kind],
    ];
    const view = app.view(id);
    return {
      id, name: r.info?.name ?? id, online: r.online, level: api.status(r).level, activity: activity(r, api),
      battery: s?.battery == null ? null : Math.round(s.battery * 100),
      mine: api.piloted.get().has(id), estop: s?.estop ?? false, mode: s?.mode ?? '', modes: r.info?.modes ?? [],
      views: view.choices, view: view.current,
      rows: rows.filter((x): x is [string, string] => !!x[1]),
      extra: Object.entries(s?.extra ?? {}).slice(0, 40).map(([k, x]) => [k, (typeof x === 'string' ? x : JSON.stringify(x) ?? '').slice(0, 200)] as [string, string]),
      log: commandLog.get().filter((e) => e.robot === id).slice(-30).reverse(),
    };
  }, [app.details, api.robots, api.piloted, app.speed, app.views, commandLog, app.registry.panels]);

  if (!v) return null;
  const items = (): MenuItem[] => [
    ...(v.views.length ? [{ heading: 'View' }, ...v.views.map((c) => ({ label: c.title, checked: v.view === c.id, run: () => app.pickView(v.id, c.id) }))] : []),
    ...(v.modes.length ? [{ heading: 'Mode' }, ...v.modes.map((m) => ({
      label: m, checked: v.mode === m, disabled: !v.mine && 'Pilot first', run: () => { api.call(v.id, 'mode', { mode: m }); },
    }))] : []),
    { heading: 'Robot' },
    { label: 'E-stop this robot', danger: true, disabled: !v.online && 'Offline', run: () => { api.call(v.id, 'estop'); } },
  ];
  const table = (rows: [string, string][]) => <dl>{rows.map(([k, x]) => <div key={k}><dt>{k}</dt><dd>{x}</dd></div>)}</dl>;
  // [cheesecake] a refusal must be seen even with details folded
  const failed = v.log[0] && (v.log[0].outcome === 'refused' || v.log[0].outcome === 'timed out') ? v.log[0] : null;
  return (
    <div className="inspector">
      <RobotImage app={app} id={v.id} className="hero" />
      <div className="title">
        <h2>{v.name}</h2>
        <Menu label={`More actions for ${v.name}`} items={items} />
        <button className="icon-button" aria-label="Close details" title="Close details" onClick={() => app.details.set(null)}><Icon name="close" /></button>
      </div>
      <p className={`state s-${v.level}`}><StatusIcon level={v.level} /> {v.activity}{v.battery != null && <span className="muted"> · {v.battery}%</span>}</p>
      {failed && <p className="warn state" role="alert">{failed.rpc} {failed.outcome}{failed.reason && failed.reason !== failed.outcome ? `: ${failed.reason}` : ''}</p>}
      <div className="row">
        {v.mine ? <button onClick={() => api.release(v.id)}>Release</button>
          : <button className="primary" disabled={!v.online} onClick={() => app.confirmPilot(v.id)}>Pilot</button>}
        {v.estop && <button className="danger-text" disabled={!v.mine} title={v.mine ? undefined : 'Pilot first'} onClick={() => api.call(v.id, 'estop_reset')}>Reset e-stop</button>}
      </div>
      <details>
        <summary><Icon name="chevron" /> Details</summary>
        {table(v.rows)}
        {v.extra.length > 0 && <><h3>Extra</h3>{table(v.extra)}</>}
        {v.log.length > 0 && <><h3>Commands</h3>
          <ul className="log">{v.log.map((e) => (
            <li key={e.id} className={e.outcome === 'refused' || e.outcome === 'timed out' ? 'bad' : ''}>
              <time>{new Date(e.t).toLocaleTimeString()}</time> {e.rpc} <b>{e.outcome}</b>{e.reason && e.reason !== e.outcome ? `: ${e.reason}` : ''}
            </li>
          ))}</ul></>}
      </details>
    </div>
  );
}

export const inspectorPanel = (app: App): Panel =>
  reactPanel({ id: 'inspector', title: 'Inspector', slot: 'right', scope: 'both', order: 0 }, () => <Inspector app={app} />);
