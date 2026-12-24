// [cheesecake] decodes off the main thread
import { decodePos } from './math';

self.onmessage = (e: MessageEvent<{ key: string; buf: ArrayBuffer }>) => {
  const out = decodePos(e.data.buf);
  if (out) self.postMessage({ key: e.data.key, ...out }, { transfer: [out.ids.buffer, out.data.buffer] });
};
