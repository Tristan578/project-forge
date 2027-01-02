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

type Case = [name: keyof BriefSlice, what: string, run: () => BriefEditResult, check: () => void];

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
  ['dismissDecision', 'keeps the brief', () => s().dismissDecision('dec-pace'), () =>
    expect(brief()).toEqual({ ...FIXTURE, openDecisions: [] })],
];

describe('each change (idea.FR-1.OP-01)', () => {
  it('has a case below', () => {
    const changes = Object.entries(s())
      .filter(([name, value]) => typeof value === 'function' && !['undo', 'redo', 'canUndo', 'canRedo'].includes(name))
      .map(([name]) => name);
    expect(changes.length).toBeGreaterThan(0);
    expect([...new Set(CASES.map(([name]) => name))].sort()).toEqual(changes.sort());
  });

  it.each(CASES)('%s: %s, one undo and one redo', (_name, _what, run, check) => {
    const result = run();
    expect(result).toEqual({ ok: true, issues: s().issues });
    check();
    const after = s().brief;

    expect([s().canUndo(), s().canRedo()]).toEqual([true, false]);
    expect(s().undo()).toEqual({ ok: true, issues: s().issues });
    expect(s().brief).toEqual(FIXTURE);
    expect(s().issues.map(({ code }) => code)).toEqual(['OPEN_DECISION']);
    expect([s().canUndo(), s().canRedo()]).toEqual([false, true]);
    expect(s().redo()).toEqual({ ok: true, issues: s().issues });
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

describe('open decisions stay with their original target (idea.FR-1.OP-01)', () => {
  const decision = (path: string, option: string) => ({ id: 'pending', path, question: 'Choose?', options: [option] });

  it('follows the same system through a reorder and undo/redo', () => {
    s().replaceBrief({ ...FIXTURE, openDecisions: [decision('systems.0.type', 'run')] });
    s().moveItem('systems', 'sys-camera', 0);
    const moved = brief();
    expect(moved.openDecisions?.[0]?.path).toBe('systems.1.type');
    expect(s().resolveDecision('pending', 'run').ok).toBe(true);
    expect(brief().systems.find(item => item.id === 'sys-movement')?.type).toBe('run');
    expect(brief().systems.find(item => item.id === 'sys-camera')?.type).toBe('follow');
    const resolved = brief();
    s().undo(); expect(brief()).toEqual(moved);
    s().redo(); expect(brief()).toEqual(resolved);
  });

  it('refuses a removed target rather than overwriting the item now at that index', () => {
    s().replaceBrief({ ...FIXTURE, openDecisions: [decision('systems.0.type', 'run')] });
    s().removeItem('systems', 'sys-movement');
    const before = s();
    expect(s().resolveDecision('pending', 'run')).toMatchObject({ ok: false, issues: [{ code: 'STALE_EDIT' }] });
    expect(s()).toBe(before);
    expect(s().dismissDecision('pending').ok).toBe(true);
  });

  it('follows a nested entity through both scene and entity reorder', () => {
    s().replaceBrief({ ...FIXTURE, scenes: [...FIXTURE.scenes, { ...NEW_SCENE, id: 'scene-gate' }],
      openDecisions: [decision('scenes.0.entities.1.name', 'NewLamp')] });
    s().moveItem('scenes', 'scene-yard', 1);
    s().moveItem(YARD, 'ent-lantern', 0);
    expect(brief().openDecisions?.[0]?.path).toBe('scenes.1.entities.0.name');
    expect(s().resolveDecision('pending', 'NewLamp').ok).toBe(true);
    expect(brief().scenes[1]?.entities[0]).toMatchObject({ id: 'ent-lantern', name: 'NewLamp' });
    expect(brief().scenes[1]?.entities[1]?.name).toBe('Keeper');
  });

  it('also follows an entity when a whole scene patch reorders its entities', () => {
    s().replaceBrief({ ...FIXTURE, openDecisions: [decision('scenes.0.entities.1.name', 'NewLamp')] });
    const entities = brief().scenes[0]!.entities;
    s().updateItem('scenes', 'scene-yard', { entities: [entities[1], entities[0], entities[2]] });
    expect(brief().openDecisions?.[0]?.path).toBe('scenes.0.entities.0.name');
    expect(s().resolveDecision('pending', 'NewLamp').ok).toBe(true);
    expect(brief().scenes[0]?.entities[0]).toMatchObject({ id: 'ent-lantern', name: 'NewLamp' });
    expect(brief().scenes[0]?.entities[1]?.name).toBe('Keeper');
  });

  it.each(['id', 'systems.0.id', 'scenes.0.id', 'scenes.0.entities.0.id', 'assetManifest.0.id'])('refuses a decision that renames an existing identity at %s', path => {
    s().replaceBrief({ ...FIXTURE, openDecisions: [decision(path, 'other-id')] });
    const before = s();
    expect(s().resolveDecision('pending', 'other-id')).toMatchObject({ ok: false, issues: [{ code: 'STALE_EDIT' }] });
    expect(s()).toBe(before);
  });

  it('keeps an absent or removed decision target stale even after a new item is added', () => {
    s().replaceBrief({ ...FIXTURE, openDecisions: [decision('systems.4.type', 'run')] });
    s().addItem('systems', NEW_SYSTEM);
    const before = s();
    expect(s().resolveDecision('pending', 'run')).toMatchObject({ ok: false, issues: [{ code: 'STALE_EDIT' }] });
    expect(s()).toBe(before);
    s().replaceBrief({ ...FIXTURE, openDecisions: [decision('systems.0.type', 'run')] });
    s().removeItem('systems', 'sys-movement');
    s().addItem('systems', NEW_SYSTEM);
    const removed = s();
    expect(s().resolveDecision('pending', 'run')).toMatchObject({ ok: false, issues: [{ code: 'STALE_EDIT' }] });
    expect(s()).toBe(removed);
  });

  it('refuses an ambiguous scene or decision id without touching the brief', () => {
    s().replaceBrief({ ...FIXTURE, scenes: [...FIXTURE.scenes, { ...NEW_SCENE, id: 'scene-yard' }] });
    const ambiguousScene = s();
    expect(s().addItem(YARD, NEW_ENTITY)).toMatchObject({ ok: false, issues: [{ code: 'STALE_EDIT' }] });
    expect(s()).toBe(ambiguousScene);
    s().replaceBrief({ ...FIXTURE, openDecisions: [decision('title', 'A'), decision('description', 'A')] });
    const ambiguousDecision = s();
    expect(s().resolveDecision('pending', 'A')).toMatchObject({ ok: false, issues: [{ code: 'STALE_EDIT' }] });
    expect(s()).toBe(ambiguousDecision);
  });

  it('does not allow a decision to edit another decision but permits an ordinary config id field', () => {
    s().replaceBrief({ ...FIXTURE, openDecisions: [decision('openDecisions.0.id', 'other'),
      { ...decision('systems.0.config.id', 'preset'), id: 'custom-config' }] });
    const before = s();
    expect(s().resolveDecision('pending', 'other')).toMatchObject({ ok: false, issues: [{ code: 'STALE_EDIT' }] });
    expect(s()).toBe(before);
    expect(s().resolveDecision('custom-config', 'preset').ok).toBe(true);
    expect(brief().systems[0]).toMatchObject({ id: 'sys-movement', config: { id: 'preset' } });
  });

  it('keeps a decision on the same constraint when an earlier constraint is removed', () => {
    s().replaceBrief({ ...FIXTURE, openDecisions: [decision('constraints.1', 'Two scenes')] });
    s().setConstraint(0, 'No enemies', undefined);
    expect(brief().openDecisions?.[0]?.path).toBe('constraints.0');
    expect(s().resolveDecision('pending', 'Two scenes').ok).toBe(true);
    expect(brief().constraints).toEqual(['Two scenes']);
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

      let successful = 0;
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
        const patch = list === 'systems' ? { priority: 'core', type: `Other ${step}` }
          : list === 'assetManifest' ? { description: `Other ${step}` } : { name: `Other ${step}` };
        const secondPatch = list === 'systems' ? { priority: 'secondary' }
          : list === 'assetManifest' ? { styleDirective: `Other ${step}` }
            : list === 'scenes' ? { purpose: `Other ${step}` } : { appearance: 'primitive:sphere' };
        const historyBefore = s().past.length;
        const result = removes ? s().removeItem(list, other) : [
          () => s().addItem(list, item),
          () => s().updateItem(list, other, patch),
          () => s().updateItem(list, other, secondPatch),
          () => s().moveItem(list, other, pick(5)),
          () => s().setFeel({ mood: `mood ${step}` }),
        ][pick(5)]!();
        if (result.ok && s().past.length > historyBefore) successful++;

        expect(ids().every(Boolean), `seed ${seed}`).toBe(true);
        expect(ids(), `seed ${seed}`).toEqual(expect.arrayContaining(before.filter((id) => !removes || id !== other)));
      }
      expect(successful, `seed ${seed} real edits`).toBeGreaterThanOrEqual(3);
      expect(brief().systems.find(({ id }) => id === 'sys-movement'), `seed ${seed}`).toEqual(corrected);
    }
  });
});

describe('R2 decision target and mutation contract', () => {
  const pending = (path: string, option: string) => ({ id: 'pending', path, question: '?', options: [option] });
  const refuse = (option: string) => {
    const before = s();
    expect(s().resolveDecision('pending', option)).toMatchObject({ ok: false, issues: [{ code: 'STALE_EDIT' }] });
    expect(s()).toBe(before);
    expect(s().dismissDecision('pending').ok).toBe(true);
    expect(s().undo().ok).toBe(true);
    expect(s().brief).toEqual(before.brief);
  };
  it('stales reordered idless transitions, with undo restoring the decision', () => {
    const A = { to: 'Yard', trigger: 'A' }, B = { to: 'Yard', trigger: 'B' };
    s().replaceBrief({ ...FIXTURE, scenes: [{ ...FIXTURE.scenes[0], transitions: [A, B] }], openDecisions: [pending('scenes.0.transitions.0.trigger', 'new')] });
    expect(s().updateItem('scenes', 'scene-yard', { transitions: [B, A] }).ok).toBe(true);
    refuse('new');
  });
  it('stales nested config arrays instead of retargeting', () => {
    s().replaceBrief({ ...FIXTURE, systems: [{ ...FIXTURE.systems[0], config: { choices: [{ label: 'A' }, { label: 'B' }] } }, ...FIXTURE.systems.slice(1)], openDecisions: [pending('systems.0.config.choices.0.label', 'new')] });
    expect(s().updateItem('systems', 'sys-movement', { config: { choices: [{ label: 'B' }, { label: 'A' }] } }).ok).toBe(true);
    refuse('new');
  });
  it('stales changed referenceGames', () => {
    s().replaceBrief({ ...FIXTURE, feelDirective: { ...FIXTURE.feelDirective, referenceGames: ['A', 'B'] }, openDecisions: [pending('feelDirective.referenceGames.0', 'new')] });
    expect(s().setFeel({ referenceGames: ['B', 'A'] }).ok).toBe(true);
    refuse('new');
  });
  it('stales changed dependsOn', () => {
    s().replaceBrief({ ...FIXTURE, systems: [{ ...FIXTURE.systems[0], dependsOn: ['camera', 'input'] }, ...FIXTURE.systems.slice(1)], openDecisions: [pending('systems.0.dependsOn.0', 'world')] });
    expect(s().updateItem('systems', 'sys-movement', { dependsOn: ['input', 'camera'] }).ok).toBe(true);
    refuse('world');
  });
  it('stales changed entity systems while retaining stable entity identity', () => {
    const es = FIXTURE.scenes[0]!.entities;
    s().replaceBrief({ ...FIXTURE, scenes: [{ ...FIXTURE.scenes[0], entities: [{ ...es[0], systems: ['camera', 'input'] }, ...es.slice(1)] }], openDecisions: [pending('scenes.0.entities.0.systems.0', 'world')] });
    const entities = brief().scenes[0]!.entities;
    expect(s().updateItem('scenes', 'scene-yard', { entities: [entities[1], { ...entities[0], systems: ['input', 'camera'] }, entities[2]] }).ok).toBe(true);
    refuse('world');
  });
  it('refuses a globally ambiguous target identity', () => {
    s().replaceBrief({ ...FIXTURE, assetManifest: [{ ...FIXTURE.assetManifest[0], id: 'sys-movement' }], openDecisions: [pending('systems.0.type', 'new')] });
    expect(s().issues.some(i => i.code === 'DUPLICATE_ITEM_ID')).toBe(true);
    refuse('new');
  });
  it('rejects typed extra root keys and invalid selector without state change', () => {
    const before = s();
    const fields = { title: 'new', id: 'bad', systems: [] };
    expect(s().setFields(fields)).toMatchObject({ ok: false, issues: [{ code: 'STALE_EDIT' }] });
    expect(s().addItem('constraints' as BriefList, NEW_SYSTEM)).toMatchObject({ ok: false, issues: [{ code: 'STALE_EDIT' }] });
    expect(s()).toBe(before);
  });
  it('returns explicit results for null/no-op and rejects invalid history', () => {
    expect(s().undo()).toEqual({ ok: true, issues: s().issues });
    expect(s().redo()).toEqual({ ok: true, issues: s().issues });
    expect(s().deleteBrief()).toEqual({ ok: true, issues: [] });
    expect(s().deleteBrief()).toEqual({ ok: true, issues: [] });
    expect(s().undo().ok).toBe(true);
    expect(s().redo().ok).toBe(true);
    store.setState({ past: [{ title: 'invalid' } as GameBrief] });
    const before = s();
    expect(s().undo().ok).toBe(false);
    expect(s()).toBe(before);
  });
  it('refuses missing resolve option rather than dismissing', () => {
    const before = s();
    expect(s().resolveDecision('dec-pace', undefined as unknown as string).ok).toBe(false);
    expect(s()).toBe(before);
  });
  it('preserves unchanged idless arrays during unrelated updates', () => {
    s().replaceBrief({ ...FIXTURE, feelDirective: { ...FIXTURE.feelDirective, referenceGames: ['A', 'B'] }, openDecisions: [pending('feelDirective.referenceGames.0', 'new')] });
    expect(s().setFeel({ mood: 'scary' }).ok).toBe(true);
    expect(s().resolveDecision('pending', 'new').ok).toBe(true);
    expect(brief().feelDirective.referenceGames).toEqual(['new', 'B']);
  });
  it('stales removed entity identity even when same position contains another ID', () => {
    s().replaceBrief({ ...FIXTURE, openDecisions: [pending('scenes.0.entities.0.name', 'new')] });
    const entities = brief().scenes[0]!.entities;
    expect(s().updateItem('scenes', 'scene-yard', { entities: [{ ...entities[0], id: 'replacement' }, ...entities.slice(1)] }).ok).toBe(true);
    refuse('new');
  });
  it('keeps stale config target invalid if its old index later reappears', () => {
    s().replaceBrief({ ...FIXTURE, systems: [{ ...FIXTURE.systems[0], config: { choices: ['A', 'B'] } }, ...FIXTURE.systems.slice(1)], openDecisions: [pending('systems.0.config.choices.0', 'new')] });
    expect(s().updateItem('systems', 'sys-movement', { config: {} }).ok).toBe(true);
    expect(s().updateItem('systems', 'sys-movement', { config: { choices: ['replacement'] } }).ok).toBe(true);
    refuse('new');
  });
  it.each(['scenes.0.name', 'scenes.0.entities.0.name', 'assetManifest.0.description'])('refuses ambiguous referenced id at %s', path => {
    const id = path.includes('entities') ? 'ent-keeper' : path.startsWith('scenes') ? 'scene-yard' : 'asset-lantern';
    s().replaceBrief({ ...FIXTURE, systems: [{ ...FIXTURE.systems[0], id }, ...FIXTURE.systems.slice(1)], openDecisions: [pending(path, 'new')] });
    expect(s().issues.some(i => i.code === 'DUPLICATE_ITEM_ID')).toBe(true);
    refuse('new');
  });
  it('refuses invalid restored future without changing history', () => {
    store.setState({ future: [{ title: 'invalid' } as GameBrief] });
    const before = s();
    expect(s().redo().ok).toBe(false);
    expect(s()).toBe(before);
  });

});

describe('R3 invalid runtime nested config patches', () => {
  it.each(['bigint', 'cycle'] as const)('refuses a %s array before remapping an open decision', kind => {
    const original = { choices: [{ label: 'A' }, { label: 'B' }] };
    const openDecisions = [{ id: 'pending', path: 'systems.0.config.choices.0.label', question: '?', options: ['new'] }];
    expect(s().replaceBrief({ ...FIXTURE, systems: [{ ...FIXTURE.systems[0], config: original }, ...FIXTURE.systems.slice(1)], openDecisions }).ok).toBe(true);
    // Retain a real redo step and at least one earlier undo step. A refused
    // patch cannot clear either history or mint/change any identity.
    expect(s().setFields({ title: 'Temporary' }).ok).toBe(true);
    expect(s().undo().ok).toBe(true);
    const before = s();
    expect(before.past.length).toBeGreaterThan(0);
    expect(before.future.length).toBeGreaterThan(0);
    const cyclic: unknown[] = [];
    cyclic.push(cyclic);
    const choices = kind === 'bigint' ? [BigInt(1)] : cyclic;
    let result: BriefEditResult | undefined;
    try { result = s().updateItem('systems', 'sys-movement', { config: { choices } }); }
    finally {
      expect(s()).toBe(before);
      expect(s().past).toBe(before.past);
      expect(s().future).toBe(before.future);
    }
    expect(result).toMatchObject({ ok: false, issues: [expect.objectContaining({
      code: 'SCHEMA', severity: 'error',
      path: ['systems', 0, 'config', 'choices', 0],
    })] });
    expect(result?.issues[0]?.message).toContain(kind === 'bigint' ? 'BigInt' : 'cyclic');
    expect(s().issues).toBe(before.issues);
    expect(s().brief).toBe(before.brief);
    expect(s().brief?.openDecisions).toEqual(openDecisions);
    expect(s().redo().ok).toBe(true);
    expect(s().brief?.title).toBe('Temporary');
    expect(s().resolveDecision('pending', 'new').ok).toBe(true);
    expect(s().brief?.systems[0]?.config).toEqual({ choices: [{ label: 'new' }, { label: 'B' }] });
  });
  it('accepts repeated acyclic JSON references and still remaps valid decisions', () => {
    const shared = { label: 'A' };
    expect(s().replaceBrief({ ...FIXTURE, systems: [{ ...FIXTURE.systems[0], config: { choices: [shared, shared] } }, ...FIXTURE.systems.slice(1)],
      openDecisions: [{ id: 'pending', path: 'systems.0.config.choices.0.label', question: '?', options: ['new'] }],
    }).ok).toBe(true);
    expect(s().updateItem('systems', 'sys-movement', { config: { choices: [shared, shared] } }).ok).toBe(true);
    expect(s().resolveDecision('pending', 'new').ok).toBe(true);
    expect(s().brief?.systems[0]?.config).toEqual({ choices: [{ label: 'new' }, { label: 'A' }] });
  });

  it('refuses an invalid feel array before comparing it and keeps the decision', () => {
    expect(s().replaceBrief({ ...FIXTURE, feelDirective: { ...FIXTURE.feelDirective, referenceGames: ['A', 'B'] },
      openDecisions: [{ id: 'pending', path: 'feelDirective.referenceGames.0', question: '?', options: ['new'] }],
    }).ok).toBe(true);
    const before = s();
    expect(s().setFeel({ referenceGames: [BigInt(1)] as unknown as string[] })).toMatchObject({
      ok: false, issues: [expect.objectContaining({ code: 'SCHEMA', path: ['feelDirective', 'referenceGames', 0] })],
    });
    expect(s()).toBe(before);
    expect(s().resolveDecision('pending', 'new').ok).toBe(true);
    expect(s().brief?.feelDirective.referenceGames).toEqual(['new', 'B']);
  });

});
