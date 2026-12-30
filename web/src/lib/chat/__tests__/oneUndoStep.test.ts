import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCommandDispatcher, useEditorStore } from '@/stores/editorStore';
import { executeToolCall, handlerRegistry, ONE_UNDO_STEP } from '../executor';

vi.mock('@vercel/analytics', () => ({ track: vi.fn() }));

const dispatch = vi.fn((_command: string, _payload: unknown) => ({ success: true }));
const commands = () => dispatch.mock.calls.map(([command]) => command);
const run = (tool: string, input: Record<string, unknown>) => executeToolCall(tool, input, useEditorStore.getState());

beforeEach(() => {
  dispatch.mockClear();
  setCommandDispatcher(dispatch as never);
});
afterEach(() => setCommandDispatcher(null as never));

// #10680
describe('what a tool of the assistant makes is one step of Undo', () => {
  it('puts every command of a tool that makes many into one group', async () => {
    const answer = await run('setup_character', { name: 'Hero', entityType: 'capsule', position: [0, 1, 0] });
    expect(answer.error).toBeUndefined();
    expect(answer).toMatchObject({ success: true });
    expect(commands()[0]).toBe('begin_undo_group');
    expect(commands().at(-1)).toBe('end_undo_group');
    expect(commands().filter((name) => name.endsWith('_undo_group'))).toHaveLength(2);
    expect(commands()).toEqual(expect.arrayContaining(['spawn_entity', 'toggle_physics', 'update_physics']));
    expect(dispatch).toHaveBeenCalledWith('begin_undo_group', { label: 'Add character' });
  });

  it('ends the group when the engine breaks on a part', async () => {
    dispatch.mockImplementation((command) => {
      if (command === 'spawn_entity') throw new Error('broken');
      return { success: true };
    });
    await run('setup_character', { name: 'Hero' });
    expect(commands()).toContain('spawn_entity');
    expect(commands().at(-1)).toBe('end_undo_group');
    dispatch.mockImplementation(() => ({ success: true }));
  });

  it('leaves a tool with one command as it is', async () => {
    await run('spawn_entity', { entityType: 'cube', name: 'Box' });
    expect(commands()).toContain('spawn_entity');
    expect(commands()).not.toContain('begin_undo_group');
  });

  it('says what Undo does not bring back, and nothing when it brings back all', async () => {
    const undo = async (tool: string, input: Record<string, unknown>) => {
      const answer = await run(tool, input);
      expect(answer.error).toBeUndefined();
      return (answer.result as { undo?: string }).undo;
    };
    const scene = { entities: [{ name: 'Box', type: 'cube' }] };
    expect(await undo('create_scene_from_description', scene)).toBeUndefined();
    expect(await undo('create_scene_from_description', { ...scene, clearExisting: true })).toContain('not bring back the scene that was there before');
    // The engine's history holds these settings (#10844).
    expect(await undo('create_scene_from_description', { ...scene, environment: { ambientBrightness: 1 } })).toBeUndefined();
    expect(await undo('apply_style', { targetEntityIds: [], postProcessing: { bloomEnabled: true } })).toBeUndefined();
    expect(await undo('configure_game_mechanics', { inputPreset: 'racing' })).toBeUndefined();
    expect(await undo('setup_game_from_description', { description: 'collect coins' })).toBeUndefined();
  });

  it('takes no name for a tool that every object has', async () => {
    for (const name of ['constructor', 'toString', '__proto__']) {
      expect(await run(name, {})).toEqual({ success: false, error: `Unknown tool: ${name}` });
    }
    expect(commands()).toEqual([]);
  });

  // Tools with many commands for one wish. One that is left out needs an Undo for each part.
  it('holds these tools', () => {
    expect([...ONE_UNDO_STEP.keys()].sort()).toEqual([
      'apply_style', 'arrange_entities', 'configure_game_mechanics', 'create_level_layout',
      'create_scene_from_description', 'setup_character', 'setup_game_from_description',
    ]);
  });

  it('names only tools that there are', () => {
    expect(ONE_UNDO_STEP.size).toBeGreaterThan(0);
    for (const tool of ONE_UNDO_STEP.keys()) expect(Object.hasOwn(handlerRegistry, tool), tool).toBe(true);
  });
});
