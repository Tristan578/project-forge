import { describe, expect, it } from 'vitest';
import { triangulate } from '../triangulate';

type Point = [number, number];

const area = (a: Point, b: Point, c: Point) => ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;

/** The areas of the triangles, each of which must turn to the left. */
function areas(points: Point[]): number[] {
  const indices = triangulate(points);
  const result: number[] = [];
  for (let i = 0; i < indices.length; i += 3) {
    result.push(area(points[indices[i]], points[indices[i + 1]], points[indices[i + 2]]));
  }
  expect(result.every((it) => it > 0)).toBe(true);
  return result;
}
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

/** The area inside the convex outline (Andrew's monotone chain). */
function hullArea(points: Point[]): number {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const chain = (input: Point[]) => {
    const out: Point[] = [];
    for (const p of input) {
      while (out.length > 1 && area(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop();
      out.push(p);
    }
    return out.slice(0, -1);
  };
  const hull = [...chain(sorted), ...chain([...sorted].reverse())];
  return sum(hull.map((p, i) => area([0, 0], p, hull[(i + 1) % hull.length])));
}

/** A row of numbers that looks random and is the same in every run. */
function numbers(seed: number) {
  let state = seed;
  return () => (state = (state * 16807) % 2147483647) / 2147483647;
}

describe('triangulate', () => {
  it('should make two triangles from a square, in whatever order its corners come', () => {
    expect(areas([[0, 0], [1, 0], [1, 1], [0, 1]])).toEqual([0.5, 0.5]);
    expect(areas([[0, 0], [1, 1], [1, 0], [0, 1]])).toEqual([0.5, 0.5]);
  });

  it('should fill a strip of eight points for an arm without gaps or overlaps', () => {
    const strip = [0, 40, 80, 120].flatMap((x): Point[] => [[x, -10], [x, 10]]);
    const triangles = areas(strip);
    expect(triangles).toHaveLength(6);
    expect(sum(triangles)).toBeCloseTo(120 * 20);
  });

  it('should fill the outline of any points and use each of them', () => {
    for (let seed = 1; seed <= 60; seed += 1) {
      const next = numbers(seed);
      const scale = 10 ** ((seed % 7) - 3);
      const grid = seed % 2 === 0;
      const points = Array.from({ length: 3 + (seed % 40) }, (): Point => (
        grid ? [Math.floor(next() * 6) * scale, Math.floor(next() * 6) * scale] : [next() * scale, next() * scale]
      ));
      const whole = hullArea(points);
      expect(Math.abs(sum(areas(points)) - whole) / (whole || 1), `seed ${seed}`).toBeLessThan(1e-3);
      const used = new Set(triangulate(points).map((i) => points[i].join()));
      if (whole > 0) expect(used, `seed ${seed}`).toEqual(new Set(points.map((p) => p.join())));
    }
  });

  it.each([1, 2, 3])('should fill the outline of many points (%i)', (seed) => {
    const next = numbers(seed);
    const points = Array.from({ length: 1600 }, (): Point => [next(), next()]);
    expect(sum(areas(points))).toBeCloseTo(hullArea(points), 3);
  });

  it('should make none when there is nothing to fill', () => {
    expect(triangulate([])).toEqual([]);
    expect(triangulate([[0, 0], [1, 0]])).toEqual([]);
    expect(triangulate([[0, 0], [1, 1], [2, 2]])).toEqual([]);
    expect(triangulate([[3, 3], [3, 3], [3, 3]])).toEqual([]);
  });

  it('should take more points than a function takes arguments', () => {
    expect(triangulate(Array.from({ length: 1_000_000 }, (): Point => [3, 3]))).toEqual([]);
  });
});
