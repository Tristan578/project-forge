import { describe, expect, it } from 'vitest';
import type { TutorialAction } from '@/data/tutorials';
import { isActionDone, startingPoint, type TutorialFacts } from '../tutorialActions';

const start: TutorialFacts = {
  names: { a: 'Cube' }, selectedId: 'a', selectedName: 'Cube', position: [0, 0, 0], color: [1, 1, 1, 1],
  physicsOn: false, bodyType: null, script: 'old', playing: false, chatOpen: false, sentMessages: 2,
};

/** Follow a series of changes the way the overlay does, and say after which one the step was done. */
function doneAfter(action: TutorialAction, from: Partial<TutorialFacts>, ...changes: Partial<TutorialFacts>[]): number {
  let now = { ...start, ...from };
  let before = now;
  for (const [index, change] of [{}, ...changes].entries()) {
    now = { ...now, ...change };
    before = startingPoint(before, now);
    if (isActionDone(action, before, now)) return index;
  }
  return -1;
}

describe('isActionDone (#10729)', () => {
  it.each<[string, TutorialAction, Partial<TutorialFacts>, Partial<TutorialFacts>[], number]>([
    ['a cube is added', { type: 'entity-created', value: 'Cube' }, {}, [{ names: { a: 'Cube', b: 'Cube' } }], 1],
    ['another object is added than asked for', { type: 'entity-created', value: 'Plane' }, {}, [{ names: { a: 'Cube', b: 'Cube' } }], -1],
    ['an object is deleted', { type: 'entity-created', value: 'Cube' }, {}, [{ names: {} }], -1],
    ['something is selected already', { type: 'select-entity' }, {}, [], 0],
    ['nothing, then the wrong object, then the right one is selected', { type: 'select-entity', value: 'Sphere' }, { selectedId: null, selectedName: null },
      [{ selectedId: 'a', selectedName: 'Cube' }, { selectedId: 's', selectedName: 'Sphere (2)' }], 2],
    ['the object is moved', { type: 'transform-change' }, {}, [{ position: [0, 0, 0] }, { position: [0, 1, 0] }], 2],
    ['another object is selected, not moved', { type: 'transform-change' }, {},
      [{ selectedId: 'b', position: null }, { position: [5, 5, 5] }, { position: [5, 5, 5] }], -1],
    ['another object is selected and then moved', { type: 'transform-change' }, {}, [{ selectedId: 'b', position: [5, 5, 5] }, { position: [5, 6, 5] }], 2],
    ['the details of the object arrive after the step began', { type: 'transform-change' }, { position: null }, [{ position: [3, 0, 0] }], -1],
    ['the color changes', { type: 'material-change' }, {}, [{ color: [1, 0, 0, 1] }], 1],
    ['physics is on, with another body type', { type: 'physics-enabled', value: 'fixed' }, {}, [{ physicsOn: true, bodyType: 'dynamic' }, { bodyType: 'fixed' }], 2],
    ['a script is added', { type: 'script-added' }, { script: null }, [{ script: 'start' }], 1],
    ['a script is changed', { type: 'script-edit' }, {}, [{ script: 'new' }], 1],
    ['a script is removed', { type: 'script-edit' }, {}, [{ script: null }], -1],
    ['a script only just arrives', { type: 'script-edit' }, { script: null }, [{ script: 'start' }], -1],
    ['the chat opens', { type: 'chat-open' }, {}, [{ chatOpen: true }], 1],
    ['a message is sent', { type: 'chat-message' }, {}, [{ sentMessages: 3 }], 1],
    ['the game starts', { type: 'play-mode' }, {}, [{ playing: true }], 1],
    ['the game stops', { type: 'edit-mode' }, { playing: true }, [{ playing: false }], 1],
  ])('%s', (_name, action, from, changes, expected) => {
    expect(doneAfter(action, from, ...changes)).toBe(expected);
  });
});
