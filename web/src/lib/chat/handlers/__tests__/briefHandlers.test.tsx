/** @vitest-environment jsdom */
/** The assistant's changes to the game brief (idea.FR-1.OP-01, #10182), through the executor and the real store. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import manifest from '@/data/commands.json';
import { GameBriefPanel } from '@/components/editor/GameBriefPanel';
import { BEHAVIOR_VOCAB } from '@/lib/game-creation/behaviorVocabulary';
import winFixture from '@/lib/game-creation/__fixtures__/idea-score3-v1-win.json';
import { applyBriefToSceneData, openBrief } from '@/lib/game-creation/briefSceneData';
import { validateBrief, type GameBrief } from '@/lib/game-creation/briefSchema';
import { useBriefStore } from '@/lib/game-creation/briefStore';
import { ENTITY_ROLES, zSystemCategory, type TokenEstimate } from '@/lib/game-creation/types';
import { COMPLETION_MODES, validateCompletionMode } from '@/lib/playMode/completionMode';
import { sceneFixture } from '@/lib/scenes/__tests__/sceneFixture';
import { setSceneDispatcher } from '@/stores/slices/sceneSlice';
import { useEditorStore } from '@/stores/editorStore';
import { cleanup, fireEvent, render, screen } from '@/test/utils/componentTestUtils';
import { executeToolCall } from '../../executor';
import { getChatTools } from '../../tools';

const s = () => useBriefStore.getState();
const brief = () => s().brief as GameBrief;
const run = (name: string, args: Record<string, unknown> = {}) => executeToolCall(name, args, useEditorStore.getState());
/** Runs a call that has to work, and answers with the id. */
const id = async (name: string, args: Record<string, unknown>) => {
  const { success, error, result } = await run(name, args);
  expect(error).toBeUndefined();
  expect(success).toBe(true);
  return (result as { id: string }).id;
};
const withoutIds = (value: unknown) => JSON.parse(JSON.stringify(value), (key, item: unknown) => (key === 'id' ? undefined : item)) as unknown;

interface Parameters { properties: Record<string, { enum?: unknown[] }> }
const commands = (manifest as unknown as { commands: Array<{ name: string; category: string; parameters: Parameters }> })
  .commands.filter(({ name }) => name.startsWith('brief_'));
const parameter = (command: string, name: string) => commands.find((c) => c.name === command)!.parameters.properties[name];

beforeEach(() => s().hydrate(undefined));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setSceneDispatcher(null as never);
});

/** A command on something that is locked: a system, an entity of a locked scene, or an asset. Each must be refused. */
const ON_A_LOCKED_PART: Record<string, Record<string, unknown>> = {
  brief_create: { title: 'Other' },
  brief_delete: {},
  brief_upsert_system: { id: 'sys-movement', type: 'run' },
  brief_remove_system: { id: 'sys-movement' },
  brief_upsert_scene: { id: 'scene-yard', name: 'Court' },
  brief_remove_scene: { id: 'scene-yard' },
  brief_upsert_entity: { sceneId: 'scene-yard', id: 'ent-lantern', name: 'Lamp' },
  brief_remove_entity: { sceneId: 'scene-yard', id: 'ent-lantern' },
  brief_upsert_asset: { id: 'asset-lantern', description: 'brass' },
  brief_remove_asset: { id: 'asset-lantern' },
  // The question is about the type of the locked system.
  brief_resolve_decision: { id: 'd1', option: 'run' },
};
/** What only changes parts that have no lock. */
const ON_NO_PART: Record<string, Record<string, unknown>> = {
  brief_set_fields: { title: 'Other' },
  brief_set_constraints: { index: 0, expected: winFixture.constraints[0], text: 'Other' },
  brief_set_budgets: { maxScenes: 9 },
};
/** One system and one scene more, because the last one cannot be removed anyway. */
const LOCKED = {
  ...winFixture,
  systems: [...winFixture.systems, { ...winFixture.systems[3], id: 'sys-more' }],
  scenes: [...winFixture.scenes, { ...winFixture.scenes[0], id: 'scene-more', name: 'More', entities: [] }],
  openDecisions: [{ id: 'd1', path: 'systems.0.type', question: 'How?', options: ['walk', 'run'] }],
  lockedIds: ['sys-movement', 'scene-yard', 'asset-lantern'],
};

describe('the locks of the author (#10183)', () => {
  const changing = commands.filter(({ category }) => category === 'design').map(({ name }) => name);

  it('are tried with every command that changes the brief', () => {
    expect(changing).not.toEqual([]);
    expect([...Object.keys(ON_A_LOCKED_PART), ...Object.keys(ON_NO_PART)].sort()).toEqual(changing.sort());
  });

  it.each(Object.entries(ON_A_LOCKED_PART))('refuse %s', async (name, args) => {
    s().hydrate(LOCKED);
    const { brief: before, past } = s();
    const answer = await run(name, args);
    expect(answer.success).toBe(false);
    // `brief_create` never replaces a brief, locked or not.
    if (name !== 'brief_create') {
      expect(answer).toMatchObject({ result: { issues: [{ code: 'LOCKED' }] } });
      expect(answer.error).toMatch(/"(walk|Yard|A small iron lantern with a single glass pane)" is locked by the creator/);
    }
    expect(s().brief).toBe(before);
    expect(s().past).toBe(past);

    // It is the lock that refuses it, and nothing else.
    if (name === 'brief_create') return;
    s().hydrate({ ...LOCKED, lockedIds: [] });
    expect((await run(name, args)).success).toBe(true);
  });

  it.each(Object.entries(ON_NO_PART))('do not stop %s', async (name, args) => {
    s().hydrate(LOCKED);
    expect((await run(name, args)).success).toBe(true);
    expect(brief()).toMatchObject({ systems: LOCKED.systems, scenes: LOCKED.scenes, assetManifest: LOCKED.assetManifest, lockedIds: LOCKED.lockedIds });
  });

  it('keep a locked scene from getting an entity, and a scene with a locked entity from being removed', async () => {
    s().hydrate({ ...LOCKED, lockedIds: ['scene-yard'] });
    expect((await run('brief_upsert_entity', { sceneId: 'scene-yard', name: 'Cat', role: 'npc' })).success).toBe(false);
    s().hydrate({ ...LOCKED, lockedIds: ['ent-lantern'] });
    expect((await run('brief_remove_scene', { id: 'scene-yard' })).error).toContain('"Lantern" is locked');
    expect((await run('brief_upsert_entity', { sceneId: 'scene-yard', name: 'Cat', role: 'npc' })).success).toBe(true);
  });

  // The file is a whole other brief. It could also have the same parts without their locks.
  it.each([undefined, 'incoming'])('keep a scene file that the assistant opens from replacing the brief (menus: %s)', async (menus) => {
    setSceneDispatcher(() => ({ success: true }));
    const { lockedIds: _locks, ...unlocked } = LOCKED;
    const open = () => run('load_scene', { json: JSON.stringify({ ...sceneFixture('File'), gameBrief: { ...unlocked, title: 'From the file' } }), ...(menus ? { menus } : {}) });
    s().hydrate(LOCKED);
    const { brief: before, past } = s();
    // The scene is opened, and the brief stays.
    expect((await open()).success).toBe(true);
    expect(s().brief).toBe(before);
    expect(s().past).toBe(past);

    s().hydrate({ ...LOCKED, lockedIds: [] });
    await open();
    expect(brief().title).toBe('From the file');
    s().undo();
    expect(brief().title).toBe(LOCKED.title);
  });

  it('keep a correction beside a change of the assistant, over a save, and both stay open to the author', async () => {
    s().hydrate(winFixture);
    s().updateItem('systems', 'sys-movement', { type: 'stroll' });
    s().setLocked('sys-movement', true);
    expect((await run('brief_upsert_system', { id: 'sys-camera', type: 'orbit' })).success).toBe(true);
    expect((await run('brief_upsert_system', { id: 'sys-movement', type: 'teleport' })).success).toBe(false);

    const file = JSON.stringify(applyBriefToSceneData({}, s().serialize()));
    s().hydrate(undefined);
    openBrief(JSON.parse(file));
    const types = () => brief().systems.map(({ type }) => type);
    expect(types()).toEqual(['stroll', 'keyboard', 'orbit', 'walled-yard']);
    expect(brief().lockedIds).toEqual(['sys-movement']);
    expect((await run('brief_upsert_system', { id: 'sys-movement', type: 'teleport' })).success).toBe(false);
    s().updateItem('systems', 'sys-movement', { type: 'walk' });
    s().updateItem('systems', 'sys-camera', { type: 'fixed' });
    expect(types()).toEqual(['walk', 'keyboard', 'fixed', 'walled-yard']);
  });
});

describe('the brief commands', () => {
  it('are all offered to the assistant', () => {
    expect(commands).toHaveLength(16);
    const offered = new Set(getChatTools().map(({ name }) => name));
    expect(commands.filter(({ name }) => !offered.has(name))).toEqual([]);
  });

  it('name the same values as the brief', () => {
    expect(parameter('brief_upsert_system', 'category').enum).toEqual(zSystemCategory.options);
    expect(parameter('brief_upsert_entity', 'role').enum).toEqual([...ENTITY_ROLES]);
    expect(parameter('brief_upsert_entity', 'behavior').enum).toEqual([...BEHAVIOR_VOCAB, null]);
    expect(parameter('brief_set_fields', 'completionMode').enum).toEqual([...COMPLETION_MODES]);
  });

  it('build the whole example, which is kept over a save and then changed by hand', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const { title, description, projectType, styleDirective, completionMode, feelDirective } = winFixture;
    expect((await run('brief_create', { title, description, projectType })).success).toBe(true);
    const [first] = brief().systems;
    const [scene] = brief().scenes;
    for (const { id: _id, ...system } of winFixture.systems) await id('brief_upsert_system', system);
    await run('brief_remove_system', { id: first.id });
    for (const { id: _id, entities, ...fields } of winFixture.scenes) {
      expect(await id('brief_upsert_scene', { ...fields, id: scene.id })).toBe(scene.id);
      for (const { id: _entity, ...entity } of entities) await id('brief_upsert_entity', { ...entity, sceneId: scene.id });
    }
    for (const { id: _id, ...asset } of winFixture.assetManifest) await id('brief_upsert_asset', asset);
    for (const [index, text] of winFixture.constraints.entries()) expect((await run('brief_set_constraints', { index, text })).success).toBe(true);
    await run('brief_set_budgets', winFixture.budgets);
    const done = await run('brief_set_fields', { styleDirective, completionMode, feelDirective });
    expect(done).toEqual({ success: true, result: { issues: [] } });

    // Saved, closed, and opened again.
    const file = JSON.stringify(applyBriefToSceneData({}, s().serialize()));
    s().hydrate(undefined);
    openBrief(JSON.parse(file));
    expect(withoutIds(brief())).toEqual(withoutIds(winFixture));
    expect(fetchSpy).not.toHaveBeenCalled();

    render(<GameBriefPanel />);
    fireEvent.click(screen.getByRole('button', { name: /^Systems/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Movement: walk' }));
    const field = screen.getByLabelText('How it works, in a word or two');
    fireEvent.change(field, { target: { value: 'run' } });
    fireEvent.blur(field);
    expect(brief().systems[0].type).toBe('run');
  });

  it('refuse what the panel refuses, with the same issue, and change nothing', async () => {
    s().hydrate(winFixture);
    const { brief: before, past } = s();
    const [{ id: sceneId }] = before!.scenes;
    const entity = { name: 'Ogre', role: 'boss', systems: [], appearance: '' };
    const byHand = s().addItem({ sceneId: sceneId! }, entity);
    expect(byHand).toMatchObject({ ok: false, issues: [{ code: 'SCHEMA', path: ['scenes', 0, 'entities', 3, 'role'] }] });

    const answer = await run('brief_upsert_entity', { ...entity, sceneId });
    expect(answer).toMatchObject({ success: false, result: { issues: byHand.issues } });
    // All that the assistant gets of a failure is its error.
    expect(answer.error).toMatch(/^scenes\.0\.entities\.3\.role: .+ \(SCHEMA\)$/);
    expect(s().brief).toBe(before);
    expect(s().past).toBe(past);
  });

  it('have the same words for a wrong ending as the scene settings', async () => {
    s().hydrate(winFixture);
    const said = validateCompletionMode('boss rush');
    expect(await run('brief_set_fields', { completionMode: 'boss rush' })).toEqual({ success: false, error: 'error' in said && said.error });
    expect(brief().completionMode).toBe('win');
  });

  it('read the brief with the issues that it has', async () => {
    s().hydrate({ ...winFixture, assetManifest: winFixture.assetManifest.map((asset) => ({ ...asset, entityRef: 'Nobody' })) });
    const { issues } = validateBrief(brief());
    expect(issues).not.toEqual([]);
    expect((await run('brief_get')).result).toEqual({ issues, brief: brief() });

    const [scene] = brief().scenes;
    expect((await run('brief_get', { part: 'systems' })).result).toEqual({ systems: brief().systems });
    expect((await run('brief_get', { part: 'scenes' })).result).toEqual({ scenes: [{ ...scene, entities: 3 }] });
    expect((await run('brief_get', { sceneId: scene.id })).result).toEqual({ scene });
    expect((await run('brief_get', { sceneId: 'gone' })).success).toBe(false);
  });

  // idea.FR-1.OP-03 (#10184)
  it('estimate the cost as the panel shows it', async () => {
    expect((await run('brief_estimate')).success).toBe(false);
    s().hydrate({ ...winFixture, assetManifest: [{ type: 'sound', description: 'wind', styleDirective: '', priority: 'nice-to-have', fallback: 'builtin:wind' }] });
    const { result } = await run('brief_estimate') as { result: TokenEstimate };
    expect(result.lines).toContainEqual(expect.objectContaining({ what: 'Sound effects', provider: 'ElevenLabs', available: false }));
    render(<GameBriefPanel />);
    expect(screen.getByText(/^Likely cost to build/)).toHaveTextContent(
      `Likely cost to build: ${result.totalEstimated} tokens, between ${result.totalVarianceLow} and ${result.totalVarianceHigh}.`,
    );
    expect(screen.getByText(/^Made with ElevenLabs/)).toHaveTextContent('A build cannot make these yet');
  });

  // idea.FR-1.OP-03 (#10185)
  it('set limits that the author changes, over a save, and say when an asset goes over one', async () => {
    s().hydrate(winFixture);
    expect(await run('brief_set_budgets', { maxAssets: 1, maxScenes: 2 })).toEqual({ success: true, result: { issues: [] } });
    s().setBudgets({ maxScenes: 4 });
    const file = JSON.stringify(applyBriefToSceneData({}, s().serialize()));
    s().hydrate(undefined);
    openBrief(JSON.parse(file));
    expect(brief().budgets).toEqual({ tokenCeiling: 100, maxAssets: 1, maxScenes: 4 });

    // With one asset the most is 41 tokens. Each costs 15, give or take 6.
    expect(await run('brief_set_budgets', { tokenCeiling: 45, maxAssets: null })).toMatchObject({ result: { issues: [] } });
    expect(brief().budgets).not.toHaveProperty('maxAssets', 1);
    const second = await run('brief_upsert_asset', { type: 'sound', description: 'wind', fallback: 'builtin:wind' });
    expect(second).toMatchObject({ success: true, result: { issues: [{ code: 'BUDGET_EXCEEDED', path: ['budgets', 'tokenCeiling'], message: expect.stringMatching(/^This may cost \d+ to \d+ tokens, and the limit is 45\./) as string }] } });
    expect((await run('brief_get')).result).toMatchObject({ issues: [{ code: 'BUDGET_EXCEEDED' }] });

    const before = s().brief;
    for (const tokenCeiling of [-1, NaN, '100']) expect((await run('brief_set_budgets', { tokenCeiling })).error).toContain('budgets.tokenCeiling: ');
    expect(s().brief).toBe(before);
  });

  it('change one part and nothing beside it, one step of Undo each', async () => {
    s().hydrate(winFixture);
    const [movement] = brief().systems;
    const [{ id: sceneId, entities: [, lantern] }] = brief().scenes;
    const [asset] = brief().assetManifest;
    await id('brief_upsert_system', { id: movement.id, config: { speed: 9 } });
    await id('brief_upsert_entity', { sceneId, id: lantern.id, behavior: 'idle' });
    await run('brief_set_fields', { feelDirective: { mood: 'eerie' } });
    const now = brief();
    expect(now.systems[0]).toEqual({ ...movement, config: { speed: 9 } });
    expect(now.scenes[0].entities[1]).toEqual({ ...lantern, behavior: 'idle' });
    expect(now.feelDirective).toEqual({ ...winFixture.feelDirective, mood: 'eerie' });
    expect(s().past).toHaveLength(3);

    // null takes an optional part away.
    await id('brief_upsert_entity', { sceneId, id: lantern.id, behavior: null });
    await id('brief_upsert_asset', { id: asset.id, entityRef: null });
    expect(brief().scenes[0].entities[1].behavior).toBeUndefined();
    expect(brief().assetManifest[0].entityRef).toBeUndefined();

    await run('brief_remove_asset', { id: asset.id });
    await run('brief_remove_entity', { sceneId, id: lantern.id });
    expect(brief().assetManifest).toEqual([]);
    expect(brief().scenes[0].entities.map(({ name }) => name)).toEqual(['Keeper', 'LanternPost']);
    expect((await run('brief_remove_scene', { id: sceneId })).success).toBe(false);
  });

  it('settle a question or drop it, and refuse an answer that is no option', async () => {
    const question = { path: 'feelDirective.pacing', question: 'How fast?', options: ['slow', 'fast'] };
    s().hydrate({ ...winFixture, openDecisions: [{ ...question, id: 'd1' }, { ...question, id: 'd2' }] });
    expect((await run('brief_resolve_decision', { id: 'd1', option: 'medium' })).success).toBe(false);
    expect((await run('brief_resolve_decision', { id: 'd1', option: 'fast' })).success).toBe(true);
    expect((await run('brief_resolve_decision', { id: 'd2' })).success).toBe(true);
    expect(brief().feelDirective.pacing).toBe('fast');
    expect(brief().openDecisions).toEqual([]);
  });

  it('refuse a constraint that changed since it was read', async () => {
    s().hydrate(winFixture);
    const { constraints } = brief();
    expect(await run('brief_set_constraints', { index: 0, expected: 'something else', text: 'new' })).toMatchObject({ success: false, result: { issues: [{ code: 'STALE_EDIT' }] } });
    await run('brief_set_constraints', { index: 0, expected: constraints[0], text: 'new' });
    expect(brief().constraints).toEqual(['new', ...constraints.slice(1)]);
    await run('brief_set_constraints', { index: 0, expected: 'new' });
    expect(brief().constraints).toEqual(constraints.slice(1));
  });

  it('start no second brief, never touch one that cannot be read, and delete one that Undo brings back', async () => {
    expect((await run('brief_delete')).success).toBe(false);
    expect((await run('brief_get')).result).toMatchObject({ brief: null });
    s().hydrate(winFixture);
    const before = s().brief;
    expect((await run('brief_create')).success).toBe(false);
    expect(s().brief).toBe(before);
    expect((await run('brief_delete')).success).toBe(true);
    expect(s().brief).toBeNull();
    s().undo();
    expect(s().brief).toBe(before);

    s().hydrate({ briefVersion: 9 });
    for (const command of ['brief_get', 'brief_create', 'brief_delete']) expect((await run(command)).success).toBe(false);
    expect(s().serialize()).toEqual({ briefVersion: 9 });
  });
});
