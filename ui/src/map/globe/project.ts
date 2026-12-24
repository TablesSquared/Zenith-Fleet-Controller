// [cheesecake] metric map <-> Web Mercator camera (MapLibre: 512 px tiles)
import type { Geo, MapView } from '../../api';

const R = 6378137, RAD = Math.PI / 180;
export const EXIT_SCALE = 2.5; // [cheesecake] px/m; metric hands over below 2, takes back above this (hysteresis)
export interface Camera { lng: number; lat: number; zoom: number; bearing: number }

const mercY = (latDeg: number) => R * Math.atanh(Math.sin(latDeg * RAD));
const wrap = (deg: number) => ((((deg + 180) % 360) + 360) % 360) - 180;
export const zoomFor = (scale: number, lat: number) => Math.log2((scale * 2 * Math.PI * R * Math.cos(lat * RAD)) / 512);

// [cheesecake] heading = compass degrees of map +x; map +y is 90 deg to its left
export function metricToGeo(v: MapView, g: Geo): Camera {
  const s = Math.sin(g.heading * RAD), c = Math.cos(g.heading * RAD), k = 1 / Math.cos(g.lat * RAD);
  const east = v.x * s - v.y * c, north = v.x * c + v.y * s;
  return {
    lng: wrap(g.lng + (east * k) / R / RAD),
    lat: Math.atan(Math.sinh((mercY(g.lat) + north * k) / R)) / RAD,
    zoom: zoomFor(v.scale, g.lat),
    bearing: wrap(g.heading - 90),
  };
}
export function geoToMetric(cam: { lng: number; lat: number; zoom: number }, g: Geo): MapView {
  const s = Math.sin(g.heading * RAD), c = Math.cos(g.heading * RAD), k = Math.cos(g.lat * RAD);
  const east = wrap(cam.lng - g.lng) * RAD * R * k, north = (mercY(cam.lat) - mercY(g.lat)) * k;
  return { x: east * s + north * c, y: -east * c + north * s, scale: 2 ** cam.zoom / 2 ** zoomFor(1, g.lat) };
}
// [cheesecake] matches the metric map at hand-over, north-up two zoom levels further out
export const bearingAt = (zoom: number, handZoom: number, bearing: number) => bearing * Math.min(1, Math.max(0, 1 - (handZoom - zoom) / 2));

// [cheesecake] MapLibre's camera sits 1.5 viewport heights from the surface, so the disc looks smaller than its radius
const eye = (viewH: number) => 1.5 * viewH;
export const discRadius = (radius: number, viewH: number) => (eye(viewH) * radius) / Math.sqrt(eye(viewH) ** 2 + 2 * eye(viewH) * radius);
export const sphereRadius = (zoom: number, lat: number) => (512 * 2 ** zoom) / (2 * Math.PI * Math.cos(lat * RAD));
// [cheesecake] zoom at which the whole planet looks `fill` of the smaller side
export function outerZoom(viewW: number, viewH: number, lat: number, fill = 0.75): number {
  const r = (fill * Math.min(viewW, viewH)) / 2, d = eye(viewH);
  const radius = (r * r + r * Math.sqrt(r * r + d * d)) / d;
  return Math.log2((radius * 2 * Math.PI * Math.cos(lat * RAD)) / 512);
}
