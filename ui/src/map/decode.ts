// [cheesecake] wire decoders for tiles and scan (docs/DESIGN.md), little-endian
export interface TileHeader { epoch: number; rev: number; w: number; h: number }
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

export function tileHeader(b: Uint8Array): TileHeader | null {
  if (b.byteLength < 12) return null;
  const d = view(b);
  return { epoch: d.getUint32(0, true), rev: d.getUint32(4, true), w: d.getUint16(8, true), h: d.getUint16(10, true) };
}

// [cheesecake] zlib stream after the header; null if corrupt or not w*h bytes
export async function tileCells(b: Uint8Array, h: TileHeader): Promise<Uint8Array | null> {
  try {
    const body = b.slice(12) as Uint8Array<ArrayBuffer>;
    const reader = new Blob([body]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
    const out = new Uint8Array(h.w * h.h);
    let at = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return at === out.length ? out : null;
      if (at + value.length > out.length) { void reader.cancel(); return null; } // [cheesecake] zip bomb guard
      out.set(value, at);
      at += value.length;
    }
  } catch { return null; }
}

// [cheesecake] returns x,y pairs in metres
export function scanPoints(b: Uint8Array): Float32Array | null {
  if (b.byteLength < 16) return null;
  const d = view(b);
  const n = d.getUint32(8, true);
  if (b.byteLength < 16 + n * 4) return null;
  const out = new Float32Array(n * 2);
  for (let i = 0; i < n * 2; i++) out[i] = d.getInt16(16 + i * 2, true) / 100;
  return out;
}
