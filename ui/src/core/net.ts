import {
  CongestionControl, Config, Duration, Priority, ReplyError, SampleKind, Session,
  type Publisher, type Sample, type Subscriber,
} from '@eclipse-zenoh/zenoh-ts';
import type { Api, Info, Robot, RpcResult } from '../api';
import { json, keyRobot, parseInfo, parsePath, parseReply, parseState, ROBOT_ID } from './parse';
import { store } from './store';

interface Sub { key: string; fn: (data: Uint8Array, key: string) => void; handle: Subscriber | null }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const within = <T>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<never>((_, no) => setTimeout(() => no(new Error('timed out')), ms))]);

// [cheesecake] zenoh-ts retries a dead router for minutes, so test the socket first
const probe = (url: string) => new Promise<void>((ok, no) => {
  const ws = new WebSocket(url);
  const t = setTimeout(() => { ws.close(); no(new Error('timeout')); }, 3000);
  ws.onopen = () => { clearTimeout(t); ws.close(); ok(); };
  ws.onerror = () => { clearTimeout(t); no(new Error('refused')); };
});

export function createNet(router: string) {
  const link = store<'connecting' | 'open' | 'closed'>('connecting');
  const robots = store<ReadonlyMap<string, Robot>>(new Map());
  const subs = new Set<Sub>();
  const pubs = new Map<string, Promise<Publisher>>();
  const busy = new Set<string>();
  let session: Session | null = null;

  function patch(id: string, change: Partial<Robot>) {
    const old = robots.get().get(id) ?? {
      id, online: false, info: null, state: null, receivedAt: 0, lastSeen: null, rtt: null, clockOffset: null, path: [],
    };
    robots.set(new Map(robots.get()).set(id, { ...old, ...change }));
  }

  async function declare(s: Session, sub: Sub) {
    const handle = await s.declareSubscriber(sub.key, {
      handler: (x: Sample) => { try { sub.fn(x.payload().toBytes(), x.keyexpr().toString()); } catch (e) { console.warn(sub.key, e); } },
    });
    if (session !== s || !subs.has(sub)) await handle.undeclare().catch(() => {});
    else sub.handle = handle;
  }

  function subscribeKey(key: string, fn: Sub['fn']): () => void {
    const sub: Sub = { key, fn, handle: null };
    subs.add(sub);
    if (session) declare(session, sub).catch((e) => console.warn(key, e));
    return () => {
      subs.delete(sub);
      sub.handle?.undeclare().catch(() => {});
    };
  }

  async function query(key: string, payload?: string, priority = Priority.DATA, ms = 2000) {
    const s = session;
    if (!s) throw new Error('not connected');
    const run = async () => {
      const out: { key: string; data: Uint8Array }[] = [];
      const replies = await s.get(key, { payload, priority, timeout: Duration.milliseconds.of(ms) });
      for await (const reply of replies!) {
        const r = reply.result();
        if (!(r instanceof ReplyError)) out.push({ key: r.keyexpr().toString(), data: r.payload().toBytes() });
      }
      return out;
    };
    return within(run(), ms + 500);
  }

  async function rpc(robot: string, name: string, params: Record<string, unknown>): Promise<RpcResult> {
    const fail = (error: string): RpcResult => ({ ok: false, error, data: null });
    if (!ROBOT_ID.test(robot) || !/^[a-z0-9_]{1,64}$/.test(name)) return fail('bad robot or command name');
    if (!session) return fail('not connected');
    try {
      const [first] = await query(`zf/${robot}/rpc/${name}`, JSON.stringify(params), Priority.INTERACTIVE_HIGH);
      return first ? parseReply(json(first.data)) : fail('timed out');
    } catch (e) {
      return fail(e instanceof Error ? e.message : 'failed');
    }
  }

  async function fetchInfo(id: string) {
    try {
      for (const r of await query(`zf/${id}/info`)) onInfo(r.data, r.key);
    } catch { /* [cheesecake] retried by the ping loop */ }
  }
  function onInfo(data: Uint8Array, key: string) {
    const id = keyRobot(key);
    const info: Info | null = id ? parseInfo(json(data), id) : null;
    if (id && info) patch(id, { info });
  }

  subscribeKey('zf/*/info', onInfo);
  subscribeKey('zf/*/state', (data, key) => {
    const id = keyRobot(key);
    const state = parseState(json(data));
    if (id && state) patch(id, { state, receivedAt: performance.now(), lastSeen: Date.now() });
  });
  subscribeKey('zf/*/path', (data, key) => {
    const id = keyRobot(key);
    const path = parsePath(json(data));
    if (id && path) patch(id, { path });
  });

  function drop() {
    const s = session;
    session = null;
    pubs.clear();
    busy.clear();
    for (const sub of subs) sub.handle = null;
    link.set('closed');
    robots.set(new Map([...robots.get()].map(([id, r]) => [id, { ...r, online: false, rtt: null }])));
    s?.close().catch(() => {});
  }

  async function connect() {
    let wait = 500;
    for (;;) {
      try {
        link.set('connecting');
        await probe(router.replace(/^(wss?)\//, '$1://'));
        const s = await within(Session.open(new Config(router, 3000)), 8000);
        session = s;
        await s.liveliness().declareSubscriber('zf/*/alive', {
          history: true,
          handler: (x: Sample) => {
            const id = keyRobot(x.keyexpr().toString());
            if (!id || session !== s) return;
            if (x.kind() === SampleKind.DELETE) patch(id, { online: false, rtt: null });
            else { patch(id, { online: true, lastSeen: Date.now() }); fetchInfo(id); }
          },
        });
        for (const sub of subs) await declare(s, sub);
        link.set('open');
        wait = 500;
        while (!s.isClosed()) {
          await sleep(2000);
          await within(s.info(), 4000); // [cheesecake] health check, throws when the socket is gone
        }
      } catch (e) {
        console.warn('zenoh link', e);
      }
      drop();
      await sleep(wait);
      wait = Math.min(wait * 2, 8000);
    }
  }

  setInterval(() => {
    for (const r of robots.get().values()) {
      if (!r.online) continue;
      if (!r.info) fetchInfo(r.id);
      const t0 = Date.now();
      rpc(r.id, 'ping', {}).then((res) => {
        const t1 = Date.now();
        const t = (res.data as { t?: unknown } | null)?.t;
        patch(r.id, {
          rtt: res.ok ? t1 - t0 : null,                                                  // [cheesecake] ms
          ...(res.ok && typeof t === 'number' ? { clockOffset: t - (t0 + t1) / 2000 } : {}), // [cheesecake] s, robot minus PC
        });
      });
    }
  }, 2000);

  function publishVel(robot: string, msg: object, stop: boolean) {
    const s = session;
    if (!s) return;
    let p = pubs.get(robot);
    if (!p) {
      p = s.declarePublisher(`zf/${robot}/cmd/vel`, { priority: Priority.REAL_TIME, congestionControl: CongestionControl.DROP, express: true });
      pubs.set(robot, p);
      p.catch(() => pubs.delete(robot));
    }
    if (!stop && busy.has(robot)) return; // [cheesecake] drop instead of queueing; zeros always go
    busy.add(robot);
    p.then((pub) => pub.put(JSON.stringify(msg))).catch((e) => console.warn('cmd/vel', e)).finally(() => busy.delete(robot));
  }

  const subscribe: Api['subscribe'] = (suffix, robot, fn) => subscribeKey(`zf/${robot}/${suffix}`, fn);

  connect();
  return { link, robots, rpc, publishVel, subscribe, query: ((suffix, robot) => query(`zf/${robot}/${suffix}`)) as Api['query'] };
}
export type Net = ReturnType<typeof createNet>;
