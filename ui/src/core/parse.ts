// [cheesecake] everything from the network is untrusted: return null on any bad shape
import type { CameraInfo, Feature, Geo, Info, RobotState, RpcResult } from '../api';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const str = (v: unknown, max = 200): v is string => typeof v === 'string' && v.length <= max;
const orNull = <T>(v: unknown, ok: (x: unknown) => x is T): T | null => (ok(v) ? v : null);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => str(x, 64)).slice(0, 64) : []);
const FEATURES: Feature[] = ['drive', 'nav', 'slam', 'video'];
const NAV = ['idle', 'active', 'succeeded', 'failed', 'canceled'] as const;
const REASONS = ['estop', 'deadman', 'lease', 'link'] as const;

export const ROBOT_ID = /^[a-z0-9_-]{1,32}$/;

export function keyRobot(key: string): string | null {
  const [root, id] = key.split('/');
  return root === 'zf' && id && ROBOT_ID.test(id) ? id : null;
}

export function json(data: Uint8Array): unknown {
  if (data.length > 1_000_000) return null;
  try { return JSON.parse(new TextDecoder().decode(data)); } catch { return null; }
}

function velocity(v: unknown): { vx: number; vy: number; wz: number } | null {
  return isObj(v) && num(v.vx) && num(v.vy) && num(v.wz) ? { vx: v.vx, vy: v.vy, wz: v.wz } : null;
}

function parseGeo(v: unknown): Geo | null {
  return isObj(v) && num(v.lat) && Math.abs(v.lat) <= 90 && num(v.lng) && Math.abs(v.lng) <= 180 && num(v.heading)
    ? { lat: v.lat, lng: v.lng, heading: v.heading } : null;
}

const hash = (v: unknown, k: string): string | null => {
  const h = isObj(v) ? v[k] : null;
  return str(h, 128) && h ? h : null;
};

export function parseInfo(v: unknown, id: string): Info | null {
  if (!isObj(v) || v.v !== 1 || v.id !== id || !str(v.name) || !str(v.kind)) return null;
  const limits = velocity(v.limits);
  if (!limits) return null;
  const cameras = (Array.isArray(v.cameras) ? v.cameras : []).slice(0, 16).filter(
    (c): c is CameraInfo => isObj(c) && str(c.id, 64) && str(c.name) && (c.codec === 'jpeg' || c.codec === 'h264') && num(c.width) && num(c.height) && num(c.fps),
  );
  return {
    v: 1, id, name: v.name || id, kind: v.kind,
    features: FEATURES.filter((f) => Array.isArray(v.features) && v.features.includes(f)),
    limits: { vx: Math.abs(limits.vx), vy: Math.abs(limits.vy), wz: Math.abs(limits.wz) },
    modes: strings(v.modes), map_frame: orNull(v.map_frame, str),
    footprint_radius: num(v.footprint_radius) && v.footprint_radius > 0 ? v.footprint_radius : 0.2,
    cameras, rpcs: strings(v.rpcs), color: orNull(v.color, str), geo: parseGeo(v.geo),
    images: { side: hash(v.images, 'side'), top: hash(v.images, 'top') },
  };
}

export function parseState(v: unknown): RobotState | null {
  if (!isObj(v) || !num(v.t) || typeof v.estop !== 'boolean') return null;
  const vel = velocity(v.vel);
  if (!vel) return null;
  const p = v.pose;
  return {
    t: v.t, vel, estop: v.estop,
    pose: isObj(p) && num(p.x) && num(p.y) && num(p.yaw) ? { x: p.x, y: p.y, yaw: p.yaw } : null,
    battery: num(v.battery) ? Math.min(1, Math.max(0, v.battery)) : null,
    mode: orNull(v.mode, str),
    nav: NAV.find((n) => n === v.nav) ?? 'idle',
    operator: orNull(v.operator, str), operator_name: orNull(v.operator_name, str),
    stop_reason: REASONS.find((r) => r === v.stop_reason) ?? null,
    cmd_age: num(v.cmd_age) ? v.cmd_age : null,
    extra: isObj(v.extra) ? v.extra : {},
  };
}

export function parsePath(v: unknown): [number, number][] | null {
  if (!isObj(v) || !Array.isArray(v.points)) return null;
  return v.points.slice(0, 5000).filter((p): p is [number, number] => Array.isArray(p) && p.length === 2 && num(p[0]) && num(p[1]));
}

export function parseReply(v: unknown): RpcResult {
  if (isObj(v) && v.ok === true) return { ok: true, error: null, data: v.data };
  if (isObj(v) && v.ok === false) return { ok: false, error: str(v.error, 500) ? v.error : 'refused', data: null };
  return { ok: false, error: 'bad reply', data: null };
}
