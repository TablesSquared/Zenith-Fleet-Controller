// [cheesecake] minimal TopoJSON polygon decoder for world-atlas
import type { FeatureCollection } from 'geojson';

type Ring = [number, number][];
export function topoFeatures(topo: any, name: string): FeatureCollection {
  const { scale: [sx, sy], translate: [tx, ty] } = topo.transform;
  const arcs: Ring[] = topo.arcs.map((arc: Ring) => {
    let x = 0, y = 0;
    return arc.map(([dx, dy]) => [(x += dx) * sx + tx, (y += dy) * sy + ty]);
  });
  // [cheesecake] negative index = that arc reversed; joined arcs share an end point
  const join = (ids: number[]) => ids.flatMap((i, n) => (i < 0 ? [...arcs[~i]].reverse() : arcs[i]).slice(n ? 1 : 0));
  // [cheesecake] unwrap rings crossing 180 deg, else a line spans the globe; Antarctica's polar edge stays
  const ring = (ids: number[]) => {
    let turn = 0;
    return join(ids).map(([x, y], n, all): [number, number] => {
      if (n && y > -80 && Math.abs(x - all[n - 1][0]) > 180) turn += x > all[n - 1][0] ? -360 : 360;
      return [x + turn, y];
    });
  };
  return {
    type: 'FeatureCollection',
    features: topo.objects[name].geometries.filter((g: any) => g.type === 'Polygon' || g.type === 'MultiPolygon').map((g: any) => ({
      type: 'Feature', properties: {},
      geometry: { type: g.type, coordinates: g.type === 'Polygon' ? g.arcs.map(ring) : g.arcs.map((p: number[][]) => p.map(ring)) },
    })),
  };
}
