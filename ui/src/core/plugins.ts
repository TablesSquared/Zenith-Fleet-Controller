import type { Api, Plugin } from '../api';

// [cheesecake] drop-ins listed by the station; same origin only, one failure never stops the rest
export async function loadPlugins(api: Api, load = (url: string): Promise<{ default?: unknown }> => import(/* @vite-ignore */ url)) {
  let urls: unknown;
  try {
    const res = await fetch('/plugins.json');
    if (!res.ok || !res.headers.get('content-type')?.includes('json')) return;
    urls = await res.json();
  } catch { return; }
  if (!Array.isArray(urls)) return;
  for (const u of urls) {
    try {
      const url = new URL(String(u), location.origin);
      if (url.origin !== location.origin) throw new Error('not same origin');
      const mod = await load(url.href);
      if (typeof mod.default !== 'function') throw new Error('no default export');
      await (mod.default as Plugin)(api);
    } catch (e) {
      console.error(e);
      api.toast('error', `Plugin ${String(u)} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
