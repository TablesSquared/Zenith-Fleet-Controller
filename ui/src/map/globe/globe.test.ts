import { describe, expect, it } from 'vitest';
import { addGlobeExtension, pickAt } from './hooks';
import { bearingAt, EXIT_SCALE, geoToMetric, metricToGeo, discRadius, outerZoom, sphereRadius } from './project';
import { streetStyle } from './style';
import { topoFeatures } from './topo';

const metres = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => {
  const r = Math.PI / 180, x = (b.lng - a.lng) * r * Math.cos(((a.lat + b.lat) / 2) * r), y = (b.lat - a.lat) * r;
  return Math.hypot(x, y) * 6378137;
};

describe('metric <-> geographic', () => {
  for (const lat of [1.3, 60]) {
    const geo = { lat, lng: 103.8, heading: 37 };
    it(`round trips 50 m and matches the hand-over at latitude ${lat}`, () => {
      const view = { x: 30, y: 40, scale: 2 }, cam = metricToGeo(view, geo), back = geoToMetric(cam, geo);
      expect(Math.hypot(back.x - view.x, back.y - view.y)).toBeLessThan(0.1);
      expect(back.scale).toBeCloseTo(2, 9);
      expect(Math.abs(metres(geo, cam) - 50)).toBeLessThan(0.1); // really 50 m on the ground
      // one screen metre on each side: MapLibre px per ground metre at this zoom equals the metric scale
      expect((512 * 2 ** cam.zoom) / (2 * Math.PI * 6378137 * Math.cos((lat * Math.PI) / 180))).toBeCloseTo(view.scale, 9);
    });
  }
  it('uses compass heading with +y to the left', () => {
    const geo = { lat: 0, lng: 0, heading: 0 };
    expect(metricToGeo({ x: 100, y: 0, scale: 2 }, geo).lat).toBeGreaterThan(0);
    expect(metricToGeo({ x: 0, y: 100, scale: 2 }, geo).lng).toBeLessThan(0);
    expect(metricToGeo({ x: 0, y: 0, scale: 2 }, geo).bearing).toBe(-90);
    expect([bearingAt(17, 17, -90), bearingAt(16, 17, -90), bearingAt(3, 17, -90) === 0]).toEqual([-90, -45, true]);
    expect(EXIT_SCALE).toBeGreaterThan(2);
  });
});

describe('street style', () => {
  it('keeps the few layers, recolours, drops sprites and icons', () => {
    const p = { land: 'l', water: 'w', road: 'r', major: 'm', motorway: 'M', building: 'b', border: 'o', text: 't', halo: 'h' };
    const s = streetStyle({
      glyphs: '/fonts/{fontstack}/{range}.pbf',
      sources: { v: { type: 'vector', url: 'planet' }, shade: { type: 'raster', tiles: [] } },
      layers: [
        { id: 'water', type: 'fill', source: 'v', 'source-layer': 'water', paint: {} },
        { id: 'park', type: 'fill', source: 'v', 'source-layer': 'landuse' },
        { id: 'poi', type: 'symbol', source: 'v', 'source-layer': 'poi' },
        { id: 'place_city', type: 'symbol', source: 'v', 'source-layer': 'place', layout: { 'icon-image': 'x', 'text-field': 'n' } },
      ],
    }, 'https://t.example/styles/dark', p);
    expect(s.layers.map((l) => l.id)).toEqual(['st-water', 'st-place_city']);
    expect(s.layers[0].paint['fill-color']).toBe('w');
    expect(s.layers[1].layout).toEqual({ 'text-field': 'n' });
    expect(Object.keys(s.sources)).toEqual(['st-v']);
    expect(s.sources['st-v'].url).toBe('https://t.example/styles/planet');
    expect(s.glyphs).toBe('https://t.example/fonts/{fontstack}/{range}.pbf');
  });
});

describe('globe extensions', () => {
  it('asks the highest priority first and stops at the first hit', () => {
    const got: string[] = [];
    const off = [
      addGlobeExtension({ priority: 1, pick: () => () => got.push('low') }),
      addGlobeExtension({ priority: 5, pick: () => null }),
      addGlobeExtension({ priority: 3, pick: () => () => got.push('mid') }),
    ];
    expect([pickAt({ x: 0, y: 0, lng: 0, lat: 0 }), got]).toEqual([true, ['mid']]);
    off.forEach((f) => f());
    expect(pickAt({ x: 0, y: 0, lng: 0, lat: 0 })).toBe(false);
  });
});

describe('topojson', () => {
  it('unwraps a ring that crosses 180 degrees', () => {
    const fc = topoFeatures({ transform: { scale: [1, 1], translate: [0, 0] }, arcs: [[[179, 0], [-358, 0], [358, 1], [0, -1]]], objects: { a: { geometries: [{ type: 'Polygon', arcs: [[0]] }] } } }, 'a');
    expect((fc.features[0].geometry as any).coordinates[0].map((p: number[]) => p[0])).toEqual([179, 181, 179, 179]);
  });
  it('decodes delta arcs, reversed ones too', () => {
    const fc = topoFeatures({ transform: { scale: [1, 1], translate: [10, 0] }, arcs: [[[0, 0], [1, 0], [0, 1]], [[0, 0], [1, 1]]], objects: { a: { geometries: [{ type: 'Polygon', arcs: [[0, -2]] }] } } }, 'a');
    expect((fc.features[0].geometry as any).coordinates).toEqual([[[10, 0], [11, 0], [11, 1], [10, 0]]]);
  });
});

it('sizes the outermost globe to three quarters of the smaller side', () => {
  for (const [w, h, lat] of [[1280, 800, 0], [500, 900, 50]]) {
    expect(2 * discRadius(sphereRadius(outerZoom(w, h, lat), lat), h)).toBeCloseTo(0.75 * Math.min(w, h), 6);
  }
});
