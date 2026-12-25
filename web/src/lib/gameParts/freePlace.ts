/**
 * Where a new object goes: on the ground, beside what is there, and where it can be seen
 * (#10674). Pure geometry. The callers ask the engine for the numbers.
 */
type Vec3 = readonly [number, number, number];

export interface Placed {
  name: string;
  position: Vec3;
  /** Degrees, in the engine's XYZ order. */
  rotation: Vec3;
  scale: Vec3;
}

/** The editor's camera. Angles in radians. */
export interface View {
  yaw: number;
  pitch: number;
  radius: number;
  focus: Vec3;
  /** Width of the view divided by its height. */
  aspect: number;
}

export interface Place {
  x: number;
  z: number;
  /** Height of the ground there. */
  ground: number;
  inView: boolean;
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 =>
  [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** The object's own three axes in the world. */
function axesOf(rotation: Vec3): [Vec3, Vec3, Vec3] {
  const [a, b, c] = rotation.map((degrees) => (degrees * Math.PI) / 180);
  const [ca, sa, cb, sb, cc, sc] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b), Math.cos(c), Math.sin(c)];
  return [
    [cb * cc, ca * sc + sa * sb * cc, sa * sc - ca * sb * cc],
    [-cb * sc, ca * cc - sa * sb * sc, sa * cc + ca * sb * sc],
    [sb, -sa * cb, ca * cb],
  ];
}

/** At least this wide and deep, and flat: something to stand on. */
const FLOOR_SIZE = 3;
/** Steeper than this and things would slide off, or stand in the slope. */
const LEAST_UP = 0.7;

export function isFloor({ scale, rotation }: Placed): boolean {
  const [width, height, depth] = scale.map(Math.abs);
  return Math.min(width, depth) >= FLOOR_SIZE && height <= Math.min(width, depth) / 3
    && axesOf(rotation)[1][1] >= LEAST_UP;
}

/** Height of a floor's top at a place, or null beside it. `margin` keeps away from the edge. */
export function floorHeight(floor: Placed, x: number, z: number, margin = 0): number | null {
  const [right, up, back] = axesOf(floor.rotation);
  const [width, height, depth] = floor.scale.map(Math.abs);
  // A Plane is flat, whatever its height says. The engine does not tell which object is one.
  const half = height === 1 && /^(plane|ground)/i.test(floor.name) ? 0 : height / 2;
  const top: Vec3 = [
    floor.position[0] + up[0] * half, floor.position[1] + up[1] * half, floor.position[2] + up[2] * half,
  ];
  const y = top[1] - (up[0] * (x - top[0]) + up[2] * (z - top[2])) / up[1];
  const offset = minus([x, y, z], top);
  const reach = (size: number) => size / 2 - Math.min(margin, size / 4);
  if (Math.abs(dot(offset, right)) > reach(width) || Math.abs(dot(offset, back)) > reach(depth)) return null;
  return y;
}

/** Half of the engine's 45 degree view, a little less so that nothing is cut at the edge. */
const EDGE = Math.tan(Math.PI / 8) * 0.8;

export function isInView(view: View, point: Vec3): boolean {
  const { yaw, pitch, radius, focus, aspect } = view;
  const back: Vec3 = [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
  const right: Vec3 = [Math.cos(yaw), 0, -Math.sin(yaw)];
  const up = cross(back, right);
  const from = minus(point, [focus[0] + back[0] * radius, focus[1] + back[1] * radius, focus[2] + back[2] * radius]);
  const depth = -dot(from, back);
  return depth > 0 && Math.abs(dot(from, up)) <= depth * EDGE && Math.abs(dot(from, right)) <= depth * EDGE * aspect;
}

const RINGS = [2.5, 4.5, 6.5, 8.5];
const PLACES_PER_RING = 8;
const GRID = [-0.4, -0.2, 0, 0.2, 0.4];

/** Candidates: around the middle of the view, then spread over every floor. */
function candidates([middleX, , middleZ]: Vec3, floors: readonly Placed[]): [number, number][] {
  const round = (value: number) => Math.round(value * 10) / 10;
  const places: [number, number][] = [[round(middleX), round(middleZ)]];
  for (const radius of RINGS) {
    for (let step = 0; step < PLACES_PER_RING; step += 1) {
      const angle = (step / PLACES_PER_RING) * Math.PI * 2;
      places.push([round(middleX + Math.cos(angle) * radius), round(middleZ + Math.sin(angle) * radius)]);
    }
  }
  for (const { position, rotation, scale } of floors) {
    const [right, , back] = axesOf(rotation);
    for (const across of GRID) {
      for (const along of GRID) {
        places.push([
          position[0] + right[0] * scale[0] * across + back[0] * scale[2] * along,
          position[2] + right[2] * scale[0] * across + back[2] * scale[2] * along,
        ]);
      }
    }
  }
  return places;
}

/** Free space between two objects, on top of the size of the one that is there. */
const GAP = 1.25;

export interface Wish {
  view?: View | undefined;
  /** Stay this far from a place, such as an enemy from the player. */
  awayFrom?: { position: Vec3; distance: number } | undefined;
}

/**
 * The best place among the candidates. What cannot be had is given up in this order: the
 * wished distance, the view, the space around. The ground is given up only if there is none.
 */
export function findPlace(objects: readonly Placed[], { view, awayFrom }: Wish = {}): Place {
  const floors = objects.filter(isFloor);
  const others = objects.filter((object) => !isFloor(object));
  let best: { place: Place; score: number } | null = null;
  for (const [x, z] of candidates(view?.focus ?? [0, 0, 0], floors)) {
    const heights = floors.map((floor) => floorHeight(floor, x, z, 0.5)).filter((height) => height !== null);
    if (floors.length > 0 && heights.length === 0) continue;
    const ground = heights.length > 0 ? Math.max(...heights) : 0;
    const inView = !view || isInView(view, [x, ground + 0.5, z]);
    const space = Math.min(GAP, ...others.map(({ position, scale }) =>
      Math.hypot(position[0] - x, position[2] - z) - Math.max(Math.abs(scale[0]), Math.abs(scale[2])) / 2));
    const distance = awayFrom
      ? Math.min(1, Math.hypot(awayFrom.position[0] - x, awayFrom.position[2] - z) / awayFrom.distance)
      : 1;
    // Each wish outweighs all that come after it. The first candidate wins a draw.
    const score = (space >= GAP ? 100 : space) + (inView ? 10 : 0) + distance * 5;
    if (!best || score > best.score + 1e-6) best = { place: { x, z, ground, inView }, score };
  }
  return best?.place ?? { x: 0, z: 0, ground: 0, inView: false };
}
