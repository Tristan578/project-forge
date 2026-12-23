import { describe, expect, it } from 'vitest';
import { createPlayTickFrames, type PlayTickDeltaPayload, type PlayTickEntityState } from '../playTickFrames';

const at = (x: number): PlayTickEntityState => ({ position: [x, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
const info = (name: string) => ({ name, type: 'Cube', colliderRadius: 0.5 });
const inputState = { pressed: { jump: true }, justPressed: {}, justReleased: {}, axes: {} };
const delta = (fields: object = {}) => ({ inputState, ...fields }) as PlayTickDeltaPayload;
const FIRST = delta({ changedEntities: { a: at(1), b: at(2) }, changedEntityInfos: { a: info('A'), b: info('B') } });

describe('createPlayTickFrames', () => {
  it('keeps what did not change, takes what did, and drops what is gone', () => {
    const frames = createPlayTickFrames();
    frames.merge(FIRST);
    expect(frames.merge(delta())).toEqual({ entities: { a: at(1), b: at(2) }, entityInfos: { a: info('A'), b: info('B') }, inputState });
    expect(frames.merge(delta({ changedEntities: { a: at(9) }, removedEntityIds: ['b'] })))
      .toEqual({ entities: { a: at(9) }, entityInfos: { a: info('A') }, inputState });
  });

  it('starts from nothing after a reset, and from only what a full frame lists', () => {
    const frames = createPlayTickFrames();
    frames.merge(FIRST);
    frames.reset();
    expect(frames.merge(delta({ changedEntities: { c: at(3) } })).entities).toEqual({ c: at(3) });
    frames.replace({ entities: { d: at(4) } });
    expect(frames.merge(delta())).toMatchObject({ entities: { d: at(4) }, entityInfos: {} });
  });

  it('does not rewrite a frame that was handed out', () => {
    const frames = createPlayTickFrames();
    const first = frames.merge(FIRST);
    frames.merge(delta({ changedEntities: { a: at(9) }, removedEntityIds: ['b'] }));
    expect(Object.keys(first.entities)).toEqual(['a', 'b']);
    expect(first.entities.a).toEqual(at(1));
  });

  it('keeps two games apart', () => {
    const [one, two] = [createPlayTickFrames(), createPlayTickFrames()];
    one.merge(FIRST);
    expect(two.merge(delta()).entities).toEqual({});
  });

  it('takes an entity named __proto__ as an ordinary one', () => {
    const { entities } = createPlayTickFrames().merge(delta({ changedEntities: JSON.parse('{"__proto__":{"position":[7,0,0]}}') }));
    expect(Object.keys(entities)).toEqual(['__proto__']);
    expect(({} as { position?: unknown }).position).toBeUndefined();
  });
});
