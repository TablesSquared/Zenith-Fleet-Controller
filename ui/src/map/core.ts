// [cheesecake] state shared by the map engine, layers and controls
import type { Api, MapView, Pose, Readable, Robot, Writable } from '../api';
import type { PoseTrack } from './interp';
import type { Size } from './view';
import type { TileStore } from './store';

export type BaseApi = Omit<Api, 'map'>;
export const STALE_MS = 1000;

export interface Colors {
  bg: string; surface: string; line: string; raised: string; text: string; muted: string; accent: string; warn: string; danger: string;
  'map-free': string; 'map-wall': string; 'map-unknown': string;
}
export interface Goal { x: number; y: number; yaw: number | null }
export interface Plan {
  kind: 'goal' | 'route' | 'pose';
  points: Goal[];                                        // [cheesecake] as clicked
  robots: { id: string; points: Goal[] }[];              // [cheesecake] after spreading
  error: string;
}
export interface Core {
  api: BaseApi;
  view: MapView;
  size: Size;
  colors: Colors;
  tiles: TileStore;
  frame: Writable<string | null>;
  follow: Writable<string | null>;
  tracks: Map<string, PoseTrack>;
  trails: Map<string, [number, number][]>;
  scans: Map<string, { points: Float32Array; at: number }>;
  sent: Map<string, { points: Goal[]; at: number }>;
  plan: Plan | null;
  unlabelled?: string | null; // [cheesecake] its name is hidden under a menu
  goalFor: { id: string; end(sent: boolean): void } | null; // [cheesecake] wheel "Go to"
  hidden: Set<string>;
  invalidate(): void;
  robotsInFrame(): Robot[];
  pose(id: string, now: number): Pose | null;
}

export function writable<T>(value: T): Writable<T> & Readable<T> {
  const subs = new Set<(v: T) => void>();
  return {
    get: () => value,
    set(next) { if (next === value) return; value = next; subs.forEach((fn) => fn(value)); },
    subscribe(fn) { subs.add(fn); return () => { subs.delete(fn); }; },
  };
}
