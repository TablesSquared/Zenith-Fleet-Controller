// [cheesecake] internal hook for later globe modules; type-only import keeps MapLibre out of the main chunk
import type { CustomLayerInterface, Map as GlMap } from 'maplibre-gl';
import type { Colors } from '../core';

// [cheesecake] what an optional globe module (ui/src/world) gets; it exports mount(host)
export interface GlobeModuleHost {
  map: GlMap;
  root: HTMLElement;                        // [cheesecake] the globe overlay
  button: HTMLButtonElement;                // [cheesecake] its toolbar button
  colors(): Colors;
  turnOff?: () => Promise<boolean>;         // [cheesecake] only when the station can stop the service
}
export interface GlobeModule {
  toggle(): void;                           // [cheesecake] the toolbar button
  running(on: boolean): void;               // [cheesecake] false: drop every subscription
  resume(): void;                           // [cheesecake] the service was turned on again
  theme(): void;
  dispose(): void;
}

export interface GlobePoint { x: number; y: number; lng: number; lat: number }
export interface GlobeExtension {
  layer?: CustomLayerInterface;                        // [cheesecake] drawn above coastline and streets
  priority?: number;                                   // [cheesecake] highest is asked first; robot pins always win
  pick?(at: GlobePoint): (() => void) | null;          // [cheesecake] return the click action, or null to pass
}

const list = new Set<GlobeExtension>();
const watchers = new Set<(e: GlobeExtension, added: boolean) => void>();
export const extensions = () => [...list].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));

export function addGlobeExtension(e: GlobeExtension): () => void {
  list.add(e);
  watchers.forEach((fn) => fn(e, true));
  return () => { if (list.delete(e)) watchers.forEach((fn) => fn(e, false)); };
}
// [cheesecake] replays what is already registered
export function watchExtensions(fn: (e: GlobeExtension, added: boolean) => void): () => void {
  watchers.add(fn);
  extensions().reverse().forEach((e) => fn(e, true));
  return () => { watchers.delete(fn); };
}
export function pickAt(at: GlobePoint): boolean {
  for (const e of extensions()) {
    const hit = e.pick?.(at);
    if (hit) { hit(); return true; }
  }
  return false;
}
