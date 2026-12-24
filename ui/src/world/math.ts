// [cheesecake] wire decoding and the marker maths; the vertex shader in gl.ts mirrors advance and place
export const STRIDE = 5; // [cheesecake] lng, lat (rad), alt m, heading rad (-1 unknown), speed m/s
export const EARTH = 6371008.8;
const RAD = Math.PI / 180, MAX_ITEMS = 50000;

export interface Positions { t: number; ids: Uint32Array; data: Float32Array }

export function decodePos(buf: ArrayBuffer): Positions | null {
  if (buf.byteLength < 16) return null;
  const v = new DataView(buf), count = v.getUint32(4, true), t = v.getFloat64(8, true);
  if (v.getUint32(0, true) !== 1 || count > MAX_ITEMS || buf.byteLength !== 16 + 24 * count || !Number.isFinite(t)) return null;
  const ids = new Uint32Array(count), data = new Float32Array(count * STRIDE);
  let n = 0;
  for (let i = 0, at = 16; i < count; i++, at += 24) {
    const lat = v.getFloat32(at + 4, true), lng = v.getFloat32(at + 8, true);
    if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) continue;
    const alt = v.getFloat32(at + 12, true), heading = v.getFloat32(at + 16, true), speed = v.getFloat32(at + 20, true);
    ids[n] = v.getUint32(at, true);
    data.set([lng * RAD, lat * RAD, Number.isFinite(alt) ? Math.max(alt, 0) : 0, Number.isFinite(heading) ? (((heading % 360) + 360) % 360) * RAD : -1, Number.isFinite(speed) ? speed : 0], n * STRIDE);
    n++;
  }
  return { t, ids: ids.slice(0, n), data: data.slice(0, n * STRIDE) };
}

// [cheesecake] estimated position dt seconds after the report, radians
export function advance(lng: number, lat: number, heading: number, speed: number, dt: number): [number, number] {
  if (heading < 0 || dt <= 0) return [lng, lat];
  const d = (speed * dt) / EARTH;
  return [lng + (d * Math.sin(heading)) / Math.max(Math.cos(lat), 0.01), lat + d * Math.cos(heading)];
}

export interface Camera {
  globe: ArrayLike<number>;  // [cheesecake] column-major, unit sphere to clip space
  flat: ArrayLike<number>;   // [cheesecake] mercator 0..1 to clip space
  transition: number;        // [cheesecake] 1 = globe, 0 = mercator
  eye: [number, number, number];
}
// [cheesecake] camera position in planet radii, from MapLibre's horizon plane
export function eyeFrom(p: ArrayLike<number>): [number, number, number] {
  const [x, y, z, w] = [p[0], p[1], p[2], p[3]];
  const k = w < 0 ? 1 / -w : 0;
  return [x * k, y * k, z * k];
}
// [cheesecake] is the planet between the eye and this point (planet radii)
export function hidden(x: number, y: number, z: number, eye: number[]): boolean {
  const dx = x - eye[0], dy = y - eye[1], dz = z - eye[2];
  const t = Math.min(1, Math.max(0, -(eye[0] * dx + eye[1] * dy + eye[2] * dz) / (dx * dx + dy * dy + dz * dz)));
  const cx = eye[0] + t * dx, cy = eye[1] + t * dy, cz = eye[2] + t * dz;
  return cx * cx + cy * cy + cz * cz < 0.998;
}
export const mercator = (lng: number, lat: number): [number, number] => [lng / (2 * Math.PI) + 0.5, 0.5 - Math.log(Math.tan(Math.PI / 4 + Math.max(-1.55, Math.min(1.55, lat)) / 2)) / (2 * Math.PI)];

// [cheesecake] screen px of a marker, null when behind the planet or the camera; allocation-free until it hits
export function place(cam: Camera, lng: number, lat: number, alt: number, w: number, h: number, near?: { x: number; y: number; d: number }): [number, number] | null {
  const r = 1 + alt / EARTH, c = Math.cos(lat), px = Math.sin(lng) * c * r, py = Math.sin(lat) * r, pz = Math.cos(lng) * c * r;
  const g = cam.globe;
  let x = g[0] * px + g[4] * py + g[8] * pz + g[12], y = g[1] * px + g[5] * py + g[9] * pz + g[13], k = g[3] * px + g[7] * py + g[11] * pz + g[15];
  if (cam.transition < 0.999) {
    const f = cam.flat, a = cam.transition, m = mercator(lng, lat);
    const fx = f[0] * m[0] + f[4] * m[1] + f[8] * alt + f[12], fy = f[1] * m[0] + f[5] * m[1] + f[9] * alt + f[13], fk = f[3] * m[0] + f[7] * m[1] + f[11] * alt + f[15];
    x = fx + (x - fx) * a; y = fy + (y - fy) * a; k = fk + (k - fk) * a;
  }
  if (!(k > 0)) return null;
  const sx = ((x / k + 1) / 2) * w, sy = ((1 - y / k) / 2) * h;
  if (near && (sx - near.x) ** 2 + (sy - near.y) ** 2 >= near.d) return null; // [cheesecake] too far to matter, skip the horizon test
  return cam.transition > 0.5 && hidden(px, py, pz, cam.eye) ? null : [sx, sy];
}
