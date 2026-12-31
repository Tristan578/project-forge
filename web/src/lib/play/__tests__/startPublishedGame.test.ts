/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readEngineArms } from '@/lib/engine/__tests__/engineCommandArms';
import { loadPlayEngine } from '@/lib/engine/loadPlayEngine';
import { startPublishedGame, type StartPublishedGameOptions } from '../startPublishedGame';

vi.mock('@/lib/engine/loadPlayEngine', () => ({ loadPlayEngine: vi.fn() }));

let report: (event: unknown) => void;
const handle_command = vi.fn((_command: string, _payload: unknown) => ({ success: true }));
const start = (options: Partial<StartPublishedGameOptions> = {}) => startPublishedGame({
  canvasId: 'c', scene: { entities: [] }, signal: new AbortController().signal, engine: {}, onRenderError: vi.fn(), onCommandError: vi.fn(), onRefused: vi.fn(), ...options,
});
const commands = () => handle_command.mock.calls.map(([command]) => command);

beforeEach(() => {
  vi.useFakeTimers();
  handle_command.mockClear();
  vi.mocked(loadPlayEngine).mockResolvedValue({
    handle_command, init_engine: vi.fn(), set_event_callback: (callback: typeof report) => { report = callback; },
  } as never);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('asks before Play, with the scene loaded, and plays after yes', async () => {
  let answer = (_mayPlay: boolean) => {};
  const started = start({ beforePlay: () => new Promise((resolve) => { answer = resolve; }) });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(commands()).toContain('load_scene');
  expect(commands()).not.toContain('play');
  answer(true);
  expect(await started).not.toBeNull();
  expect(commands().at(-1)).toBe('play');
});

it('returns the engine without playing after no, and nothing when the page left meanwhile', async () => {
  const refused = start({ beforePlay: async () => false });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await refused).not.toBeNull();
  const abort = new AbortController();
  const left = start({ signal: abort.signal, beforePlay: async () => { abort.abort(); return true; } });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await left).toBeNull();
  expect(commands()).not.toContain('play');
});

it('tells about a command that the engine skipped', async () => {
  const onCommandError = vi.fn();
  const onEvent = vi.fn();
  const started = start({ onCommandError, onEvent });
  await vi.advanceTimersByTimeAsync(10_000);
  await started;
  report({ type: 'COMMAND_ERROR', payload: { command: 'insert<Collider>' } });
  report({ type: 'COMMAND_ERROR' });
  expect(onCommandError.mock.calls).toEqual([['insert<Collider>'], ['unreadable']]);
  expect(onEvent).not.toHaveBeenCalled();
});

it('does not hide an event that could not be handled, and goes on', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const onEvent = vi.fn().mockImplementationOnce(() => { throw new Error('broken'); });
  const started = start({ onEvent });
  await vi.advanceTimersByTimeAsync(10_000);
  await started;
  report('{not json');
  expect(log).not.toHaveBeenCalled();
  report({ type: 'GAME_EVENT', payload: 1 });
  report({ type: 'GAME_EVENT', payload: 2 });
  expect(log).toHaveBeenCalledExactlyOnceWith(expect.any(String), expect.objectContaining({ message: 'broken' }));
  expect(onEvent).toHaveBeenLastCalledWith('GAME_EVENT', 2);
});

it('sends a phone only commands that the engine has, the low quality among them', async () => {
  vi.stubGlobal('ontouchstart', null);
  const started = start({ scene: { metadata: { projectType: '2d' }, entities: [] } });
  await vi.advanceTimersByTimeAsync(10_000);
  await started;
  expect(commands()).toEqual(['load_scene', 'set_project_type', 'set_quality_preset', 'play']);
  expect(handle_command).toHaveBeenCalledWith('set_quality_preset', { preset: 'low' });
  const { implemented } = readEngineArms();
  expect(commands().filter((command) => !implemented.has(command))).toEqual([]);
});
