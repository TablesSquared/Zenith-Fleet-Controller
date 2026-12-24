// [cheesecake] top-view robot images: checked bytes, decoded once through <img>, cached by hash
import type { Robot } from '../api';
import type { BaseApi } from './core';

const MAX_BYTES = 512 * 1024, MAX_PX = 256, RETRY_MS = 10000;

// [cheesecake] api.query drops the MIME encoding, so the type comes from the bytes
export function imageType(b: Uint8Array): string | null {
  if (!b.length || b.length > MAX_BYTES) return null;
  const at = (i: number, ...v: number[]) => v.every((x, k) => b[i + k] === x);
  if (at(0, 0x89, 0x50, 0x4e, 0x47)) return 'image/png';
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
  const head = new TextDecoder().decode(b.subarray(0, 1024)).trimStart();
  return head.startsWith('<') && head.includes('<svg') ? 'image/svg+xml' : null;
}

async function decode(bytes: Uint8Array, type: string): Promise<ImageBitmap> {
  const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const w = img.naturalWidth || MAX_PX, h = img.naturalHeight || MAX_PX, k = MAX_PX / Math.max(w, h);
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)));
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.transferToImageBitmap();
  } finally { URL.revokeObjectURL(url); }
}

export function topImages(api: BaseApi, ready: () => void) {
  const cache = new Map<string, ImageBitmap | null>(); // [cheesecake] null = loading or bad
  return (r: Robot): ImageBitmap | null => {
    const hash = r.info?.images?.top;
    if (typeof hash !== 'string' || !hash) return null;
    const have = cache.get(hash);
    if (have !== undefined) return have;
    cache.set(hash, null);
    api.query('image/top', r.id).then(async ([reply]) => {
      if (!reply) throw new Error('no reply');
      const type = imageType(reply.data);
      if (!type) return console.warn(`${r.id}: top image rejected`);
      cache.set(hash, await decode(reply.data, type));
      ready();
    }).catch((e) => { console.warn(`${r.id}: top image`, e); setTimeout(() => cache.delete(hash), RETRY_MS); });
    return null;
  };
}
