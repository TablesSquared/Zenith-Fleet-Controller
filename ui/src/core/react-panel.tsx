import { Component, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { Panel } from '../api';

class Boundary extends Component<{ title: string; children: ReactNode }, { error: string | null }> {
  state = { error: null as string | null };
  static getDerivedStateFromError(e: unknown) { return { error: e instanceof Error ? e.message : String(e) }; }
  render() {
    return this.state.error ? <div className="panel-error" role="alert">{this.props.title} failed: {this.state.error}</div> : this.props.children;
  }
}

export const reactPanel = (p: Omit<Panel, 'mount'>, view: () => ReactNode): Panel => ({
  ...p,
  mount(el) {
    const root = createRoot(el);
    root.render(<Boundary title={p.title}>{view()}</Boundary>);
    return () => queueMicrotask(() => root.unmount());
  },
});
