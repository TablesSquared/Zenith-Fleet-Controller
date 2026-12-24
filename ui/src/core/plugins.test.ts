import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Api, Panel } from '../api';
// @ts-expect-error plain JS drop-in, no types
import speed from '../../../plugins/ui/speed.js';
import { loadPlugins } from './plugins';

afterEach(() => vi.unstubAllGlobals());

describe('drop-ins', () => {
  it('loads the example, reports the broken one and refuses other origins', async () => {
    const panels: Panel[] = [], errors: string[] = [], loaded: string[] = [];
    const api = { definePanel: (p: Panel) => panels.push(p), toast: (_: string, t: string) => errors.push(t) } as unknown as Api;
    vi.stubGlobal('location', { origin: 'http://127.0.0.1:8080' });
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(['/bad.js', 'http://evil.example/x.js', '/speed.js']), { headers: { 'content-type': 'application/json' } }));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await loadPlugins(api, async (url) => {
      loaded.push(url);
      if (url.endsWith('bad.js')) throw new Error('syntax');
      return { default: speed };
    });
    expect(panels.map((p) => p.id)).toEqual(['speed']);
    expect(errors).toHaveLength(2);
    expect(loaded.some((u) => u.includes('evil'))).toBe(false);
  });
});
