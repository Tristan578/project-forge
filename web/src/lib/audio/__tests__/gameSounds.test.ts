/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useEditorStore } from '@/stores/editorStore';
import type { AudioData } from '@/stores/slices/types';
import { audioManager } from '../audioManager';
import { startGameSounds, stopGameSounds } from '../gameSounds';

const node = (entityId: string) => ({ entityId, name: entityId, parentId: null, children: [], components: [], visible: true });
const audio = (autoplay: boolean, assetId: string | null = 'clip') => ({ autoplay, assetId } as AudioData);

const spies = () => ({
  play: vi.spyOn(audioManager, 'play').mockImplementation(() => {}),
  stop: vi.spyOn(audioManager, 'stop').mockImplementation(() => {}),
  oneShots: vi.spyOn(audioManager, 'cancelAllOneShots').mockImplementation(() => {}),
});
let play: ReturnType<typeof spies>['play'];
let stop: ReturnType<typeof spies>['stop'];
let oneShots: ReturnType<typeof spies>['oneShots'];

beforeEach(() => {
  ({ play, stop, oneShots } = spies());
  vi.spyOn(audioManager, 'getPlayingStates').mockReturnValue({ music: true, ended: false });
  vi.spyOn(audioManager, 'getEntitySlots').mockImplementation((id) => (id === 'music' ? ['', 'drums'] : ['']));
  useEditorStore.setState({
    sceneGraph: { nodes: { music: node('music'), door: node('door'), empty: node('empty') }, rootIds: ['music', 'door', 'empty'] },
    entityAudio: { music: audio(true), door: audio(false), empty: audio(true, null), deleted: audio(true) },
  });
});
afterEach(() => { stopGameSounds(); vi.restoreAllMocks(); });

it('starts exactly the sounds with Autoplay, once for each Play', () => {
  startGameSounds();
  // Resume after a pause.
  startGameSounds();
  expect(play.mock.calls).toEqual([['music']]);

  stopGameSounds();
  startGameSounds();
  expect(play).toHaveBeenCalledTimes(2);
});

it('ends every sound with Stop, also those that a script started', () => {
  startGameSounds();
  stopGameSounds();
  expect(stop.mock.calls).toEqual([['music', ''], ['music', 'drums'], ['ended', '']]);
  expect(oneShots).toHaveBeenCalledTimes(1);
});

it('leaves a preview alone while no game runs', () => {
  stopGameSounds();
  expect(stop).not.toHaveBeenCalled();
});
