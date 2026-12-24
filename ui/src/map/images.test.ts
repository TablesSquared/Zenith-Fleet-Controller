import { describe, expect, it } from 'vitest';
import { imageType } from './images';

const bytes = (s: string) => new TextEncoder().encode(s);
describe('robot image check', () => {
  it('accepts the four types and rejects others and oversize', () => {
    expect(imageType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1]))).toBe('image/png');
    expect(imageType(new Uint8Array([0xff, 0xd8, 0xff, 0]))).toBe('image/jpeg');
    expect(imageType(bytes('RIFF0000WEBPxx'))).toBe('image/webp');
    expect(imageType(bytes('<?xml version="1.0"?><svg/>'))).toBe('image/svg+xml');
    expect(imageType(bytes('<html></html>'))).toBeNull();
    expect(imageType(bytes('GIF89a'))).toBeNull();
    const big = new Uint8Array(512 * 1024 + 1);
    big.set([0x89, 0x50, 0x4e, 0x47]);
    expect(imageType(big)).toBeNull();
  });
});
