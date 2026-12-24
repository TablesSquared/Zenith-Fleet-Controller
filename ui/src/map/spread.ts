// [cheesecake] spread one clicked point into separate goals on a hex lattice
export interface Mover { id: string; x: number; y: number; r: number }

export function spreadGoals(tx: number, ty: number, robots: Mover[], wall: (x: number, y: number, r: number) => boolean): Map<string, [number, number]> {
  const out = new Map<string, [number, number]>();
  if (robots.length === 0) return out;
  if (robots.length === 1) return out.set(robots[0].id, [tx, ty]); // [cheesecake] one robot: exactly where clicked, warned in UI
  const r = Math.max(...robots.map((m) => m.r)), gap = 2.5 * r, rings = robots.length + 6;
  const all: [number, number, number][] = [];
  for (let i = -rings; i <= rings; i++) {
    for (let j = -rings; j <= rings; j++) {
      const dx = (i + j / 2) * gap, dy = j * gap * Math.sqrt(3) / 2;
      all.push([tx + dx, ty + dy, Math.hypot(dx, dy)]);
    }
  }
  all.sort((a, b) => a[2] - b[2]);
  const spots: [number, number, number][] = [];
  for (const p of all) if (spots.length < robots.length && !wall(p[0], p[1], r)) spots.push(p);
  for (const p of all) if (spots.length < robots.length && !spots.includes(p)) spots.push(p);
  const left = [...robots];
  for (const [x, y] of spots) { // [cheesecake] nearest robot takes each spot
    let best = 0;
    left.forEach((m, i) => { if (Math.hypot(m.x - x, m.y - y) < Math.hypot(left[best].x - x, left[best].y - y)) best = i; });
    out.set(left.splice(best, 1)[0].id, [x, y]);
  }
  return out;
}
