// [cheesecake] own Zenoh session for zw/**: the robot api only reaches zf/
import { Config, Duration, ReplyError, Session, SampleKind, type Sample } from '@eclipse-zenoh/zenoh-ts';

const within = <T>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<never>((_, no) => setTimeout(() => no(new Error('timed out')), ms))]);

export interface WorldNet {
  subscribe(key: string, fn: (data: Uint8Array) => void): Promise<() => void>;
  get(key: string, ms?: number): Promise<Uint8Array | null>;
  put(key: string, payload: string): void;
  alive(fn: (on: boolean) => void): Promise<unknown>;
  close(): void;
}

export async function openNet(router = new URLSearchParams(location.search).get('router') || 'ws/127.0.0.1:10000'): Promise<WorldNet> {
  // [cheesecake] zenoh-ts retries a dead router for minutes, so test the socket first
  await within(new Promise<void>((ok, no) => {
    const ws = new WebSocket(router.replace(/^(wss?)\//, '$1://'));
    ws.onopen = () => { ws.close(); ok(); };
    ws.onerror = () => no(new Error('router refused'));
  }), 3000);
  const session = await within(Session.open(new Config(router, 3000)), 8000);
  const safe = (fn: (data: Uint8Array) => void) => (x: Sample) => { try { fn(x.payload().toBytes()); } catch (e) { console.warn('world', e); } };
  return {
    async subscribe(key, fn) {
      const sub = await session.declareSubscriber(key, { handler: safe(fn) });
      return () => { void sub.undeclare().catch(() => {}); };
    },
    async get(key, ms = 3000) {
      const replies = await session.get(key, { timeout: Duration.milliseconds.of(ms) });
      return within((async () => {
        for await (const reply of replies!) {
          const r = reply.result();
          if (!(r instanceof ReplyError)) return r.payload().toBytes();
        }
        return null;
      })(), ms + 500);
    },
    put(key, payload) { void session.put(key, payload).catch((e) => console.warn(key, e)); },
    alive: (fn) => session.liveliness().declareSubscriber('zw/alive', { history: true, handler: (x: Sample) => fn(x.kind() !== SampleKind.DELETE) }),
    close() { void session.close().catch(() => {}); },
  };
}
