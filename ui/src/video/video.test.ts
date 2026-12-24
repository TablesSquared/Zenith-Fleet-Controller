import { describe, expect, it } from 'vitest';
import { Gate, parseFrame, spsCodec } from './stream';

describe('video stream', () => {
  it('parses the 24 byte header', () => {
    const b = new Uint8Array(26), d = new DataView(b.buffer);
    b.set([1, 1, 1]);
    d.setUint32(4, 7, true); d.setFloat64(8, 12.5, true); d.setUint16(16, 640, true); d.setUint16(18, 480, true);
    expect(parseFrame(b)).toMatchObject({ codec: 'h264', key: true, seq: 7, captureT: 12.5, w: 640, h: 480 });
    expect(parseFrame(b.subarray(0, 24))).toBeNull();
  });
  it('builds the codec string from the SPS', () => {
    expect(spsCodec(new Uint8Array([0, 0, 0, 1, 0x67, 0x42, 0xc0, 0x1e, 0, 0, 1, 0x68]))).toBe('avc1.42c01e');
    expect(spsCodec(new Uint8Array([0, 0, 1, 0x65, 1, 2, 3, 4]))).toBeNull();
  });
  it('waits for a keyframe after a gap or a full queue', () => {
    const g = new Gate();
    expect(g.accept(1, false, 0)).toBe(false);
    expect(g.accept(2, true, 0)).toBe(true);
    expect(g.accept(3, false, 0)).toBe(true);
    expect(g.accept(5, false, 0)).toBe(false);
    expect(g.accept(6, false, 0)).toBe(false);
    expect(g.accept(7, true, 0)).toBe(true);
    expect(g.accept(8, false, 4)).toBe(false);
    expect(g.accept(9, false, 0)).toBe(false);
    expect(g.accept(10, true, 0)).toBe(true);
  });
});
