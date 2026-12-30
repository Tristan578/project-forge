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
import { ENTITY_ROLES, zSystemCategory } from '@/lib/game-creation/types';
import { COMPLETION_MODES, validateCompletionMode } from '@/lib/playMode/completionMode';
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
});

describe('the brief commands', () => {
  it('are all offered to the assistant', () => {
    expect(commands).toHaveLength(14);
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
