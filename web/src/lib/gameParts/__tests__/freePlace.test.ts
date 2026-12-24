import { describe, expect, it } from 'vitest';
import { findPlace, floorHeight, isFloor, isInView, type Placed, type View } from '../freePlace';

const object = (position: Placed['position'], scale: Placed['scale'] = [1, 1, 1], rotation: Placed['rotation'] = [0, 0, 0], name = 'Box'): Placed =>
  ({ name, position, rotation, scale });
const ground = object([0, -0.25, 0], [20, 0.5, 20]);
// Where the editor's camera stands at first: at 5, 5, 5, looking at the middle.
const view: View = { yaw: Math.PI / 4, pitch: Math.asin(1 / Math.sqrt(3)), radius: 8.66, focus: [0, 0, 0], aspect: 1 };
const apart = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(a.x - b.x, a.z - b.z);

function fill(start: Placed[], count: number, wish = {}) {
  const objects = [...start];
  return Array.from({ length: count }, () => {
    const place = findPlace(objects, wish);
    objects.push(object([place.x, place.ground + 0.5, place.z]));
    return place;
  });
}

describe('floors', () => {
  it('are wide, flat and not too steep', () => {
    expect(isFloor(ground)).toBe(true);
    expect(isFloor(object([0, 0, 0], [5, 1, 5]))).toBe(true);
    expect(isFloor(object([0, 0, 0], [4, 0.5, 4], [20, 0, 0]))).toBe(true);
    expect(isFloor(object([0, 0, 0], [4, 0.5, 4], [80, 0, 0]))).toBe(false);
    expect(isFloor(object([0, 0, 0], [5, 5, 5]))).toBe(false);
    expect(isFloor(object([0, 0, 0], [10, 3, 0.5]))).toBe(false);
  });

  it('have their top where it can be seen', () => {
    expect(floorHeight(ground, 3, 3)).toBeCloseTo(0);
    expect(floorHeight(ground, 11, 0)).toBeNull();
    // A Plane has no thickness.
    expect(floorHeight(object([0, 2, 0], [5, 1, 5], [0, 0, 0], 'Plane 2'), 1, 1)).toBeCloseTo(2);
    // Turned around X by 30 degrees, a slope goes down where Z grows negative.
    const slope = object([0, 0, 0], [10, 0.0001, 10], [30, 0, 0]);
    expect(floorHeight(slope, 0, 2)).toBeCloseTo(-2 * Math.tan(Math.PI / 6));
    expect(floorHeight(slope, 0, 4.6)).toBeNull();
  });
});

describe('the view', () => {
  it('knows what the camera sees', () => {
    expect(isInView(view, [0, 0, 0])).toBe(true);
    expect(isInView(view, [2, 0, -1])).toBe(true);
    expect(isInView(view, [0, 9, 0])).toBe(false);
    // Behind the camera.
    expect(isInView(view, [9, 9, 9])).toBe(false);
    // Off to the side, but there in a wider view.
    expect(isInView(view, [3, 0, -3])).toBe(false);
    expect(isInView({ ...view, aspect: 2 }, [3, 0, -3])).toBe(true);
  });
});

describe('findPlace', () => {
  it('starts in the middle of the view and puts the first few beside each other, all in view', () => {
    const places = fill([ground], 5, { view });
    expect(places[0]).toMatchObject({ x: 0, z: 0, inView: true });
    expect(places.every(({ inView }) => inView)).toBe(true);
    for (const [index, place] of places.entries()) {
      for (const other of places.slice(index + 1)) expect(apart(place, other)).toBeGreaterThan(1.5);
    }
  });

  it.each([
    ['a small ground', object([10, 1, 10], [3, 0.5, 3])],
    ['a slope', object([0, 2, 0], [8, 0.5, 8], [25, 0, 0])],
  ])('stays on %s, however many there are', (_name, floor) => {
    for (const place of fill([floor], 12, { view })) {
      expect(floorHeight(floor, place.x, place.z)).toBeCloseTo(place.ground);
    }
  });

  it('follows the view to another part of the ground', () => {
    const place = findPlace([ground], { view: { ...view, focus: [7, 0, -6] } });
    expect(place).toMatchObject({ x: 7, z: -6, inView: true });
  });

  it('says when the ground is out of view', () => {
    expect(findPlace([object([50, 0, 50], [4, 0.5, 4])], { view })).toMatchObject({ inView: false });
  });

  it('keeps an enemy away from the player, as far as the ground allows', () => {
    const awayFrom = { position: [0, 1, 0] as const, distance: 5 };
    expect(apart(findPlace([ground, object([0, 1, 0])], { view: { ...view, aspect: 2 }, awayFrom }), { x: 0, z: 0 })).toBeGreaterThan(3);
    expect(apart(findPlace([ground, object([0, 1, 0])], { awayFrom }), { x: 0, z: 0 })).toBeGreaterThanOrEqual(5);
  });

  it('keeps clear of something large that is no floor', () => {
    const house = object([0, 2.5, 0], [5, 5, 5]);
    expect(apart(findPlace([ground, house], { view }), { x: 0, z: 0 })).toBeGreaterThan(3.5);
  });
});
