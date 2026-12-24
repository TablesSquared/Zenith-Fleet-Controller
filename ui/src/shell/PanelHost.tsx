import { useEffect, useRef } from 'react';
import type { Api, Panel } from '../api';

// [cheesecake] a panel that throws only loses its own box
export function PanelHost({ panel, api }: { panel: Panel; api: Api }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = document.createElement('div');
    box.className = 'panel-box';
    ref.current!.append(box);
    let cleanup: (() => void) | undefined;
    try {
      cleanup = panel.mount(box, api);
    } catch (e) {
      console.error(e);
      box.textContent = `${panel.title} failed: ${e instanceof Error ? e.message : String(e)}`;
      box.className = 'panel-box panel-error';
      box.setAttribute('role', 'alert');
    }
    return () => {
      try { cleanup?.(); } catch (e) { console.error(e); }
      box.remove();
    };
  }, [panel, api]);
  return <section className={`panel panel-${panel.id}`} aria-label={panel.title} ref={ref} />;
}
