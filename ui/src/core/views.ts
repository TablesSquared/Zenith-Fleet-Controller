// [cheesecake] what the centre shows on a robot tab: map, video or both
import type { Feature, Panel } from '../api';

export function viewChoices(panels: readonly Panel[], features: readonly Feature[]) {
  const usable = panels.filter((p) => p.slot === 'center' && p.scope !== 'overview' && (p.requires ?? []).every((f) => features.includes(f)))
    .sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
  return { panels: usable, choices: usable.length > 1 ? [...usable.map((p) => ({ id: p.id, title: p.title })), { id: 'split', title: 'Split' }] : [] };
}

export function currentView(saved: string | undefined, panels: readonly Panel[], features: readonly Feature[]): string {
  if (saved === 'split' || panels.some((p) => p.id === saved)) return saved!;
  const hasMap = features.includes('nav') || features.includes('slam');
  return features.includes('video') ? (hasMap ? 'split' : 'video') : (panels[0]?.id ?? 'split');
}
