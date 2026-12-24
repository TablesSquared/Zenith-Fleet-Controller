import { useEffect, useRef, useState } from 'react';
import type { App } from '../../core/app';
import {
  defaultProfile, effective, exportProfile, importProfile, inputName, problems, refusal,
  type Binding, type Profile, type Switches,
} from '../../core/bindings';
import type { GuideMode } from '../../core/controls';
import { useLive } from '../../core/hooks';
import { currentFamily, layout } from '../../core/names';
import { Modal } from '../../shell/Dialogs';
import { Icon } from '../../shell/Icon';

const SWITCHES: [keyof Switches, string][] = [['stick', 'On-screen stick'], ['keys', 'Keyboard driving'], ['pad', 'Gamepad']];

function Editor({ app }: { app: App }) {
  const { controls, input, api } = app;
  const state = useLive(() => controls.controls.get(), [controls.controls]);
  const sw = useLive(() => controls.switches.get(), [controls.switches]);
  const mode = useLive(() => controls.guide.get(), [controls.guide]);
  const [draft, setDraft] = useState<Profile>(() => controls.profile());
  const [waiting, setWaiting] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const name = useLive(() => api.operator.name.get(), [api.operator.name]);
  useEffect(() => () => input.cancelCapture(), [input]);

  const actions = controls.actions();
  const set = effective(draft, actions);
  const bad = problems(set, actions);
  const dirty = JSON.stringify(draft) !== JSON.stringify(state.profiles[state.active]);
  const family = currentFamily();
  const names = (b: Binding) => inputName(b, layout.get(), family);

  const bind = (id: string, list: Binding[]) => setDraft((d) => ({ ...d, bindings: { ...d.bindings, [id]: list } }));
  function change(id: string) {
    setWaiting(id);
    setNote('');
    input.capture((b) => {
      setWaiting(null);
      if (!b) return;
      const why = refusal(b, id.startsWith('wheel:'));
      if (why) return setNote(`${names(b)} refused: ${why}.`);
      // [cheesecake] a key replaces the keys, a pad input replaces the pad inputs
      setDraft((d) => {
        const old = effective(d, actions)[id] ?? [];
        return { ...d, bindings: { ...d.bindings, [id]: [...old.filter((x) => (x.type === 'key') !== (b.type === 'key')), b] } };
      });
    });
  }

  const save = (profiles: Profile[], active: number) => {
    controls.controls.set({ active, profiles });
    setDraft(profiles[active]);
    setNote('');
  };
  const apply = () => save(state.profiles.map((p, i) => (i === state.active ? { ...draft, name: draft.name.trim() || p.name } : p)), state.active);
  const add = (p: Profile) => {
    if (state.profiles.length >= 20) return setNote('At most 20 profiles.');
    let name = p.name;
    for (let n = 2; state.profiles.some((x) => x.name === name); n++) name = `${p.name.slice(0, 36)} ${n}`;
    save([...state.profiles, { ...p, name }], state.profiles.length);
  };

  function download() {
    const url = URL.createObjectURL(new Blob([exportProfile(draft, actions)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `zenith-controls-${draft.name.replace(/[^a-z0-9_-]+/gi, '-')}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function upload(f: File | undefined) {
    if (!f) return;
    const result = f.size > 32_000 ? 'file is too large' : importProfile(await f.text(), actions);
    if (typeof result === 'string') setNote(`Import refused, nothing changed: ${result.replace(/\.$/, '')}.`);
    else { add(result); api.toast('info', `Imported controls "${result.name}"`); }
    file.current!.value = '';
  }

  return (
    <div className="dialog-body controls">
      <h2>Controls</h2>
      <label>Your name <input type="text" maxLength={40} value={name} onChange={(e) => api.operator.name.set(e.target.value)} /></label>
      <div className="row" role="group" aria-label="Manual driving">
        {SWITCHES.map(([k, label]) => (
          <button key={k} aria-pressed={sw[k]} onClick={() => { const now = controls.switches.get(); controls.switches.set({ ...now, [k]: !now[k] }); }}>{label}: {sw[k] ? 'on' : 'off'}</button>
        ))}
        <label>Guide
          <select value={mode} onChange={(e) => controls.guide.set(e.target.value as GuideMode)}>
            <option value="collapsed">Closed</option><option value="open">Open</option><option value="hidden">Hidden</option>
          </select>
        </label>
      </div>

      <h3>Profile</h3>
      <div className="row">
        <select aria-label="Profile" value={state.active} disabled={!!waiting} onChange={(e) => save(state.profiles, Number(e.target.value))}>
          {state.profiles.map((p, i) => <option key={p.name} value={i}>{p.name}</option>)}
        </select>
        <label>Name <input type="text" maxLength={40} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></label>
        <button onClick={() => add({ ...draft })}>Copy</button>
        <button disabled={state.profiles.length < 2} onClick={() => save(state.profiles.filter((_, i) => i !== state.active), 0)}>Delete</button>
        <button onClick={() => setDraft(defaultProfile(draft.name))}>Reset to defaults</button>
        <button onClick={download}>Export</button>
        <button onClick={() => file.current!.click()}>Import</button>
        <input ref={file} type="file" accept="application/json,.json" hidden onChange={(e) => upload(e.target.files?.[0])} />
      </div>
      <div className="row">
        <label>Stick dead zone <input type="range" min="0" max="0.5" step="0.01" value={draft.dead} onChange={(e) => setDraft({ ...draft, dead: Number(e.target.value) })} /><output>{Math.round(draft.dead * 100)}%</output></label>
        <label>Response curve <input type="range" min="1" max="3" step="0.1" value={draft.curve} onChange={(e) => setDraft({ ...draft, curve: Number(e.target.value) })} /><output>{draft.curve === 1 ? 'linear' : draft.curve.toFixed(1)}</output></label>
      </div>

      <table className="bindings">
        <thead><tr><th>Action</th><th>Inputs</th><th><span className="sr-only">Change</span></th></tr></thead>
        <tbody>{actions.map((a) => (
          <tr key={a.id}>
            <th scope="row">{a.title}</th>
            <td>{(set[a.id] ?? []).map((b, i) => (
              <span className="chip" key={i}>
                <kbd>{names(b)}</kbd>
                {b.type === 'axis' && <button aria-label={`Invert ${names(b)} for ${a.title}`} title="Invert" className="icon-button" onClick={() => bind(a.id, set[a.id].map((x, j) => (j === i ? { ...b, dir: b.dir === 1 ? -1 : 1 } : x)))}><Icon name="invert" /></button>}
                <button aria-label={`Remove ${names(b)} from ${a.title}`} title="Remove" className="icon-button" onClick={() => bind(a.id, set[a.id].filter((_, j) => j !== i))}><Icon name="close" /></button>
              </span>
            ))}{!set[a.id]?.length && <span className="muted">none</span>}</td>
            <td>{waiting === a.id
              ? <button aria-pressed="true" onClick={() => input.cancelCapture()}>Press an input, Esc cancels</button>
              : <button aria-label={`Change ${a.title}`} onClick={() => change(a.id)}>Change</button>}</td>
          </tr>
        ))}</tbody>
      </table>

      <div className="savebar">
        <div role="alert">
          {note && <p className="warn">{note}</p>}
          {bad.map((b) => <p className="warn" key={b}>{b}</p>)}
        </div>
        <div className="row">
          <button onClick={() => app.editing.set(false)}>{dirty ? 'Discard and close' : 'Close'}</button>
          <button className="primary" disabled={!dirty || bad.length > 0} onClick={apply}>Save</button>
        </div>
      </div>
    </div>
  );
}

export function ControlsDialog({ app }: { app: App }) {
  const open = useLive(() => app.editing.get(), [app.editing]);
  if (!open) return null;
  return <Modal app={app} label="Controls settings" wide onClose={() => app.editing.set(false)}><Editor app={app} /></Modal>;
}
