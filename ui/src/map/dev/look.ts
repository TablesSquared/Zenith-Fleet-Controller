// [cheesecake] resting look: piloted, selected and idle robots, one with a top image
import '../../theme.css';
import type { Api, Robot } from '../../api';
import { createMap, goTo, robotScreen, setInsets } from '..';
import { writable } from '../core';

const W = 240, RES = 0.05;
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect x="18" y="10" width="64" height="80" rx="18" fill="#6d7375"/><rect x="8" y="22" width="12" height="22" rx="4" fill="#3a3e40"/><rect x="80" y="22" width="12" height="22" rx="4" fill="#3a3e40"/><rect x="8" y="58" width="12" height="22" rx="4" fill="#3a3e40"/><rect x="80" y="58" width="12" height="22" rx="4" fill="#3a3e40"/><path d="M50 16 L66 40 L34 40 Z" fill="#cfd4d4"/><circle cx="50" cy="62" r="7" fill="#3fae9b"/></svg>';

async function tiles() {
  const all = [];
  for (let ty = 0; ty * 64 < W; ty++) for (let tx = 0; tx * 64 < W; tx++) {
    const w = Math.min(64, W - tx * 64), h = Math.min(64, W - ty * 64), raw = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const gx = tx * 64 + x, gy = ty * 64 + y;
      raw[y * w + x] = gx < 20 || gy < 20 || gx > 220 || gy > 220 ? 255 : gx < 23 || gy < 23 || gx > 217 || gy > 217 || (gy > 138 && gy < 142 && gx < 150) ? 100 : 0;
    }
    const body = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
    const b = new Uint8Array(12 + body.length), d = new DataView(b.buffer);
    d.setUint32(0, 1, true); d.setUint32(4, 1, true); d.setUint16(8, w, true); d.setUint16(10, h, true);
    b.set(body, 12);
    all.push({ key: `zf/a/map/tile/${tx}/${ty}`, data: b });
  }
  return all;
}

const robot = (id: string, x: number, y: number, yaw: number, top: string | null, nav: 'idle' | 'active'): [string, Robot] => [id, {
  id, online: true, receivedAt: performance.now(), lastSeen: Date.now(), rtt: 5, clockOffset: 0, path: nav === 'active' ? [[x, y], [x + 2, y + 1.5], [x + 3, y + 1.5]] : [],
  info: { v: 1, id, name: id, kind: 'sim', features: id === 'a' ? ['drive', 'nav', 'slam'] : ['drive', 'nav'], limits: { vx: 1, vy: 0, wz: 1 }, modes: [], map_frame: 'lab', footprint_radius: 0.35, cameras: [], rpcs: [], color: null, geo: null, images: { side: null, top } },
  state: { t: 0, pose: { x, y, yaw }, vel: { vx: 0, vy: 0, wz: 0 }, battery: 1, mode: null, estop: false, nav, operator: null, operator_name: null, stop_reason: null, cmd_age: null, extra: {} },
}];
const snapshot = () => new Map([robot('a', 3, 3, 0.4, 'h1', 'idle'), robot('b', 6, 4, 2.2, 'h1', 'active'), robot('c', 8, 8.5, -1, null, 'idle')]);
const robots = writable<ReadonlyMap<string, Robot>>(snapshot());
setInterval(() => robots.set(snapshot()), 200);

const selection = writable<ReadonlySet<string>>(new Set());
const piloted = writable<ReadonlySet<string>>(new Set());
const settings = new Map<string, unknown>();
const calls: string[] = [];
const base: Omit<Api, 'map'> = {
  operator: { id: 'me', name: writable('me') }, link: writable('open' as const), robots, selection, piloted,
  tabs: { active: writable('overview'), open: () => {}, close: () => {} },
  status: () => ({ level: 'idle', text: '' }),
  call: async (robot, rpc) => { calls.push(`${robot} ${rpc}`); return { ok: true, error: null, data: null as never }; },
  pilot: async (robot) => { calls.push(`${robot} acquire`); return { ok: true, error: null, data: null }; }, release: async () => ({ ok: true, error: null, data: null }), stopAll: async () => {},
  subscribe: () => () => {},
  query: async (suffix) => suffix === 'image/top' ? [{ key: '', data: new TextEncoder().encode(svg) }]
    : suffix === 'map/meta' ? [{ key: '', data: new TextEncoder().encode(JSON.stringify({ frame: 'lab', resolution: RES, width: W, height: W, origin: { x: 0, y: 0, yaw: 0 }, tile: 64, epoch: 1 })) }]
    : tiles(),
  settings: { get: <T>(k: string, f: T) => (settings.has(k) ? settings.get(k) : f) as T, set: (k, v) => { settings.set(k, v); } },
  toast: () => {},
  definePanel: () => {}, defineAction: () => {}, defineMapLayer: () => {}, defineCommand: () => {}, defineColumn: () => {}, defineStatus: () => {},
};
const { api: map, panel } = createMap(base);
panel.mount(document.getElementById('map')!, { ...base, map });
(window as any).dev = { map, selection, piloted, goTo, robotScreen, setInsets, calls };
