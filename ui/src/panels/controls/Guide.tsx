import { useEffect, useRef } from 'react';
import type { Panel } from '../../api';
import type { App } from '../../core/app';
import { DRIVE_ACTIONS, FIXED, inputName, keyName, physicalId, STOP, type Binding } from '../../core/bindings';
import { useLive } from '../../core/hooks';
import { currentFamily, layout } from '../../core/names';
import { reactPanel } from '../../core/react-panel';
import { Icon } from '../../shell/Icon';

type Item = { id: string; b: Binding; title: string };

// [cheesecake] only inputs that do something right now
function entries(app: App): Item[] {
  const titles = new Map(app.controls.actions().map((a) => [a.id, a.title]));
  const drive = DRIVE_ACTIONS as string[];
  const sw = app.controls.switches.get();
  return Object.entries(app.controls.bindings.get()).flatMap(([id, list]) => list
    .filter((b) => (b.type === 'key' ? sw.keys || !drive.includes(id) : sw.pad || id === STOP || id === 'estop'))
    .map((b) => ({ id, b, title: titles.get(id) ?? id })));
}

interface Cap { id: string; text: string }
interface Line { title: string; caps: Cap[]; fixed?: boolean }

function groups(app: App, items: Item[]): { name: string; lines: Line[] }[] {
  const cap = (b: Binding, text = inputName(b, layout.get())): Cap => ({ id: physicalId(b), text });
  const keys = items.filter((e) => e.b.type === 'key');
  const line = (id: string): Line[] => {
    const mine = keys.filter((e) => e.id === id);
    return mine.length ? [{ title: mine[0].title, caps: mine.map((e) => cap(e.b)) }] : [];
  };
  const lines = (...ids: string[]) => ids.flatMap(line);
  // [cheesecake] tab keys differ only in the digit, so they share one line
  const tabs = keys.filter((e) => e.id === 'tab1').map((e) => cap(e.b, `${inputName(e.b, layout.get())} to 9`));
  const known = new Set<string>([...DRIVE_ACTIONS, STOP, 'estop', 'speedUp', 'speedDown', 'nextRobot', 'prevRobot', 'fit', 'follow', 'palette', 'guide', 'strip', 'fleet']);
  const commands = [...new Set(keys.map((e) => e.id).filter((id) => id.startsWith('cmd:') && !known.has(id)))];
  const fixed = FIXED.filter((f) => f.codes[0] !== 'Tab').map((f) => ({
    title: f.title, fixed: true,
    caps: f.codes.filter((c) => !c.startsWith('Numpad')).map((c) => ({ id: `key:${c}`, text: keyName(c, layout.get()) })),
  }));
  return [
    { name: 'Drive', lines: lines(...DRIVE_ACTIONS, 'speedUp', 'speedDown') },
    { name: 'Stop', lines: lines(STOP, 'estop') },
    { name: 'Robots', lines: [...lines('nextRobot', 'prevRobot'), ...(tabs.length ? [{ title: 'Go to tab', caps: tabs }] : []), ...lines(...commands)] },
    { name: 'View', lines: [...lines('palette', 'guide', 'fit', 'follow', 'strip', 'fleet'), ...fixed] },
  ];
}

// [cheesecake] where each standard-mapping control sits on the drawing
const BUTTONS: [number, number][] = [[272, 92], [286, 78], [258, 78], [272, 64], [192, 36], [268, 36], [192, 20], [268, 20], [216, 66], [244, 66], [194, 76], [256, 116], [208, 106], [208, 130], [196, 118], [220, 118], [230, 50]];
const anchor = (b: Binding): [number, number] => {
  if (b.type === 'button') return BUTTONS[b.index] ?? [230, 140];
  if (b.type !== 'axis' || b.index > 3) return [230, 140];
  const [x, y] = BUTTONS[b.index < 2 ? 10 : 11];
  return b.index % 2 ? [x, y + b.dir * 10] : [x + b.dir * 10, y];
};
const ROW = 18;

function Pad({ items }: { items: Item[] }) {
  const family = currentFamily();
  const marks = items.filter((e) => e.b.type !== 'key').map((e) => ({ ...e, at: anchor(e.b) }));
  const side = (left: boolean) => marks.filter((m) => (m.at[0] < 230) === left).sort((a, b) => a.at[1] - b.at[1] || a.at[0] - b.at[0]);
  const height = Math.max(170, Math.max(side(true).length, side(false).length) * ROW + 12);
  return (
    <svg className="pad-svg" viewBox={`0 0 460 ${height}`} width="460" height={height} aria-hidden="true">
      <path className="shell-line" d="M188 30 H272 C300 30 310 50 316 84 L326 138 C330 164 306 172 292 154 L276 134 H184 L168 154 C154 172 130 164 134 138 L144 84 C150 50 160 30 188 30 Z" />
      <path className="shell-line" d="M180 30 V16 H204 V30 M256 30 V16 H280 V30" />
      {[10, 11].map((i) => <circle key={i} className="shell-line" cx={BUTTONS[i][0]} cy={BUTTONS[i][1]} r="13" />)}
      <path className="shell-line" d="M204 102 h8 v12 h12 v8 h-12 v12 h-8 v-12 h-12 v-8 h12 z" />
      {[0, 1, 2, 3].map((i) => <circle key={i} className="shell-line" cx={BUTTONS[i][0]} cy={BUTTONS[i][1]} r="6" />)}
      {[true, false].map((left) => {
        const list = side(left);
        const top = (height - list.length * ROW) / 2 + ROW / 2;
        return list.map((m, i) => {
          const y = top + i * ROW, x = left ? 146 : 314;
          return (
            <g key={`${m.id}:${physicalId(m.b)}`} data-in={physicalId(m.b)} className="mark">
              <polyline points={`${x},${y} ${x + (left ? 10 : -10)},${y} ${m.at[0]},${m.at[1]}`} />
              <circle cx={m.at[0]} cy={m.at[1]} r="2.5" />
              <text x={left ? x - 4 : x + 4} y={y + 4} textAnchor={left ? 'end' : 'start'}>
                {inputName(m.b, null, family).replace(/^(Left|Right) stick /, (_, s: string) => `${s[0]} stick `)} · {m.title.replace(/^Drive /, '').replace(/ robot$/, '')}
              </text>
            </g>
          );
        });
      })}
    </svg>
  );
}

function Guide({ app }: { app: App }) {
  const open = useLive(() => app.controls.guide.get() === 'open', [app.controls.guide]);
  useLive(() => [app.controls.bindings.get(), app.controls.switches.get(), !!layout.get(), currentFamily()], [app.controls.bindings, app.controls.switches, layout], 1000);
  const ref = useRef<HTMLDivElement>(null);
  // [cheesecake] highlight straight on the DOM, no React render per press
  useEffect(() => {
    const paint = () => {
      const on = app.input.pressed.get();
      ref.current?.querySelectorAll<Element>('[data-in]').forEach((el) => el.classList.toggle('on', on.has(el.getAttribute('data-in')!)));
    };
    paint();
    return app.input.pressed.subscribe(paint);
  });
  if (!open) return null;
  const items = entries(app);
  const family = currentFamily();
  return (
    <div className="guide" role="region" aria-label="Controls guide" ref={ref}>
      <div className="row">
        <b>Controls</b>
        <span className="muted">dashed keys belong to the map</span>
        <span className="spacer" />
        <button className="icon-button" aria-label="Controls settings" title="Controls settings" onClick={() => app.editing.set(true)}><Icon name="settings" /></button>
        <button className="icon-button" aria-label="Close guide" title="Close guide" onClick={() => app.controls.guide.set('collapsed')}><Icon name="close" /></button>
      </div>
      <div className="guide-body">
        <div className="groups">
          {[['Drive'], ['Stop', 'Robots'], ['View']].map((column) => (
            <div key={column[0]}>
              {groups(app, items).filter((g) => column.includes(g.name) && g.lines.length).map((g) => (
                <section key={g.name}>
                  <h3>{g.name}</h3>
                  <ul>{g.lines.map((l) => (
                    <li key={l.title}>
                      <span className={l.title === 'Go to tab' ? 'caps col' : 'caps'}>{l.caps.map((c, i) => <kbd key={i} data-in={c.id} className={l.fixed ? 'fixed' : undefined}>{c.text}</kbd>)}</span>
                      <span>{l.title}</span>
                    </li>
                  ))}</ul>
                </section>
              ))}
            </div>
          ))}
        </div>
        <Pad items={items} />
      </div>
      <ul className="sr-only" aria-label="Gamepad">
        {items.filter((e) => e.b.type !== 'key').map((e) => <li key={`${e.id}:${physicalId(e.b)}`}>{inputName(e.b, null, family)}: {e.title}</li>)}
      </ul>
    </div>
  );
}

export const guidePanel = (app: App): Panel =>
  reactPanel({ id: 'guide', title: 'Controls guide', slot: 'overlay', scope: 'both', order: 20 }, () => <Guide app={app} />);
