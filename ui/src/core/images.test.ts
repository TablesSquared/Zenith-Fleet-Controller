import { describe, expect, it } from 'vitest';
import type { Robot } from '../api';
import { createImages, imageType } from './images';
import { store } from './store';

const bytes = (s: string) => new TextEncoder().encode(s);

describe('robot images', () => {
  it('accepts only the four types and at most 512 KB', () => {
    expect(imageType(bytes('<svg xmlns="x"/>'))).toBe('image/svg+xml');
    expect(imageType(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe('image/png');
    expect(imageType(new Uint8Array([0xff, 0xd8, 0xff, 0]))).toBe('image/jpeg');
    expect(imageType(bytes('<html></html>'))).toBeNull();
    expect(imageType(bytes('<svg' + ' '.repeat(600_000)))).toBeNull();
  });
  it('fetches once per hash and revokes when unused', async () => {
    const robot = (id: string, side: string | null) => [id, { id, online: true, info: { images: { side } } } as unknown as Robot] as const;
    const robots = store<ReadonlyMap<string, Robot>>(new Map([robot('a', 'h1'), robot('b', 'h1')]));
    let queries = 0;
    const revoked: string[] = [];
    const cache = createImages(
      { robots, query: async () => { queries++; return [{ key: 'k', data: bytes('<svg/>') }]; } },
      { createObjectURL: () => 'blob:1', revokeObjectURL: (u) => { revoked.push(u); } },
    );
    await new Promise((r) => setTimeout(r));
    robots.set(new Map(robots.get()));
    expect([queries, cache.get().get('h1')]).toEqual([1, 'blob:1']);
    robots.set(new Map([robot('a', null)]));
    expect(revoked).toEqual(['blob:1']);
    expect(cache.get().size).toBe(0);
  });
});
