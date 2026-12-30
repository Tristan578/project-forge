/**
 * The brief store and its changes (idea.FR-1.OP-01, #10175): each one works,
 * is one step of undo, and refuses what the schema or the caller's old view of
 * the brief does not allow.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import type { StoreApi } from 'zustand';
import { createSliceStore } from '@/stores/slices/__tests__/sliceTestTemplate';
import { createBriefSlice, type BriefEditResult, type BriefSlice } from '../briefStore';
import { validateBrief, type GameBrief } from '../briefSchema';
import type { BriefList } from '../briefOps';
import winFixture from '../__fixtures__/idea-score3-v1-win.json';

const YARD = { sceneId: 'scene-yard' };
const NEW_SYSTEM = { category: 'audio', type: 'ambient', config: { volume: 0.5 }, priority: 'polish' };
const NEW_SCENE = { name: 'Gate', purpose: '', systems: [], entities: [], transitions: [] };
const NEW_ENTITY = { name: 'Wall', role: 'decoration', systems: [], appearance: 'primitive:cube' };
const NEW_ASSET = {
  type: 'sound', description: 'wind', styleDirective: '', priority: 'nice-to-have', fallback: 'builtin:wind',
};

/** `idea-score3-v1` with one open decision. Its ids and content are those of the fixture. */
const FIXTURE = validateBrief({
  ...winFixture,
  openDecisions: [{ id: 'dec-pace', path: 'feelDirective.pacing', question: 'How fast?', options: ['fast', 'slow'] }],
}).brief as GameBrief;

let store: StoreApi<BriefSlice>;
const s = () => store.getState();
const brief = () => s().brief as GameBrief;
const itemsOf = (list: BriefList): Array<{ id?: string | undefined }> =>
  typeof list === 'string' ? brief()[list] : brief().scenes.find(({ id }) => id === list.sceneId)!.entities;

beforeEach(() => {
  store = createSliceStore(createBriefSlice);
  s().replaceBrief(FIXTURE);
  store.setState({ past: [], future: [] });
});

type Case = [name: keyof BriefSlice, what: string, run: () => BriefEditResult | void, check: () => void];

const CASES: Case[] = [
  ['createBrief', 'an empty brief', () => s().createBrief(), () => {
    expect(brief()).toMatchObject({ title: 'Untitled game', scenes: [{ name: 'Main', entities: [] }] });
    expect(s().issues).toEqual([]);
  }],
  ['createBrief', 'from a design', () => s().createBrief({ ...winFixture, title: 'From AI' }), () =>
    expect(brief().title).toBe('From AI')],
  ['replaceBrief', 'the whole brief', () => s().replaceBrief({ ...winFixture, id: 'other' }), () =>
    expect(brief()).toMatchObject({ id: 'other' })],
  ['deleteBrief', 'the brief', () => s().deleteBrief(), () => expect(s().brief).toBeNull()],
  ['setFields', 'title and mode', () => s().setFields({ title: 'Dusk', completionMode: 'sandbox' }), () =>
    expect(brief()).toEqual({ ...FIXTURE, title: 'Dusk', completionMode: 'sandbox' })],
  ['setFeel', 'the mood', () => s().setFeel({ mood: 'tense' }), () =>
    expect(brief().feelDirective).toEqual({ ...FIXTURE.feelDirective, mood: 'tense' })],
  ...([
    ['systems', NEW_SYSTEM, 'sys-camera', { type: 'orbit' }],
    ['assetManifest', NEW_ASSET, 'asset-lantern', { description: 'brass' }],
    [YARD, NEW_ENTITY, 'ent-lantern', { name: 'Lamp' }],
  ] as Array<[BriefList, object, string, object]>).flatMap(([list, item, id, patch]): Case[] => {
    const name = typeof list === 'string' ? list : 'entities';
    return [
      ['addItem', name, () => s().addItem(list, item), () => {
        expect(itemsOf(list).at(-1)).toMatchObject({ ...item, id: expect.any(String) });
      }],
      ['updateItem', name, () => s().updateItem(list, id, { ...patch, id: 'mine' }), () =>
        expect(itemsOf(list)).toContainEqual(expect.objectContaining({ ...patch, id }))],
      ['removeItem', name, () => s().removeItem(list, id), () =>
        expect(itemsOf(list).map((item) => item.id)).not.toContain(id)],
    ];
  }),
  ['addItem', 'scenes', () => s().addItem('scenes', NEW_SCENE), () => expect(brief().scenes[1]!.name).toBe('Gate')],
  ['updateItem', 'scenes', () => s().updateItem('scenes', 'scene-yard', { name: 'Court' }), () =>
    expect(brief().scenes[0]).toMatchObject({ id: 'scene-yard', name: 'Court' })],
  ['moveItem', 'a system to the front', () => s().moveItem('systems', 'sys-camera', 0), () =>
    expect(brief().systems.map(({ id }) => id)).toEqual(['sys-camera', 'sys-movement', 'sys-input', 'sys-world'])],
  ['moveItem', 'an entity to the end', () => s().moveItem(YARD, 'ent-keeper', 2), () =>
    expect(itemsOf(YARD).map(({ id }) => id)).toEqual(['ent-lantern', 'ent-post', 'ent-keeper'])],
  ['setConstraint', 'a new one', () => s().setConstraint(2, undefined, 'No text'), () =>
    expect(brief().constraints).toEqual(['No enemies', 'One scene', 'No text'])],
  ['setConstraint', 'another text', () => s().setConstraint(0, 'No enemies', 'One enemy'), () =>
    expect(brief().constraints).toEqual(['One enemy', 'One scene'])],
  ['setConstraint', 'removal', () => s().setConstraint(0, 'No enemies', undefined), () =>
    expect(brief().constraints).toEqual(['One scene'])],
  ['resolveDecision', 'writes the option', () => s().resolveDecision('dec-pace', 'fast'), () => {
    expect(brief().feelDirective.pacing).toBe('fast');
    expect(brief().openDecisions).toEqual([]);
  }],
  ['setBudgets', 'a limit', () => s().setBudgets({ maxScenes: 1 }), () => expect(brief().budgets).toEqual({ tokenCeiling: 100, maxScenes: 1 })],
  ['setLocked', 'a part', () => s().setLocked('sys-camera', true), () => expect(brief()).toEqual({ ...FIXTURE, lockedIds: ['sys-camera'] })],
  ['dismissDecision', 'keeps the brief', () => s().dismissDecision('dec-pace'), () =>
    expect(brief()).toEqual({ ...FIXTURE, openDecisions: [] })],
];

/** What does not change a brief: going through the history, and opening and saving it. */
const NO_CHANGE = [
  'undo', 'redo', 'canUndo', 'canRedo', 'hydrate', 'serialize', 'editedSinceLoad', 'markSaved', 'discardUnreadable', 'whyNotReplace', 'recheck',
];

describe('each change (idea.FR-1.OP-01)', () => {
  it('has a case below', () => {
    const changes = Object.entries(s())
      .filter(([name, value]) => typeof value === 'function' && !NO_CHANGE.includes(name))
      .map(([name]) => name);
    expect(changes.length).toBeGreaterThan(0);
    expect([...new Set(CASES.map(([name]) => name))].sort()).toEqual(changes.sort());
  });

  it.each(CASES)('%s: %s, one undo and one redo', (_name, _what, run, check) => {
    const result = run();
    if (result) expect(result).toEqual({ ok: true, issues: s().issues });
    check();
    const after = s().brief;

    expect([s().canUndo(), s().canRedo()]).toEqual([true, false]);
    s().undo();
    expect(s().brief).toEqual(FIXTURE);
    expect(s().issues.map(({ code }) => code)).toEqual(['OPEN_DECISION']);
    expect([s().canUndo(), s().canRedo()]).toEqual([false, true]);
    s().redo();
    expect(s().brief).toEqual(after);
  });
});

describe('a refused change leaves the brief and the history alone', () => {
  it.each<[string, () => BriefEditResult, string, Array<string | number>]>([
    ['an unknown role', () => s().addItem(YARD, { ...NEW_ENTITY, role: 'boss' }), 'SCHEMA', ['scenes', 0, 'entities', 3, 'role']],
    ['a number that is not finite', () => s().updateItem('systems', 'sys-movement', { config: { speed: Infinity } }), 'SCHEMA', ['systems', 0, 'config', 'speed']],
    ['a title over the cap', () => s().setFields({ title: 'x'.repeat(201) }), 'LIMIT_EXCEEDED', ['title']],
    ['the last scene', () => s().removeItem('scenes', 'scene-yard'), 'SCHEMA', ['scenes']],
    ['a design that is not a brief', () => s().createBrief({ title: 'x' }), 'SCHEMA', ['id']],
    ['an item that is gone', () => s().updateItem('systems', 'sys-gone', {}), 'STALE_EDIT', ['systems']],
    ['an entity of a scene that is gone', () => s().addItem({ sceneId: 'gone' }, NEW_ENTITY), 'STALE_EDIT', ['scenes']],
    ['a constraint with another text', () => s().setConstraint(1, 'No enemies', 'x'), 'STALE_EDIT', ['constraints', 1]],
    ['an option that was not offered', () => s().resolveDecision('dec-pace', 'medium'), 'STALE_EDIT', ['openDecisions']],
  ])('%s', (_what, run, code, path) => {
    const before = s();
    const result = run();
    expect(result.ok).toBe(false);
    expect(result.issues).toContainEqual(expect.objectContaining({ code, path }));
    expect(s()).toBe(before);
  });

  it('a decision about a part that is gone', () => {
    s().replaceBrief({ ...FIXTURE, openDecisions: [{ id: 'd', path: 'systems.9.type', question: '?', options: ['fly'] }] });
    const before = s();
    expect(s().resolveDecision('d', 'fly').issues).toEqual([
      expect.objectContaining({ code: 'STALE_EDIT', path: ['systems', '9', 'type'] }),
    ]);
    expect(s()).toBe(before);
  });

  it('any change while there is no brief', () => {
    s().deleteBrief();
    expect(s().setFields({ title: 'x' })).toMatchObject({ ok: false, issues: [{ code: 'STALE_EDIT', path: [] }] });
  });
});

describe('the history and the problems', () => {
  it('keeps a change that breaks a rule between fields, and says so until it is put right', () => {
    s().dismissDecision('dec-pace');
    expect(s().addItem('scenes', { ...NEW_SCENE, name: 'Yard' }).ok).toBe(true);
    expect(s().issues.map(({ code }) => code)).toEqual(['DUPLICATE_SCENE_NAME']);
    s().updateItem('scenes', brief().scenes[1]!.id!, { name: 'Gate' });
    expect(s().issues).toEqual([]);
  });

  it('does not count a change that changes nothing', () => {
    expect(s().setFields({ title: FIXTURE.title }).ok).toBe(true);
    expect(s().canUndo()).toBe(false);
  });

  it('keeps the last 100 steps, and a new change ends redo', () => {
    for (let i = 0; i < 105; i += 1) s().setFields({ title: `v${i}` });
    expect(s().past).toHaveLength(100);
    s().undo();
    s().setFields({ title: 'other' });
    expect(s().canRedo()).toBe(false);
  });
});

/** mulberry32: a small generator with a seed, so that a failed sequence can be run again. */
function randomFrom(seed: number): (below: number) => number {
  let a = seed;
  return (below) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
}

describe('a correction by hand', () => {
  it('survives 100 random sequences of changes to other parts, and no item gets another id', () => {
    for (let seed = 1; seed <= 100; seed += 1) {
      const pick = randomFrom(seed);
      store = createSliceStore(createBriefSlice);
      s().replaceBrief(FIXTURE);
      s().updateItem('systems', 'sys-movement', { type: 'glide', config: { speed: 3 } });
      const corrected = brief().systems[0];

      for (let step = 0; step < 12; step += 1) {
        const list = (['systems', 'scenes', 'assetManifest', YARD] as BriefList[])[pick(4)]!;
        const others = itemsOf(list).filter(({ id }) => id !== 'sys-movement' && id !== 'scene-yard');
        const other = others[pick(Math.max(1, others.length))]?.id ?? 'none';
        const item = list === 'systems' ? NEW_SYSTEM
          : list === 'scenes' ? { ...NEW_SCENE, name: `Scene ${step}` }
            : list === 'assetManifest' ? NEW_ASSET : NEW_ENTITY;
        const ids = () => [
          ...brief().systems, ...brief().scenes, ...brief().scenes.flatMap(({ entities }) => entities), ...brief().assetManifest,
        ].map(({ id }) => id);
        const before = ids();
        const removes = pick(4) === 0;
        if (removes) s().removeItem(list, other);
        else {
          [
            () => s().addItem(list, item),
            () => s().updateItem(list, other, { priority: 'core', name: `Other ${step}` }),
            () => s().updateItem(list, other, { priority: 'secondary' }),
            () => s().moveItem(list, other, pick(5)),
            () => s().setFeel({ mood: `mood ${step}` }),
          ][pick(5)]!();
        }

        expect(ids().every(Boolean), `seed ${seed}`).toBe(true);
        expect(ids(), `seed ${seed}`).toEqual(expect.arrayContaining(before.filter((id) => !removes || id !== other)));
      }
      expect(brief().systems.find(({ id }) => id === 'sys-movement'), `seed ${seed}`).toEqual(corrected);
    }
  });
});

// idea.FR-1.OP-03 (#10185)
describe('the limits', () => {
  it.each([-1, NaN, Infinity, 1.5, '100'])('refuse %s, by hand and from the assistant, with the field', (value) => {
    const before = s().brief;
    for (const changes of [s(), s().ai]) {
      expect(changes.setBudgets({ tokenCeiling: value as number })).toMatchObject({
        ok: false, issues: [{ path: ['budgets', 'tokenCeiling'], message: expect.stringContaining('This must be a whole number, 0 or more.') as string }],
      });
    }
    expect(s().brief).toBe(before);
    expect(s().canUndo()).toBe(false);
  });

  it('of the author outlive a design of the assistant', () => {
    s().setBudgets({ maxScenes: 3 });
    const { budgets: _none, ...design } = winFixture;
    expect(s().ai.replaceBrief({ ...design, title: 'From AI' }).ok).toBe(true);
    expect(brief()).toMatchObject({ title: 'From AI', budgets: { tokenCeiling: 100, maxScenes: 3 } });
  });

  it('are among the issues, and are gone when the limit is', () => {
    expect(s().setBudgets({ maxSystems: 1 }).issues.map(({ code }) => code)).toEqual(['OPEN_DECISION', 'BUDGET_EXCEEDED']);
    s().setBudgets({ maxSystems: undefined });
    expect(s().issues.map(({ code }) => code)).toEqual(['OPEN_DECISION']);
  });
});

// The author's lock (#10183). `briefHandlers.test.tsx` tries every command of the assistant on it.
describe('a locked part', () => {
  it('is for the author to change, and is locked still', () => {
    s().setLocked('sys-camera', true);
    expect(s().updateItem('systems', 'sys-camera', { type: 'orbit' }).ok).toBe(true);
    expect(brief().lockedIds).toEqual(['sys-camera']);
    expect(s().setLocked('sys-camera', false).ok).toBe(true);
    expect(brief().lockedIds).toEqual([]);
    expect(s().setLocked('sys-gone', true)).toMatchObject({ ok: false, issues: [{ code: 'STALE_EDIT' }] });
  });

  it('cannot be locked or unlocked by the assistant', () => {
    expect(s().ai).not.toHaveProperty('setLocked');
  });

  it('stops the assistant from putting another brief in its place, which names what is locked', () => {
    expect(s().ai.whyNotReplace()).toBeNull();
    for (const id of ['sys-camera', 'scene-yard', 'ent-lantern', 'asset-lantern']) s().setLocked(id, true);
    const before = s().brief;
    expect(s().ai.whyNotReplace()).toContain('"follow", "Yard", "Lantern" and 1 more');
    expect(s().ai.replaceBrief({ ...winFixture, systems: [NEW_SYSTEM] })).toMatchObject({ ok: false, issues: [{ code: 'LOCKED' }] });
    expect(s().brief).toBe(before);
    expect(s().whyNotReplace()).toBeNull();
    expect(s().replaceBrief(winFixture).ok).toBe(true);
  });

  it('that the author removed stops nothing, and is locked again after Undo', () => {
    s().setLocked('ent-lantern', true);
    s().removeItem(YARD, 'ent-lantern');
    expect(s().ai.whyNotReplace()).toBeNull();
    s().undo();
    expect(s().ai.whyNotReplace()).toContain('"Lantern"');
  });
});
