// [cheesecake] two geo sites and one robot with no geo, driven by globe-check.mjs
import '../../theme.css';
import type { Api, Geo, Robot } from '../../api';
import { createMap } from '..';
import { writable } from '../core';
import { addGlobeExtension } from '../globe/hooks';

const W = 600, RES = 0.1; // [cheesecake] 60 m square
const glDraws = { n: 0 };
for (const name of ['drawArrays', 'drawElements'] as const) {
  const real = WebGL2RenderingContext.prototype[name] as (...a: unknown[]) => void;
  (WebGL2RenderingContext.prototype as any)[name] = function (...a: unknown[]) { glDraws.n++; real.apply(this, a); };
}

async function tile() {
  const raw = new Uint8Array(W * W);
  for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) raw[y * W + x] = x < 4 || y < 4 || x > W - 5 || y > W - 5 || (y === 300 && x < 400) ? 100 : 0;
  return raw;
}
async function tiles() {
  const cells = await tile(), all = [];
  for (let ty = 0; ty * 64 < W; ty++) for (let tx = 0; tx * 64 < W; tx++) {
    const w = Math.min(64, W - tx * 64), h = Math.min(64, W - ty * 64), raw = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) raw.set(cells.subarray((ty * 64 + y) * W + tx * 64, (ty * 64 + y) * W + tx * 64 + w), y * w);
    const body = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
    const b = new Uint8Array(12 + body.length), d = new DataView(b.buffer);
    d.setUint32(0, 1, true); d.setUint32(4, 1, true); d.setUint16(8, w, true); d.setUint16(10, h, true);
    b.set(body, 12);
    all.push({ key: `zf/a1/map/tile/${tx}/${ty}`, data: b });
  }
  return all;
}

// [cheesecake] public landmarks used as made-up sites
const at = new URLSearchParams(location.search); // [cheesecake] ?lat=&lng= moves the lab for checks elsewhere
const lab: Geo = { lat: Number(at.get('lat') ?? 1.283), lng: Number(at.get('lng') ?? 103.86), heading: 60 };
const yard: Geo = { lat: 35.68, lng: 139.76, heading: 0 };
const robot = (id: string, frame: string, geo: Geo | null, x: number, y: number): [string, Robot] => [id, {
  id, online: true, receivedAt: performance.now(), lastSeen: Date.now(), rtt: 5, clockOffset: 0, path: [],
  info: { v: 1, id, name: id, kind: 'sim', features: id === 'a1' ? ['drive', 'nav', 'slam'] : ['drive', 'nav'], limits: { vx: 1, vy: 0, wz: 1 }, modes: [], map_frame: frame, footprint_radius: 0.3, cameras: [], rpcs: [], color: null, geo, images: { side: null, top: null } },
  state: { t: 0, pose: { x, y, yaw: 0 }, vel: { vx: 0, vy: 0, wz: 0 }, battery: 1, mode: null, estop: id === 'b1', nav: 'idle', operator: null, operator_name: null, stop_reason: null, cmd_age: null, extra: {} },
}];
const snapshot = () => new Map([robot('a1', 'lab', lab, 5, 4), robot('a2', 'lab', null, -8, -6), robot('b1', 'yard', yard, 0, 0), robot('lost', 'shed', null, 1, 1)]);
const robots = writable<ReadonlyMap<string, Robot>>(snapshot());
const piloted = writable<ReadonlySet<string>>(new Set());
setInterval(() => robots.set(snapshot()), 200);

const toasts: string[] = [];
const active = writable('overview');
const settings = new Map<string, unknown>();
const base: Omit<Api, 'map'> = {
  operator: { id: 'me', name: writable('me') }, link: writable('open' as const), robots, selection: writable<ReadonlySet<string>>(new Set()), piloted,
  tabs: { active, open: (id) => active.set(id), close: () => {} },
  status: (r) => ({ level: r.state?.estop ? 'estop' : 'idle', text: '' }),
  call: async () => ({ ok: true, error: null, data: null as never }),
  pilot: async () => ({ ok: true, error: null, data: null }), release: async () => ({ ok: true, error: null, data: null }), stopAll: async () => {},
  subscribe: () => () => {},
  query: async (suffix) => suffix === 'map/meta'
    ? [{ key: 'zf/a1/map/meta', data: new TextEncoder().encode(JSON.stringify({ frame: 'lab', resolution: RES, width: W, height: W, origin: { x: -30, y: -30, yaw: 0 }, tile: 64, epoch: 1 })) }]
    : tiles(),
  settings: { get: <T>(k: string, f: T) => (settings.has(k) ? settings.get(k) : f) as T, set: (k, v) => { settings.set(k, v); } },
  toast: (_level, text) => { toasts.push(text); },
  definePanel: () => {}, defineAction: () => {}, defineMapLayer: () => {}, defineCommand: () => {}, defineColumn: () => {}, defineStatus: () => {},
};
const { api: map, panel } = createMap(base);
panel.mount(document.getElementById('map')!, { ...base, map });
const hook = { renders: 0, picks: 0 };
addGlobeExtension({ layer: { id: 'dev-ext', type: 'custom', render: () => { hook.renders++; } }, pick: () => () => { hook.picks++; } });
(window as any).dev = { map, settings, toasts, glDraws, hook, piloted, active };
