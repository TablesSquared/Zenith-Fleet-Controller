// [cheesecake] robot side images: fetched once per hash, shown only through <img> blob URLs
import type { Api } from '../api';
import { store } from './store';

const MAX = 512 * 1024;

export function imageType(b: Uint8Array): string | null {
  if (!b.length || b.length > MAX) return null;
  const at = (i: number, s: string) => [...s].every((c, j) => b[i + j] === c.charCodeAt(0));
  if (at(0, '\x89PNG')) return 'image/png';
  if (at(0, '\xff\xd8\xff')) return 'image/jpeg';
  if (at(0, 'RIFF') && at(8, 'WEBP')) return 'image/webp';
  const head = new TextDecoder().decode(b.subarray(0, 1024)).trimStart();
  return head.startsWith('<') && head.includes('<svg') ? 'image/svg+xml' : null;
}

export function createImages(api: Pick<Api, 'robots' | 'query'>, urls = URL as Pick<typeof URL, 'createObjectURL' | 'revokeObjectURL'>) {
  const cache = store<ReadonlyMap<string, string>>(new Map()); // [cheesecake] hash to blob URL
  const busy = new Set<string>();
  const failed = new Set<string>();
  const wanted = () => new Map([...api.robots.get().values()].flatMap((r) => (r.info?.images.side ? [[r.info.images.side, r] as const] : [])));

  function sync() {
    const want = wanted();
    const stale = [...cache.get()].filter(([h]) => !want.has(h));
    if (stale.length) {
      cache.set(new Map([...cache.get()].filter(([h]) => want.has(h))));
      for (const [, url] of stale) urls.revokeObjectURL(url);
    }
    for (const [h, r] of want) {
      if (!r.online) { failed.delete(h); continue; } // [cheesecake] try again when it comes back
      if (cache.get().has(h) || busy.has(h) || failed.has(h)) continue;
      busy.add(h);
      api.query('image/side', r.id).then((replies) => {
        const data = replies[0]?.data;
        const type = data && imageType(data);
        if (!type) { failed.add(h); return; }
        if (wanted().has(h)) cache.set(new Map(cache.get()).set(h, urls.createObjectURL(new Blob([data.slice()], { type }))));
      }).catch(() => failed.add(h)).finally(() => busy.delete(h));
    }
  }
  api.robots.subscribe(sync);
  sync();
  return cache;
}
