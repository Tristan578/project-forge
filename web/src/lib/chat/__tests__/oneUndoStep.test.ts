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

  it('names only tools that there are', () => {
    expect(ONE_UNDO_STEP.size).toBeGreaterThan(0);
    for (const tool of ONE_UNDO_STEP.keys()) expect(Object.hasOwn(handlerRegistry, tool), tool).toBe(true);
  });
});
