// [cheesecake] pointer, keyboard and the small HTML controls over the canvas
import type { MapApi, MapLayer, MapView, Robot } from '../api';
import { STALE_MS, type Core, type Goal, type Plan } from './core';
import { MIN_SYMBOL } from './layers';
import { spreadGoals } from './spread';
import { clampScale, MIN_SCALE, niceStep, toScreen, toWorld } from './view';

export interface Engine {
  map: MapApi;
  layers: MapLayer[];
  frames(): string[];
  stopMotion(): void;
  setView(v: MapView): void;
  zoomTo(sx: number, sy: number, factor: number): void;
  fling(vx: number, vy: number): void;
  mapSource(): string | null;
  syncSubscriptions(): void;
  inGeo(): boolean;
  geoPan(dx: number, dy: number): void;
}
export interface Controls { frame(now: number): void; tick(now: number): void; layers(): void; dispose(): void }

const DRAG_PX = 5;

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '', click?: () => void): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  e.textContent = text;
  if (click) e.addEventListener('click', click);
  if (tag === 'button') (e as HTMLButtonElement).type = 'button';
  return e;
}
const button = (text: string, label: string, click: () => void) => {
  const b = h('button', '', text, click);
  b.title = label;
  b.setAttribute('aria-label', label);
  return b;
};

export function attachControls(core: Core, root: HTMLElement, canvas: HTMLCanvasElement, engine: Engine): Controls {
  const { api } = core;
  const { map } = engine;
  let poseTool = false;
  let cursor: [number, number] | null = null;
  let movedAt = 0, fade = 0;

  const robot = (id: string | undefined | null) => (id ? api.robots.get().get(id) : undefined);
  const name = (r: Robot) => r.info?.name ?? r.id;
  const label = (id: string) => robot(id)?.info?.name ?? id;
  const tabRobot = () => robot(api.tabs.active.get());
  const primary = () => robot([...api.selection.get()].pop()) ?? tabRobot();
  const targets = () => {
    const go = robot(core.goalFor?.id);
    if (go) return go.online && go.state?.pose ? [go] : [];
    const ids = api.selection.get().size ? [...api.selection.get()] : [api.tabs.active.get()];
    return ids.map(robot).filter((r): r is Robot => !!r && r.online && api.piloted.get().has(r.id)
      && !!r.info?.features.includes('nav') && !!r.state?.pose && r.info.map_frame === core.frame.get());
  };

  // [cheesecake] chrome
  const bar = h('div', 'zmap-tools');
  const frameSelect = h('select');
  frameSelect.setAttribute('aria-label', 'Map frame');
  frameSelect.addEventListener('change', () => core.frame.set(frameSelect.value));
  const centreZoom = (f: number) => engine.zoomTo(core.size.w / 2, core.size.h / 2, f);
  const followBtn = button('Follow', 'Follow robot', () => toggleFollow());
  const poseBtn = button('Set pose', 'Relocalise: place and drag heading', () => { poseTool = !poseTool; setPlan(null); });
  const layerBox = h('details');
  const layerList = h('div');
  const sheet = h('div', 'zmap-layers');
  sheet.append(layerList, frameSelect, poseBtn);
  layerBox.append(h('summary', '', 'Layers'), sheet);
  // [cheesecake] zoom buttons only where there is no wheel
  if (matchMedia('(pointer: coarse)').matches) bar.append(button('−', 'Zoom out', () => centreZoom(1 / 1.5)), button('+', 'Zoom in', () => centreZoom(1.5)));
  bar.append(followBtn, button('Fit', 'Fit all', () => map.fit()), layerBox);
  const status = h('div', 'zmap-status');
  const foot = h('div', 'zmap-foot');
  const scaleBar = h('div', 'zmap-scale');
  const readout = h('span');
  foot.append(scaleBar, readout);
  const confirm = h('div', 'zmap-confirm');
  const confirmText = h('span');
  const send = button('Send', 'Send (Enter)', () => void commit());
  confirm.append(confirmText, send, button('Cancel', 'Cancel (Esc)', () => { if (core.goalFor) core.goalFor.end(false); else setPlan(null); }));
  root.append(bar, status, foot, confirm);
  confirm.hidden = true;

  function layers() {
    layerList.replaceChildren(...engine.layers.map((l) => {
      const label = h('label');
      const box = h('input');
      box.type = 'checkbox';
      box.checked = !core.hidden.has(l.id);
      box.addEventListener('change', () => {
        if (box.checked) core.hidden.delete(l.id); else core.hidden.add(l.id);
        api.settings.set('map.hidden', [...core.hidden]);
        engine.syncSubscriptions();
        core.invalidate();
      });
      label.append(box, l.id);
      return label;
    }));
  }

  function toggleFollow() {
    const p = primary();
    const next = core.follow.get() || !p?.state?.pose ? null : p.id;
    if (next) map.flyToRobot(next); // [cheesecake] clears follow, so set it after
    core.follow.set(next);
  }

  // [cheesecake] plans: preview first, nothing is sent until confirmed
  function makePlan(kind: Plan['kind'], points: Goal[]): Plan | null {
    if (kind === 'pose') {
      const r = tabRobot();
      return r ? { kind, points, robots: [{ id: r.id, points }], error: '' } : null;
    }
    const who = targets();
    if (!who.length) return null;
    const movers = who.map((r) => ({ id: r.id, x: r.state!.pose!.x, y: r.state!.pose!.y, r: r.info!.footprint_radius }));
    const wall = (x: number, y: number, radius: number) => core.tiles.current?.probe(x, y, radius) === 'wall';
    const spread = points.map((p) => spreadGoals(p.x, p.y, movers, wall));
    return {
      kind, points, error: '',
      robots: movers.map((m) => ({ id: m.id, points: points.map((p, i) => { const [x, y] = spread[i].get(m.id)!; return { x, y, yaw: p.yaw }; }) })),
    };
  }
  function setPlan(plan: Plan | null) {
    core.plan = plan;
    if (!plan) confirm.hidden = true;
    else {
      const who = plan.robots.map((g) => label(g.id)).join(', ');
      const hits = plan.robots.flatMap((g) => g.points.map((p) => core.tiles.current?.probe(p.x, p.y, robot(g.id)?.info?.footprint_radius ?? 0.2)));
      const warn = hits.includes('wall') ? ' · overlaps a wall' : hits.includes('unknown') ? ' · unknown ground' : '';
      const what = plan.kind === 'pose' ? `Set pose of ${who}` : plan.kind === 'route' ? `${plan.points.length} waypoints for ${who}` : `Goal for ${who}`;
      confirmText.textContent = what + warn + (plan.error && ` · ${plan.error}`);
      send.textContent = plan.kind === 'route' ? 'Send route' : plan.kind === 'pose' ? 'Set' : 'Send';
      confirm.hidden = false;
    }
    core.invalidate();
  }
  async function commit() {
    const plan = core.plan;
    if (!plan) return;
    const go = core.goalFor;
    setPlan(null);
    // [cheesecake] "Go to" takes the lease only now, after the confirmation; never forced
    if (go && !api.piloted.get().has(go.id)) {
      const res = await api.pilot(go.id);
      if (!res.ok) { api.toast('error', `${label(go.id)}: ${res.error}`); return go.end(false); }
    }
    const failed = await Promise.all(plan.robots.map(async (g) => {
      const r = robot(g.id);
      let prev = r?.state?.pose ?? g.points[0];
      // [cheesecake] a waypoint without a dragged heading faces along its segment
      const points = g.points.map((p) => { const yaw = p.yaw ?? Math.atan2(p.y - prev.y, p.x - prev.x); prev = { ...p, yaw }; return { x: p.x, y: p.y, yaw }; });
      const res = plan.kind === 'route' ? await api.call(g.id, 'route', { points })
        : plan.kind === 'pose' ? await api.call(g.id, 'set_pose', { ...g.points[0], yaw: g.points[0].yaw ?? r?.state?.pose?.yaw ?? 0 })
        : await api.call(g.id, 'goal', { ...g.points[0] });
      if (res.ok) { if (plan.kind !== 'pose') core.sent.set(g.id, { points: g.points, at: performance.now() }); return ''; }
      api.toast('error', `${label(g.id)}: ${res.error}`);
      return `${label(g.id)}: ${res.error}`;
    }));
    if (plan.kind === 'pose') poseTool = false;
    const error = failed.filter(Boolean).join('; ');
    if (go) return go.end(!error);
    if (error && !core.plan) setPlan({ ...plan, error: `refused: ${error}` });
    else core.invalidate();
  }

  // [cheesecake] pointer handling
  type Drag = { kind: 'press' | 'pan' | 'heading'; x: number; y: number; lx: number; ly: number; shift: boolean; turn?: boolean };
  const pointers = new Map<number, [number, number]>();
  let drag: Drag | null = null;
  let trail: [number, number, number][] = [];
  let beforeClick: Plan | null = null;
  let clickedAt = 0;

  const local = (e: MouseEvent): [number, number] => {
    const r = canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  const hit = (sx: number, sy: number) => {
    const now = performance.now();
    return core.robotsInFrame().find((r) => {
      const p = core.pose(r.id, now);
      if (!p) return false;
      const [x, y] = toScreen(core.view, core.size, p.x, p.y);
      return Math.hypot(x - sx, y - sy) <= Math.max((r.info?.footprint_radius ?? 0.2) * core.view.scale, MIN_SYMBOL) + 4;
    });
  };
  const onPreview = (sx: number, sy: number) => {
    const plan = core.plan;
    if (!plan) return false;
    const radius = robot(plan.robots[0]?.id)?.info?.footprint_radius ?? 0.2;
    const last = plan.points[plan.points.length - 1];
    const [x, y] = toScreen(core.view, core.size, last.x, last.y);
    return Math.hypot(x - sx, y - sy) <= Math.max(radius * core.view.scale, MIN_SYMBOL) + 4;
  };
  const world = (sx: number, sy: number): Goal => { const [x, y] = toWorld(core.view, core.size, sx, sy); return { x, y, yaw: null }; };

  function down(e: PointerEvent) {
    canvas.focus({ preventScroll: true });
    canvas.setPointerCapture(e.pointerId);
    const [x, y] = local(e);
    pointers.set(e.pointerId, [x, y]);
    engine.stopMotion();
    if (pointers.size > 1) { drag = null; return; }
    if (e.button === 2) return;
    drag = { kind: 'press', x, y, lx: x, ly: y, shift: e.shiftKey };
    trail = [[x, y, e.timeStamp]];
    const modified = e.ctrlKey || e.altKey || e.metaKey;
    if (poseTool && e.button === 0) { setPlan(makePlan('pose', [world(x, y)])); drag.kind = 'heading'; }
    else if (onPreview(x, y)) drag.turn = true; // [cheesecake] dragging the preview only turns it, a plain click may confirm
    else if (modified && targets().length) { setPlan(makePlan('goal', [world(x, y)])); drag.kind = 'heading'; }
  }

  function move(e: PointerEvent) {
    const [x, y] = local(e);
    cursor = [x, y];
    movedAt = performance.now();
    clearTimeout(fade);
    fade = window.setTimeout(readoutText, 1600); // [cheesecake] coordinates leave when the pointer rests
    readoutText();
    const prev = pointers.get(e.pointerId);
    if (!prev) return;
    if (pointers.size === 2) { // [cheesecake] pinch: zoom about the midpoint and pan with it
      const other = [...pointers].find(([id]) => id !== e.pointerId)![1];
      const before = Math.hypot(prev[0] - other[0], prev[1] - other[1]), after = Math.hypot(x - other[0], y - other[1]);
      const mid: [number, number] = [(x + other[0]) / 2, (y + other[1]) / 2];
      pointers.set(e.pointerId, [x, y]);
      // [cheesecake] the same pinch carries on across the globe hand-over
      if (engine.inGeo() || (after < before && core.view.scale <= MIN_SCALE * 1.001)) { if (before > 0) engine.zoomTo(...mid, after / before); return; }
      core.follow.set(null);
      pan((x - prev[0]) / 2, (y - prev[1]) / 2);
      if (before > 0) {
        const [wx, wy] = toWorld(core.view, core.size, ...mid);
        const scale = clampScale(core.view.scale * after / before);
        engine.setView({ x: wx - (mid[0] - (core.size.cx ?? 0)) / scale, y: wy + (mid[1] - (core.size.cy ?? 0)) / scale, scale });
      }
      return;
    }
    pointers.set(e.pointerId, [x, y]);
    if (!drag) return;
    if (drag.kind === 'press') {
      if (Math.hypot(x - drag.x, y - drag.y) < DRAG_PX) return;
      drag.kind = drag.turn ? 'heading' : 'pan';
      if (!drag.turn) core.follow.set(null);
    }
    if (drag.kind === 'pan') {
      pan(x - drag.lx, y - drag.ly);
      trail.push([x, y, e.timeStamp]);
      while (trail.length > 2 && e.timeStamp - trail[0][2] > 80) trail.shift();
    } else if (core.plan && Math.hypot(x - drag.x, y - drag.y) >= DRAG_PX) {
      const plan = core.plan, last = plan.points.length - 1;
      const [px, py] = toScreen(core.view, core.size, plan.points[last].x, plan.points[last].y);
      const yaw = Math.atan2(py - y, x - px);
      const turn = (g: Goal, i: number) => (i === last ? { ...g, yaw } : g);
      setPlan({ ...plan, points: plan.points.map(turn), robots: plan.robots.map((r) => ({ id: r.id, points: r.points.map(turn) })) });
    }
    drag.lx = x; drag.ly = y;
  }

  function pan(dx: number, dy: number) {
    const v = core.view;
    engine.setView({ ...v, x: v.x - dx / v.scale, y: v.y + dy / v.scale });
  }

  function up(e: PointerEvent) {
    if (!pointers.delete(e.pointerId)) return;
    const d = drag;
    drag = null;
    if (!d || e.type === 'pointercancel') return;
    if (d.kind === 'pan') {
      const [x0, y0, t0] = trail[0], [x1, y1, t1] = trail[trail.length - 1];
      const cap = (v: number) => Math.max(-4, Math.min(4, v)); // [cheesecake] px/ms; bunched events must not launch the map
      if (e.timeStamp - t1 < 60 && t1 - t0 >= 8) engine.fling(cap((x1 - x0) / (t1 - t0)), cap((y1 - y0) / (t1 - t0)));
    } else if (d.kind === 'press') click(d.x, d.y, d.shift);
  }

  function click(x: number, y: number, shift: boolean) {
    if (core.goalFor) { // [cheesecake] first click previews, a click on the preview confirms
      if (core.plan && onPreview(x, y)) { if (performance.now() - clickedAt > 350) void commit(); return; }
      clickedAt = performance.now();
      return setPlan(makePlan('goal', [world(x, y)]));
    }
    if (onPreview(x, y)) return;
    const r = hit(x, y);
    if (performance.now() - clickedAt > 500) beforeClick = core.plan; // [cheesecake] state before a double click
    clickedAt = performance.now();
    if (r) {
      const next = new Set(shift ? api.selection.get() : []);
      if (shift && next.has(r.id)) next.delete(r.id); else next.add(r.id);
      api.selection.set(next);
    } else if (targets().length) {
      const before = shift && core.plan?.kind === 'route' ? core.plan.points : shift && core.plan?.kind === 'goal' ? core.plan.points : [];
      setPlan(makePlan(shift ? 'route' : 'goal', [...before, world(x, y)].slice(-100)));
    } else if (api.selection.get().size) api.selection.set(new Set());
  }

  function wheel(e: WheelEvent) {
    e.preventDefault();
    const dy = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? core.size.h : 1);
    engine.zoomTo(...local(e), Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0015)));
  }
  function double(e: MouseEvent) {
    if (core.goalFor) return;
    if (core.plan?.kind !== 'pose') setPlan(beforeClick && beforeClick.kind !== 'pose' ? beforeClick : null); // [cheesecake] a double click only zooms
    engine.zoomTo(...local(e), 2);
  }

  function key(e: KeyboardEvent) {
    if (e.ctrlKey || e.metaKey || e.altKey || !canvas.clientWidth) return;
    const t = e.target as HTMLElement;
    if (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
    const onMap = t === canvas || t === document.body;
    const arrows: Record<string, [number, number]> = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
    if (engine.inGeo()) { // [cheesecake] only view keys on the globe, no goals
      if (arrows[e.key] && onMap) engine.geoPan(-arrows[e.key][0] * 60, -arrows[e.key][1] * 60);
      else return;
      return e.preventDefault();
    }
    if (arrows[e.key] && t === canvas) { engine.stopMotion(); core.follow.set(null); pan(arrows[e.key][0] * 60, arrows[e.key][1] * 60); }
    else if (e.key === 'Escape') {
      engine.stopMotion();
      if (core.goalFor) core.goalFor.end(false);
      else if (core.plan || poseTool) { poseTool = false; setPlan(null); } else if (api.selection.get().size) api.selection.set(new Set()); else return;
    } else if (e.key === 'Enter' && onMap && !e.repeat) {
      if (core.plan) void commit(); else return;
    } else return;
    e.preventDefault();
  }

  const menu = (e: Event) => e.preventDefault();
  canvas.addEventListener('pointerdown', down);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('pointerleave', () => { cursor = null; readoutText(); });
  canvas.addEventListener('wheel', wheel, { passive: false });
  canvas.addEventListener('dblclick', double);
  canvas.addEventListener('contextmenu', menu);
  addEventListener('keydown', key);

  const text = (e: HTMLElement, value: string) => { if (e.textContent !== value) e.textContent = value; };
  const show = (e: HTMLElement, on: boolean) => { if (e.hidden === on) e.hidden = !on; };

  function readoutText() {
    const at = cursor && performance.now() - movedAt < 1500 ? toWorld(core.view, core.size, ...cursor) : null;
    text(readout, at ? `x ${at[0].toFixed(2)}  y ${at[1].toFixed(2)} m` : '');
  }

  // [cheesecake] the status line speaks only when something is wrong
  function tick(now: number) {
    const grid = core.tiles.staged ?? core.tiles.current, source = engine.mapSource();
    let problem = '';
    if (grid && core.tiles.updatedAt !== null) {
      const age = now - core.tiles.updatedAt;
      if (grid.revs.size < grid.total && age > STALE_MS) problem = `map incomplete: ${grid.revs.size}/${grid.total} tiles`;
      else if (!source) problem = `map source offline · ${Math.round(age / 1000)} s old`;
    } else if (core.frame.get()) problem = source ? 'waiting for map' : 'no map source';
    text(status, problem);
    const frames = engine.frames();
    if (frameSelect.options.length !== frames.length || frames.some((f, i) => frameSelect.options[i].value !== f)) {
      frameSelect.replaceChildren(...frames.map((f) => new Option(f, f)));
    }
    show(frameSelect, frames.length > 1);
    if (frameSelect.value !== core.frame.get()) frameSelect.value = core.frame.get() ?? '';
    const t = tabRobot();
    show(poseBtn, !!t?.info?.features.includes('slam'));
    if (poseBtn.hidden) poseTool = false;
    poseBtn.setAttribute('aria-pressed', String(poseTool));
    show(followBtn, api.selection.get().size > 0 || core.follow.get() !== null);
    followBtn.setAttribute('aria-pressed', String(core.follow.get() !== null));
  }

  function frame(now: number) {
    show(confirm, !!core.plan); // [cheesecake] the engine may drop a plan
    tick(now);
    readoutText();
    const metres = niceStep(core.view.scale, 60);
    const width = `${(metres * core.view.scale).toFixed(1)}px`;
    if (scaleBar.style.width !== width) scaleBar.style.width = width;
    text(scaleBar, `${Number(metres.toPrecision(1))} m`);
  }

  layers();
  return {
    frame, tick, layers,
    dispose() {
      removeEventListener('keydown', key);
      clearTimeout(fade);
      if (core.plan) core.plan = null;
    },
  };
}
