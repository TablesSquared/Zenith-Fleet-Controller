// [cheesecake] synthetic 2000x2000 map, 10 robots and an H.264 stream; results land in window.__result
import '../../theme.css';
import type { Api, Info, Robot } from '../../api';
import { videoPanel } from '../../video';
import { createMap } from '..';
import { writable } from '../core';

const W = 2000, RES = 0.05, TILE = 64, N = 10;
const out: Record<string, unknown> = {};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, ok: () => boolean, ms = 15000) => {
  const t0 = performance.now();
  while (!ok()) { if (performance.now() - t0 > ms) throw new Error(`timeout: ${what}`); await sleep(20); }
};

// [cheesecake] time every animation frame callback
let times: number[] = [], stamps: number[] = [];
const raf = window.requestAnimationFrame.bind(window);
window.requestAnimationFrame = (fn) => raf((now) => { const t = performance.now(); fn(now); times.push(performance.now() - t); stamps.push(now); });

const cells = new Uint8Array(W * W).fill(255);
for (let y = 100; y < 1900; y++) for (let x = 100; x < 1900; x++) cells[y * W + x] = x % 300 === 0 || (y % 400 === 0 && x % 300 > 40) || x === 100 || y === 100 || x === 1899 || y === 1899 ? 100 : 0;

async function tileBytes(tx: number, ty: number) {
  const w = Math.min(TILE, W - tx * TILE), h = Math.min(TILE, W - ty * TILE), raw = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) raw.set(cells.subarray((ty * TILE + y) * W + tx * TILE, (ty * TILE + y) * W + tx * TILE + w), y * w);
  const body = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
  const b = new Uint8Array(12 + body.length), d = new DataView(b.buffer);
  d.setUint32(0, 1, true); d.setUint32(4, 1, true); d.setUint16(8, w, true); d.setUint16(10, h, true);
  b.set(body, 12);
  return b;
}

const subs = new Map<string, (data: Uint8Array, key: string) => void>();
const calls: [string, string, unknown][] = [];
const robots = writable<ReadonlyMap<string, Robot>>(new Map());
const selection = writable<ReadonlySet<string>>(new Set());
const piloted = writable<ReadonlySet<string>>(new Set());
const active = writable('overview');
const settings = new Map<string, unknown>();
const down = new Set<number>();
const held = new Set<number>();
let queried = '';
let shot = 0;

const info = (i: number): Info => ({
  v: 1, id: `r${i}`, name: `bot${i}`, kind: 'sim', features: ['drive', 'nav', 'video', ...(i < 2 ? ['slam' as const] : [])],
  limits: { vx: 1, vy: 0, wz: 1 }, modes: [], map_frame: 'lab', footprint_radius: 0.25,
  cameras: [{ id: 'front', name: 'Front', codec: 'h264', width: 640, height: 480, fps: 30 }], rpcs: [], color: null, geo: null, images: { side: null, top: null },
});
function publish(t: number) {
  const now = performance.now();
  robots.set(new Map(Array.from({ length: N }, (_, i): [string, Robot] => {
    const a = t * 0.3 + (i * Math.PI * 2) / N, x = 50 + Math.cos(a) * (8 + i), y = 50 + Math.sin(a) * (8 + i);
    const path = robots.get().get(`r${i}`)?.path ?? [[x, y], [50, 50]];
    return [`r${i}`, {
      id: `r${i}`, online: !down.has(i), info: info(i), receivedAt: now, lastSeen: Date.now(), rtt: 5, clockOffset: 0, path,
      state: { t, pose: { x, y, yaw: a + Math.PI / 2 }, vel: { vx: 1, vy: 0, wz: 0 }, battery: 1, mode: null, estop: false, nav: 'idle', operator: held.has(i) ? 'x' : null, operator_name: held.has(i) ? 'Sam' : null, stop_reason: null, cmd_age: null, extra: {} },
    }];
  })));
  for (let i = 0; i < N; i++) {
    const p = robots.get().get(`r${i}`)!.state!.pose!, b = new Uint8Array(16 + 360 * 4), d = new DataView(b.buffer);
    d.setUint32(8, 360, true);
    for (let k = 0; k < 360; k++) {
      d.setInt16(16 + k * 4, Math.round((p.x + Math.cos(k / 57.3) * 3) * 100), true);
      d.setInt16(18 + k * 4, Math.round((p.y + Math.sin(k / 57.3) * 3) * 100), true);
    }
    subs.get(`r${i}/scan`)?.(b, '');
  }
}

const base: Omit<Api, 'map'> = {
  operator: { id: 'me', name: writable('me') }, link: writable('open' as const), robots, selection, piloted,
  tabs: { active, open: (id) => active.set(id), close: () => {} },
  status: () => ({ level: 'idle', text: 'idle' }),
  call: async (robot, rpc, params) => { calls.push([robot, rpc, params]); return { ok: true, error: null, data: null as never }; },
  pilot: async (robot) => { calls.push([robot, 'acquire', {}]); piloted.set(new Set([robot])); return { ok: true, error: null, data: null }; },
  release: async () => ({ ok: true, error: null, data: null }),
  stopAll: async () => {},
  subscribe: (suffix, robot, fn) => { subs.set(`${robot}/${suffix}`, fn); return () => { subs.delete(`${robot}/${suffix}`); }; },
  query: async (suffix, robot) => {
    queried = robot;
    if (suffix === 'map/meta') return [{ key: 'zf/r0/map/meta', data: new TextEncoder().encode(JSON.stringify({ frame: 'lab', resolution: RES, width: W, height: W, origin: { x: 0, y: 0, yaw: 0 }, tile: TILE, epoch: 1 })) }];
    const n = Math.ceil(W / TILE), all = [];
    for (let ty = 0; ty < n; ty++) for (let tx = 0; tx < n; tx++) all.push(tileBytes(tx, ty).then((data) => ({ key: `zf/r0/map/tile/${tx}/${ty}`, data })));
    return Promise.all(all);
  },
  settings: { get: <T>(k: string, f: T) => (settings.has(k) ? settings.get(k) : f) as T, set: (k, v) => { settings.set(k, v); } },
  toast: (level, text) => console.log(level, text),
  definePanel: () => {}, defineAction: () => {}, defineMapLayer: () => {}, defineCommand: () => {}, defineColumn: () => {}, defineStatus: () => {},
};

const stats = () => {
  const s = [...times].sort((a, b) => a - b), span = stamps.length > 1 ? stamps[stamps.length - 1] - stamps[0] : 0;
  return { frames: s.length, avgMs: +(s.reduce((a, b) => a + b, 0) / s.length).toFixed(2), p95Ms: +(s[Math.floor(s.length * 0.95)] ?? 0).toFixed(2), maxMs: +(s[s.length - 1] ?? 0).toFixed(2), fps: +(((stamps.length - 1) / span) * 1000).toFixed(1) };
};
async function measure(name: string, ms: number, each?: (i: number) => void) {
  times = []; stamps = [];
  const t0 = performance.now();
  let i = 0;
  while (performance.now() - t0 < ms) { each?.(i++); await new Promise((r) => raf(r)); }
  out[name] = stats();
}

async function mapRun() {
  const { api: map, panel } = createMap(base);
  const full: Api = { ...base, map };
  const t0 = performance.now();
  publish(0);
  setInterval(() => publish((performance.now() - t0) / 1000), 200);
  const host = document.getElementById('map')!;
  panel.mount(host, full);
  const canvas = host.querySelector('canvas')!;
  const status = host.querySelector('.zmap-status')!;
  await until('tiles', () => status.textContent === '' && map.view.get().scale < 20);
  out.loadMs = Math.round(performance.now() - t0);
  await sleep(500);
  await measure('zoomedOut', 3000);
  map.flyTo(60, 50, 80);
  await sleep(600);
  await measure('zoomedIn', 3000);
  const at = canvas.getBoundingClientRect();
  const mouse = (type: string, x: number, y: number) =>
    canvas.dispatchEvent(new PointerEvent(type, { pointerId: 1, clientX: at.left + x, clientY: at.top + y, button: 0, bubbles: true }));
  canvas.setPointerCapture = () => {}; // [cheesecake] synthetic pointers cannot be captured
  map.fit();
  await measure('wheelZoom', 3000, (i) => {
    if (i % 4 === 0) canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: Math.floor(i / 120) % 2 ? 100 : -100, clientX: at.left + 700, clientY: at.top + 300, cancelable: true }));
  });
  map.fit();
  mouse('pointerdown', 600, 300);
  await measure('dragPan', 2000, (i) => mouse('pointermove', 600 + (i % 60) * 4, 300 + (i % 40) * 3));
  mouse('pointerup', 700, 350);

  // [cheesecake] interaction smoke: select, chip, pilot, preview, send; a drag never sends
  const click = (x: number, y: number) => { mouse('pointerdown', x, y); mouse('pointerup', x, y); };
  map.flyTo(50, 50, 30);
  await sleep(600);
  const p = robots.get().get('r3')!.state!.pose!;
  click(...map.toScreen(p.x, p.y));
  await sleep(100);
  const bar = host.querySelector<HTMLElement>('.zmap-confirm')!;
  out.selectedTakesControl = calls.some((c) => c[1] === 'acquire');
  piloted.set(new Set(['r3']));
  active.set('r3');
  await sleep(100);
  calls.length = 0;
  mouse('pointerdown', 100, 600); mouse('pointermove', 200, 500); mouse('pointerup', 200, 500);
  out.dragSentOrPreviewed = calls.length > 0 || !bar.hidden;
  await sleep(600);
  click(640, 200);
  await sleep(100);
  out.preview = bar.innerText.replace(/\n/g, ' ');
  out.sentBeforeConfirm = calls.length;
  canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await sleep(100);
  out.sent = calls.map((c) => `${c[0]} ${c[1]} ${JSON.stringify(c[2])}`);

  const key = (k: string) => canvas.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
  const shift = (x: number, y: number) => {
    for (const type of ['pointerdown', 'pointerup']) canvas.dispatchEvent(new PointerEvent(type, { pointerId: 1, clientX: at.left + x, clientY: at.top + y, button: 0, shiftKey: true, bubbles: true }));
  };
  active.set('overview');
  piloted.set(new Set(['r1', 'r2', 'r3']));
  selection.set(new Set(['r1', 'r2', 'r3']));
  calls.length = 0;
  await sleep(600);
  click(500, 200);
  await sleep(600);
  shift(700, 250);
  await sleep(100);
  out.routeBar = bar.innerText.replace(/\n/g, ' ');
  shot = 1; (window as any).__shot = shot;
  await sleep(1500);
  key('Enter');
  await sleep(100);
  const starts = calls.map((c) => (c[2] as { points: { x: number; y: number }[] }).points[0]);
  out.route = { rpcs: calls.map((c) => c[1]), minGap: +Math.min(...starts.flatMap((a, i) => starts.slice(i + 1).map((b) => Math.hypot(a.x - b.x, a.y - b.y)))).toFixed(3) };

  piloted.set(new Set());
  active.set('r0'); selection.set(new Set()); calls.length = 0;
  await sleep(700);
  [...host.querySelectorAll('button')].find((b) => b.textContent === 'Set pose')!.click();
  mouse('pointerdown', 600, 300); mouse('pointermove', 600, 250); mouse('pointerup', 600, 250);
  key('Enter');
  await sleep(100);
  out.setPose = calls.map((c) => `${c[0]} ${c[1]} yaw=${(c[2] as { yaw: number }).yaw.toFixed(2)}`);
  map.follow.set('r0');
  await sleep(600);
  out.follow = map.follow.get();
  key('Escape');

  active.set('overview'); map.follow.set(null); await sleep(100);
  const before = queried;
  down.add(0);
  await sleep(500);
  out.failover = [before, queried];
  map.fit();
}

async function videoRun() {
  active.set('r1');
  const host = document.getElementById('video')!;
  videoPanel.mount(host, base as Api);
  await until('video subscribe', () => subs.has('r1/video/front'));
  const count = { chunks: 0, decode: 0, output: 0, maxQueue: 0, hardware: '' };
  const Native = VideoDecoder;
  window.VideoDecoder = class extends Native {
    constructor(init: VideoDecoderInit) { super({ ...init, output: (f) => { count.output++; init.output(f); } }); }
    decode(c: EncodedVideoChunk) { count.decode++; super.decode(c); count.maxQueue = Math.max(count.maxQueue, this.decodeQueueSize); }
  };
  const src = new OffscreenCanvas(640, 480), g = src.getContext('2d')!;
  let seq = 0, keyframes = 0;
  const enc = new VideoEncoder({
    output: (chunk) => {
      const b = new Uint8Array(24 + chunk.byteLength), d = new DataView(b.buffer);
      b.set([1, 1, chunk.type === 'key' ? 1 : 0]);
      d.setUint32(4, seq++, true); d.setFloat64(8, Date.now() / 1000, true); d.setUint16(16, 640, true); d.setUint16(18, 480, true);
      chunk.copyTo(b.subarray(24));
      if (chunk.type === 'key') keyframes++;
      count.chunks++;
      subs.get('r1/video/front')?.(b, '');
    },
    error: (e) => { out.encoderError = e.message; },
  });
  enc.configure({ codec: 'avc1.42001f', width: 640, height: 480, framerate: 30, latencyMode: 'realtime', avc: { format: 'annexb' } });
  for (let i = 0; i < 90; i++) {
    g.fillStyle = '#c02020'; g.fillRect(0, 0, 640, 480);
    g.fillStyle = '#fff'; g.fillRect((i * 7) % 600, 200, 40, 40);
    const f = new VideoFrame(src, { timestamp: i * 33333 });
    enc.encode(f, { keyFrame: i % 30 === 0 });
    f.close();
    await sleep(33);
  }
  await sleep(100);
  const canvas = host.querySelector('canvas')!, lost = host.querySelector<HTMLElement>('.zvideo-lost')!;
  out.video = { keyframes, size: [canvas.width, canvas.height], pixel: [...canvas.getContext('2d')!.getImageData(5, 5, 1, 1).data], stats: host.querySelector('span')!.textContent, noSignal: !lost.hidden };
  await sleep(1400);
  out.decoder = count;
  out.silentShowsNoSignal = !lost.hidden;
  const jpeg = new Uint8Array(await (await src.convertToBlob({ type: 'image/jpeg' })).arrayBuffer());
  const b = new Uint8Array(24 + jpeg.length);
  b.set([1, 0, 1]); b.set(jpeg, 24);
  subs.get('r1/video/front')!(b, '');
  await sleep(400);
  out.jpegShown = lost.hidden;
  host.style.display = 'none';
  await sleep(200);
  out.hiddenUnsubscribes = !subs.has('r1/video/front');
  active.set('overview');
}

(async () => {
  try { await mapRun(); await videoRun(); }
  catch (e) { out.error = String((e as Error).stack ?? e); }
  (window as any).__result = out;
})();
