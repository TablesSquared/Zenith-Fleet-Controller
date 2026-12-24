import { useEffect, useRef, useState } from 'react';
import type { App } from '../../core/app';
import { inputName } from '../../core/bindings';
import { useLive } from '../../core/hooks';
import { layout } from '../../core/names';
import { hideName, onFrame, robotScreen } from '../../map';
import { Icon } from '../Icon';
import { RobotImage } from '../RobotImage';
import { places } from './actions';

const RADIUS = 108, MAX = 8;

function Ring({ app, id }: { app: App; id: string }) {
  const { api, wheel } = app;
  const box = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  const set = useLive(() => app.controls.bindings.get(), [app.controls.bindings]);
  const v = useLive(() => {
    const r = api.robots.get().get(id);
    return r ? {
      name: r.info?.name ?? id, status: api.status(r).text, pose: !!r.state?.pose,
      items: wheel.items(r).map((i) => ({ id: i.action.id, title: i.action.title, icon: i.action.icon, danger: !!i.action.danger, reason: i.reason })),
    } : null;
  }, [api.robots, api.piloted, app.registry.actions]);

  useEffect(() => {
    if (!v) wheel.close(true);
  }, [v, wheel]);

  useEffect(() => {
    const el = box.current!;
    const before = document.activeElement as HTMLElement | null;
    const byKey = !!before?.matches(':focus-visible'); // [cheesecake] a mouse click must not get focus back, it would pin the tab strip
    el.focus();
    // [cheesecake] stay on the robot while the map glides or it moves
    const place = () => {
      const at = document.querySelector('.zmap canvas') ? robotScreen(id) : null;
      el.style.setProperty('--x', `${at ? at.x : innerWidth / 2}px`);
      el.style.setProperty('--y', `${at ? at.y : innerHeight / 2}px`);
    };
    place();
    const off = onFrame(place);
    addEventListener('resize', place);
    const all = () => [...el.querySelectorAll<HTMLButtonElement>('[role=menuitem]')];
    wheel.ui.move = (step) => {
      const list = all(), i = list.indexOf(document.activeElement as HTMLButtonElement);
      list[i < 0 ? (step > 0 ? 0 : list.length - 1) : (i + step + list.length) % list.length]?.focus();
    };
    wheel.ui.activate = () => {
      const on = document.activeElement as HTMLElement | null;
      (on && el.contains(on) && on !== el ? on : all()[0])?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    };
    return () => {
      off();
      removeEventListener('resize', place);
      if (byKey && before?.isConnected) before.focus({ preventScroll: true });
      else before?.blur();
    };
  }, [id, wheel]);

  const key = (action: string) => {
    const b = (set[`wheel:${action === 'reset' ? 'stop' : action}`] ?? []).find((x) => x.type === 'key');
    return b ? inputName(b, layout.get()) : '';
  };
  const items = v?.items ?? [];
  const shown = items.length > MAX ? items.slice(0, MAX - 1) : items;
  const hidden = items.slice(shown.length);
  const ids = [...shown.map((i) => i.id), ...(hidden.length ? ['more'] : [])];
  const angles = places(ids);
  const at = (i: number): React.CSSProperties => {
    const a = (angles[i] * Math.PI) / 180;
    return { transform: `translate(-50%, -50%) translate(${Math.sin(a) * RADIUS}px, ${-Math.cos(a) * RADIUS}px)` };
  };

  return (
    <div className="wheel-layer">
      <div className="scrim" data-testid="scrim" onPointerDown={(e) => { e.preventDefault(); wheel.close(true); }} />
      <div className="wheel" ref={box} role="menu" aria-label={`Commands for ${v?.name ?? id}`} tabIndex={-1}>
        <svg className="spokes" viewBox="-160 -160 320 320" aria-hidden="true">
          <circle r="38" />
          {angles.map((a, i) => <line key={ids[i]} x1="0" y1="-38" x2="0" y2={-RADIUS + 28} transform={`rotate(${a})`} />)}
        </svg>
        {v && !v.pose && <span className="wheel-image"><RobotImage app={app} id={id} /></span>}
        <p className="wheel-name"><b>{v?.name}</b> <span>{v?.status}{v && !v.pose ? ' · no position' : ''}</span></p>
        {shown.map((it, i) => (
          <button key={it.id} role="menuitem" className={`choice${it.danger ? ' stop-choice' : ''}${it.id === 'control' ? ' main' : ''}`} style={at(i)}
            aria-disabled={!!it.reason} aria-keyshortcuts={key(it.id) || undefined} title={it.reason ?? it.title}
            // [cheesecake] Stop acts on press; detail 0 is a keyboard or gamepad activation
            onPointerDown={it.id === 'stop' ? (e) => { if (e.button === 0) wheel.choose(it.id); } : undefined}
            onClick={(e) => { if (it.id !== 'stop' || e.detail === 0) wheel.choose(it.id); }}>
            <Icon name={it.icon} size={20} />
            <span>{it.title}</span>
            {key(it.id) && <kbd>{key(it.id)}</kbd>}
            {it.reason && <small>{it.reason}</small>}
          </button>
        ))}
        {hidden.length > 0 && (
          <button role="menuitem" className="choice" style={at(shown.length)} aria-expanded={more} onClick={() => setMore(!more)}><Icon name="more" size={20} /><span>More</span></button>
        )}
        {more && (
          <div className="wheel-more">{hidden.map((it) => (
            <button key={it.id} role="menuitem" aria-disabled={!!it.reason} title={it.reason ?? undefined} onClick={() => wheel.choose(it.id)}>{it.title}{it.reason && <small> {it.reason}</small>}</button>
          ))}</div>
        )}
      </div>
    </div>
  );
}

export function WheelLayer({ app }: { app: App }) {
  const id = useLive(() => app.wheel.open.get(), [app.wheel.open]);
  useEffect(() => hideName(id), [id]);
  // [cheesecake] only a click on the map opens it; other selection changes do not
  useEffect(() => {
    let was: ReadonlySet<string> | null = null;
    const up = (e: PointerEvent) => {
      if (!(e.target instanceof HTMLCanvasElement) || !e.target.closest('.zmap') || e.shiftKey) return;
      was = app.api.selection.get();
      setTimeout(() => (was = null)); // [cheesecake] the map selects during this same event
    };
    addEventListener('pointerup', up, true);
    const off = app.api.selection.subscribe((sel) => {
      const before = was;
      if (!before || sel.size !== 1) return;
      was = null;
      app.wheel.show([...sel][0], before);
    });
    return () => { removeEventListener('pointerup', up, true); off(); };
  }, [app]);
  return id ? <Ring key={id} app={app} id={id} /> : null;
}
