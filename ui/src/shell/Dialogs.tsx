import { useEffect, useRef, useState } from 'react';
import type { App } from '../core/app';
import { inputName } from '../core/bindings';
import { useLive } from '../core/hooks';
import { layout } from '../core/names';

export function Modal({ app, label, onClose, children, wide }: { app: App; label: string; onClose(): void; children: React.ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    if (d.open) return;
    d.showModal();
    // [cheesecake] showModal would focus STOP ALL, so Enter would stop the fleet
    (d.querySelector<HTMLElement>('[data-autofocus]') ?? d.querySelector<HTMLElement>('button:not(.modal-stop), input, select'))?.focus();
  }, []);
  return (
    <dialog ref={ref} className={wide ? 'wide' : undefined} aria-label={label} onCancel={(e) => { e.preventDefault(); onClose(); }} onClick={(e) => e.target === ref.current && onClose()}>
      {/* [cheesecake] the header button is inert behind a modal, so STOP ALL comes with it */}
      <button className="stop modal-stop" onClick={() => app.api.stopAll()}>STOP ALL</button>
      {children}
    </dialog>
  );
}

export function ConfirmDialog({ app }: { app: App }) {
  const text = useLive(() => app.confirm.get()?.text ?? null, [app.confirm]);
  const c = app.confirm.get();
  if (!text || !c) return null;
  return (
    <Modal app={app} label="Confirm" onClose={() => c.resolve(false)}>
      <div className="dialog-body">
        <p>{c.text}</p>
        <div className="row">
          <button data-autofocus onClick={() => c.resolve(false)}>Cancel</button>
          <button className="primary" onClick={() => c.resolve(true)}>{c.action}</button>
        </div>
      </div>
    </Modal>
  );
}

export function NameDialog({ app }: { app: App }) {
  const open = useLive(() => !!app.namePrompt.get(), [app.namePrompt]);
  const [value, setValue] = useState(() => app.api.operator.name.get());
  const done = app.namePrompt.get();
  if (!open || !done) return null;
  return (
    <Modal app={app} label="Your name" onClose={() => done(null)}>
      <form className="dialog-body" onSubmit={(e) => { e.preventDefault(); done(value); }}>
        <label className="stack">Your name, shown to other operators
          <input type="text" data-autofocus maxLength={40} value={value} onFocus={(e) => e.target.select()} onChange={(e) => setValue(e.target.value)} />
        </label>
        <div className="row">
          <button type="button" onClick={() => done(null)}>Skip</button>
          <button type="submit" className="primary">Save and pilot</button>
        </div>
      </form>
    </Modal>
  );
}

export function Palette({ app }: { app: App }) {
  const { api, registry } = app;
  const open = useLive(() => app.palette.get(), [app.palette]);
  const set = useLive(() => app.controls.bindings.get(), [app.controls.bindings]);
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  useEffect(() => { setQ(''); setAt(0); }, [open]);
  if (!open) return null;
  const close = () => app.palette.set(false);
  const keys = (action: string) => (set[action] ?? []).filter((b) => b.type === 'key').map((b) => inputName(b, layout.get()))[0];

  const robots = [...api.robots.get().values()];
  const all = [
    ...registry.commands.get().map((c) => ({ ...c, keys: keys(`cmd:${c.id}`) })),
    { id: 'controls', title: 'Controls settings', run: () => app.editing.set(true) },
    { id: 'go-overview', title: 'Go to Overview', run: () => api.tabs.open('overview') },
    { id: 'fleet', title: 'Robot list', run: () => { api.tabs.open('overview'); app.fleet.set(!app.fleetOpen()); } },
    ...robots.flatMap((r) => {
      const n = r.info?.name ?? r.id;
      return [
        { id: `go-${r.id}`, title: `Go to ${n}`, run: () => api.tabs.open(r.id) },
        { id: `wheel-${r.id}`, title: `Commands for ${n}`, run: () => { app.wheel.show(r.id); } },
        { id: `details-${r.id}`, title: `Details of ${n}`, run: () => app.details.set(r.id) },
        { id: `pilot-${r.id}`, title: `Pilot ${n}`, run: () => { app.confirmPilot(r.id); } },
        ...(api.piloted.get().has(r.id) ? [{ id: `rel-${r.id}`, title: `Release ${n}`, run: () => { api.release(r.id); } }] : []),
      ];
    }),
  ] as { id: string; title: string; keys?: string; run(a: typeof api): void }[];
  const found = all.filter((c) => c.title.toLowerCase().includes(q.toLowerCase()));
  const run = (i: number) => {
    const c = found[i];
    if (!c) return;
    close();
    try { c.run(api); } catch (e) { api.toast('error', `${c.title}: ${e instanceof Error ? e.message : e}`); }
  };

  return (
    <Modal app={app} label="Command palette" onClose={close}>
      <input data-autofocus value={q} placeholder="Type a command" aria-label="Command" role="combobox" aria-expanded="true" aria-controls="commands"
        aria-activedescendant={found[at] ? `cmd-${found[at].id}` : undefined}
        onChange={(e) => { setQ(e.target.value); setAt(0); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setAt(Math.min(at + 1, found.length - 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setAt(Math.max(at - 1, 0)); }
          else if (e.key === 'Enter') { e.preventDefault(); run(at); }
        }} />
      <ul id="commands" role="listbox">
        {found.map((c, i) => (
          <li key={c.id} id={`cmd-${c.id}`} role="option" aria-selected={i === at} onClick={() => run(i)}
            ref={i === at ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}>
            {c.title}{c.keys && <kbd>{c.keys}</kbd>}
          </li>
        ))}
        {!found.length && <li className="muted">No match</li>}
      </ul>
    </Modal>
  );
}
