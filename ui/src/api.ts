// [cheesecake] public UI plugin API; built-in panels use exactly this
export type Feature = 'drive' | 'nav' | 'slam' | 'video';
export interface Pose { x: number; y: number; yaw: number }
export interface CameraInfo { id: string; name: string; codec: 'jpeg' | 'h264'; width: number; height: number; fps: number }
// [cheesecake] where the map frame origin sits on Earth; heading = compass degrees of map +x
export interface Geo { lat: number; lng: number; heading: number }
export interface Info {
  v: 1; id: string; name: string; kind: string; features: Feature[];
  limits: { vx: number; vy: number; wz: number }; modes: string[];
  map_frame: string | null; footprint_radius: number; cameras: CameraInfo[]; rpcs: string[]; color: string | null; geo: Geo | null;
  images: { side: string | null; top: string | null };   // [cheesecake] content hash, bytes from query `image/side|top`
}
export interface RobotState {
  t: number; pose: Pose | null; vel: { vx: number; vy: number; wz: number };
  battery: number | null; mode: string | null; estop: boolean;
  nav: 'idle' | 'active' | 'succeeded' | 'failed' | 'canceled';
  operator: string | null; operator_name: string | null;
  stop_reason: 'estop' | 'deadman' | 'lease' | 'link' | null; cmd_age: number | null; extra: Record<string, unknown>;
}
export interface Robot {
  id: string; online: boolean; info: Info | null; state: RobotState | null;
  receivedAt: number;          // [cheesecake] performance.now() of last state
  lastSeen: number | null;     // [cheesecake] Date.now()
  rtt: number | null; clockOffset: number | null; path: [number, number][];
}
export type RpcResult<T = unknown> = { ok: true; error: null; data: T } | { ok: false; error: string; data: null };
export interface Readable<T> { get(): T; subscribe(fn: (value: T) => void): () => void }
export interface Writable<T> extends Readable<T> { set(value: T): void }

export interface MapView { x: number; y: number; scale: number }   // [cheesecake] centre in metres, px per metre
export interface MapDraw {
  ctx: CanvasRenderingContext2D; view: MapView; width: number; height: number; now: number;
  toScreen(x: number, y: number): [number, number]; frame: string;
}
export interface MapLayer { id: string; order: number; draw(d: MapDraw, api: Api): boolean | void }  // [cheesecake] true = keep animating
export interface MapApi {
  frame: Writable<string | null>;
  view: Readable<MapView>;
  follow: Writable<string | null>;
  addLayer(layer: MapLayer): () => void;
  invalidate(): void;
  toWorld(sx: number, sy: number): [number, number];
  toScreen(x: number, y: number): [number, number];
  flyTo(x: number, y: number, scale?: number): void;
  flyToRobot(id: string): boolean;   // [cheesecake] false = no pose
  fit(): void;
}

export type StatusLevel = 'idle' | 'moving' | 'navigating' | 'piloting' | 'other' | 'warning' | 'estop' | 'offline';
export interface Status { level: StatusLevel; text: string }
export interface Command { id: string; title: string; keys?: string; run(api: Api): void }
export interface Column { id: string; title: string; order: number; text(r: Robot, api: Api): string; sort?(r: Robot): number | string }
export interface StatusRule { id: string; order: number; test(r: Robot, api: Api): Status | null }   // [cheesecake] lowest order wins
// [cheesecake] one choice in the command wheel; plugins add their own
export interface Action {
  id: string; title: string; icon: string; order: number; danger?: boolean;   // [cheesecake] icon = name from the icon set, or an SVG path string
  when?(r: Robot, api: Api): true | false | string;   // [cheesecake] false = hidden, string = shown disabled with this reason
  run(r: Robot, api: Api): void;
}
export type Slot = 'center' | 'right' | 'bottom' | 'overlay';
export interface Panel {
  id: string; title: string; slot: Slot; scope: 'overview' | 'robot' | 'both'; order?: number; requires?: Feature[];
  mount(el: HTMLElement, api: Api): () => void;
}

export interface Api {
  operator: { id: string; name: Writable<string> };
  link: Readable<'connecting' | 'open' | 'closed'>;
  robots: Readable<ReadonlyMap<string, Robot>>;
  selection: Writable<ReadonlySet<string>>;
  piloted: Readable<ReadonlySet<string>>;
  tabs: { active: Readable<string>; open(id: string): void; close(id: string): void };   // [cheesecake] 'overview' or robot id
  status(robot: Robot): Status;
  call<T = unknown>(robot: string, rpc: string, params?: Record<string, unknown>): Promise<RpcResult<T>>;  // [cheesecake] adds op itself, never rejects
  pilot(robot: string, force?: boolean): Promise<RpcResult>;
  release(robot: string): Promise<RpcResult>;
  stopAll(): Promise<void>;
  subscribe(suffix: string, robot: string, fn: (data: Uint8Array, key: string) => void): () => void;
  query(suffix: string, robot: string): Promise<{ key: string; data: Uint8Array }[]>;
  map: MapApi;
  settings: { get<T>(key: string, fallback: T): T; set(key: string, value: unknown): void };
  toast(level: 'info' | 'warn' | 'error', text: string): void;
  definePanel(p: Panel): void; defineMapLayer(l: MapLayer): void; defineCommand(c: Command): void;
  defineAction(a: Action): void; defineColumn(c: Column): void; defineStatus(r: StatusRule): void;
}
// [cheesecake] drop-in file: export default (api: Api) => void
export type Plugin = (api: Api) => void;
