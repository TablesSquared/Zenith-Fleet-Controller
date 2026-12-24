// [cheesecake] pure parts of the video path: header, SPS codec string, what to decode
export interface Frame { codec: 'jpeg' | 'h264'; key: boolean; seq: number; captureT: number; w: number; h: number; data: Uint8Array }
export const MAX_FRAME = 1 << 20, MAX_QUEUE = 3;

export function parseFrame(b: Uint8Array): Frame | null {
  if (b.byteLength <= 24 || b.byteLength > MAX_FRAME + 24 || b[0] !== 1 || b[1] > 1) return null;
  const d = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return {
    codec: b[1] ? 'h264' : 'jpeg', key: (b[2] & 1) === 1, seq: d.getUint32(4, true), captureT: d.getFloat64(8, true),
    w: d.getUint16(16, true), h: d.getUint16(18, true), data: b.subarray(24),
  };
}

// [cheesecake] avc1.PPCCLL from the first SPS (nal type 7) in an annex-b stream
export function spsCodec(d: Uint8Array): string | null {
  for (let i = 0; i + 6 < d.length; i++) {
    if (d[i] !== 0 || d[i + 1] !== 0 || d[i + 2] !== 1 || (d[i + 3] & 0x1f) !== 7) continue;
    return 'avc1.' + [d[i + 4], d[i + 5], d[i + 6]].map((v) => v.toString(16).padStart(2, '0')).join('');
  }
  return null;
}

// [cheesecake] after a seq gap or a full decoder queue, drop until the next keyframe
export class Gate {
  private last: number | null = null;
  private waiting = true;
  accept(seq: number, key: boolean, queued: number): boolean {
    if (this.last !== null && seq !== (this.last + 1) >>> 0) this.waiting = true;
    this.last = seq;
    if (queued > MAX_QUEUE) this.waiting = true;
    else if (key) this.waiting = false;
    return !this.waiting;
  }
  reset(): void { this.last = null; this.waiting = true; }
}
