/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setCommandDispatcher, useEditorStore } from '@/stores/editorStore';
import { handleGameEvent } from '@/hooks/events/gameEvents';
import { showPersistentError } from '@/lib/toast';
import type { GameComponentData } from '@/stores/slices/types';
import { componentsFor } from '../gameParts';
import { notePlayStarted, notePlayStopped } from '../startAgain';

vi.mock('@/lib/toast', () => ({ showPersistentError: vi.fn(), showError: vi.fn(), dismissToast: vi.fn() }));

const node = (entityId: string) => ({ entityId, name: entityId, parentId: null, children: [], components: [], visible: true });
const dispatch = vi.fn((command: string, _payload: unknown) => {
  if (command === 'stop') useEditorStore.setState({ engineMode: 'edit' });
  if (command === 'play') useEditorStore.setState({ engineMode: 'play' });
  return { success: true };
});
const commands = () => dispatch.mock.calls.map(([command]) => command);
const die = (sourceEntityId: string) => handleGameEvent(
  'GAME_EVENT', { eventName: 'entity_death', sourceEntityId, targetEntityId: null }, vi.fn(), vi.fn(),
);
let now = 0;

beforeEach(() => {
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  setCommandDispatcher(dispatch);
  useEditorStore.setState({
    sceneGraph: { nodes: { hero: node('hero'), ghost: node('ghost'), flag: node('flag') }, rootIds: ['hero', 'ghost', 'flag'] },
    allGameComponents: { hero: componentsFor('player', 'hero', [0, 0, 0]), ghost: componentsFor('enemy', 'ghost', [0, 0, 0]) },
    engineMode: 'play', gameWon: false, startingAgain: false, projectType: '3d', collectedCount: 2,
  });
  now = 1000;
  notePlayStarted();
  now = 11_000;
  dispatch.mockClear();
});
afterEach(() => { notePlayStopped(); vi.restoreAllMocks(); vi.mocked(showPersistentError).mockClear(); });

it('starts the whole game anew, coins too, with a sign', async () => {
  die('hero');
  expect(useEditorStore.getState().startingAgain).toBe(true);
  await vi.waitFor(() => expect(commands()).toEqual(['stop', 'play']));
  expect(useEditorStore.getState()).toMatchObject({ engineMode: 'play', collectedCount: 0 });
  await vi.waitFor(() => expect(useEditorStore.getState().startingAgain).toBe(false), { timeout: 4000 });
});

it('does not go round and round when an enemy stands on the player at the start', () => {
  now = 1500;
  die('hero');
  expect(commands()).toEqual(['stop']);
  expect(useEditorStore.getState().startingAgain).toBe(false);
  expect(showPersistentError).toHaveBeenCalledWith(expect.stringContaining('Move the enemy further away'), { id: 'enemy-too-close' });
});

const checkpoint: GameComponentData = { type: 'checkpoint', checkpoint: { autoSave: true } };
it.each([
  ['something else dies', 'ghost', {}],
  ['the game has a checkpoint', 'hero', { flag: [checkpoint] }],
  ['there is no enemy that follows', 'hero', { ghost: [] }],
])('leaves the game alone when %s', (_name, who, change) => {
  useEditorStore.setState((s) => ({ allGameComponents: { ...s.allGameComponents, ...change } }));
  die(who);
  expect(commands()).toEqual([]);
});
