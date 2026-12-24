import { useRef, useState } from 'react';
import { Icon, type IconName } from './Icon';

export type MenuItem =
  | { label: string; run(): void; disabled?: string | false; checked?: boolean; danger?: boolean; keepOpen?: boolean }
  | { heading: string };

// [cheesecake] the one "more" menu pattern
export function Menu({ label, icon = 'more', items, className = '', children }: {
  label: string; icon?: IconName; items: () => MenuItem[]; className?: string; children?: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const close = () => { setOpen(false); root.current?.querySelector('button')?.focus(); };
  const move = (step: number) => {
    const all = [...root.current!.querySelectorAll<HTMLElement>('[role^=menuitem]:not(:disabled)')];
    all[(all.indexOf(document.activeElement as HTMLElement) + step + all.length) % all.length]?.focus();
  };
  return (
    <div className={`menu ${className}`} ref={root}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}
      onKeyDown={(e) => {
        if (!open) return;
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
        else if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
      }}>
      <button className="icon-button" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open}
        onClick={(e) => { e.stopPropagation(); setOpen(!open); }}><Icon name={icon} />{children}</button>
      {open && (
        <div role="menu" aria-label={label} className="menu-list">
          {items().map((it, i) => ('heading' in it ? <div key={i} className="menu-heading" role="presentation">{it.heading}</div> : (
            <button key={i} role={it.checked === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={it.checked} autoFocus={i === 0}
              className={it.danger ? 'danger-text' : undefined} disabled={!!it.disabled} title={it.disabled || undefined}
              onClick={(e) => { e.stopPropagation(); it.run(); if (!it.keepOpen) close(); }}>
              <span className="tick">{it.checked && <Icon name="check" />}</span>{it.label}
            </button>
          )))}
        </div>
      )}
    </div>
  );
}
