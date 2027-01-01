type Point = readonly [number, number];

/** Twice the area of the triangle a, b, c: positive when it turns to the left. */
const turn = (a: Point, b: Point, c: Point) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

/**
 * Fills the points with triangles (Delaunay, after Bowyer and Watson), whatever their
 * order is. Returns three indices for each triangle, and none when all lie on one line.
 */
export function triangulate(points: readonly Point[]): number[] {
  const n = points.length;
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const size = Math.max(maxX - minX, maxY - minY);
  if (n < 3 || !(size > 0)) return [];

  // In units of its own size, inside one very large triangle that is taken away again.
  const all: Point[] = points.map((p) => [(p[0] - cx) / size, (p[1] - cy) / size]);
  all.push([-1e4, -1e4], [1e4, -1e4], [0, 1e4]);

  let triangles: [number, number, number][] = [[n, n + 1, n + 2]];
  const seen = new Set<string>();
  for (let i = 0; i < n; i += 1) {
    const key = points[i].join();
    if (seen.has(key)) continue;
    seen.add(key);

    // Take away the triangles whose circle holds the point, and join their outline to it.
    const outline = new Map<string, [number, number]>();
    triangles = triangles.filter(([a, b, c]) => {
      if (!inCircle(all[a], all[b], all[c], all[i])) return true;
      for (const [from, to] of [[a, b], [b, c], [c, a]] as [number, number][]) {
        if (!outline.delete(`${to},${from}`)) outline.set(`${from},${to}`, [from, to]);
      }
      return false;
    });
    for (const [from, to] of outline.values()) triangles.push([from, to, i]);
  }
  return triangles
    .filter(([a, b, c]) => a < n && b < n && c < n && turn(all[a], all[b], all[c]) > 1e-9)
    .flat();
}

function inCircle(a: Point, b: Point, c: Point, p: Point): boolean {
  const [ax, ay, bx, by, cx, cy] = [a[0] - p[0], a[1] - p[1], b[0] - p[0], b[1] - p[1], c[0] - p[0], c[1] - p[1]];
  const parts = [
    (ax * ax + ay * ay) * (bx * cy - cx * by),
    (bx * bx + by * by) * (cx * ay - ax * cy),
    (cx * cx + cy * cy) * (ax * by - bx * ay),
  ];
  // Measured against the parts, because in a mesh of many points the circles are very small.
  return parts[0] + parts[1] + parts[2] > 1e-12 * parts.reduce((sum, part) => sum + Math.abs(part), 0);
}
