/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { handleTransformEvent } from '@/hooks/events/transformEvents';
import { sceneFixture } from '@/lib/scenes/__tests__/sceneFixture';
import { toRemixScene } from '@/lib/security/sceneForOthers';
import { useEditorStore } from '@/stores/editorStore';
import { setSceneDispatcher } from '@/stores/slices/sceneSlice';
import { audioManager } from '../audioManager';
import { foldMusicIntoSceneJson, readSceneMusic } from '../sceneMusic';

const segments = [
  { name: 'calm', stems: [{ name: 'music', assetId: 'a1' }] },
  { name: 'combat', stems: [{ name: 'pad', assetId: 'a2', baseVolume: 0.5, intensityRange: [0, 0.5] as [number, number] }] },
];
const music = { musicSegments: segments, currentMusicSegment: 'combat', adaptiveMusicIntensity: 0.6 };
const before = useEditorStore.getState();
const plain = JSON.stringify(sceneFixture('Level'));
let saved: string;

const report = (type: string, data: Record<string, unknown>) => handleTransformEvent(type, data, useEditorStore.setState, useEditorStore.getState);
const save = () => { report('SCENE_EXPORTED', { json: plain, name: 'Level' }); return saved; };
const shown = () => {
  const { musicSegments, currentMusicSegment, adaptiveMusicIntensity } = useEditorStore.getState();
  return { musicSegments, currentMusicSegment, adaptiveMusicIntensity };
};
const onExport = (event: Event) => { saved = (event as CustomEvent<{ json: string }>).detail.json; };

beforeEach(() => {
  vi.stubGlobal('AudioContext', class { constructor() { throw new Error('nothing may play here'); } });
  window.addEventListener('forge:scene-exported', onExport);
  setSceneDispatcher(() => ({ success: true }));
});
afterEach(() => {
  window.removeEventListener('forge:scene-exported', onExport);
  useEditorStore.setState(before, true);
  audioManager.stopAdaptiveMusic('default');
  vi.unstubAllGlobals();
});

it('saves the segments with the scene, and has them again when it is opened', () => {
  useEditorStore.getState().setMusicSegments(segments, 'combat');
  useEditorStore.getState().setAdaptiveMusicIntensity(0.6);
  expect(useEditorStore.getState().sceneModified).toBe(true);
  const file = save();

  useEditorStore.getState().newScene();
  expect(shown().musicSegments).toEqual([]);
  report('SCENE_LOADED', { name: 'Untitled' });
  expect(audioManager.getAdaptiveTracks()).toEqual([]);

  expect(useEditorStore.getState().loadScene(file)).toBe(true);
  report('SCENE_LOADED', { name: 'Level' });
  expect(shown()).toEqual(music);
  expect(audioManager.getAdaptiveMusic('default')?.[2]).toMatchObject({ segments, segment: 'combat', initialIntensity: 0.6 });

  // The last segment is removed: that is a change to save, too.
  useEditorStore.setState({ sceneModified: false });
  useEditorStore.getState().setMusicSegments([], '');
  expect(useEditorStore.getState().sceneModified).toBe(true);
  expect(save()).not.toContain('musicSegments');
});

it('leaves a scene without segments as it is, and the intensity alone is no change to save', () => {
  useEditorStore.getState().setAdaptiveMusicIntensity(0.3);
  expect(useEditorStore.getState().sceneModified).toBe(false);
  expect(foldMusicIntoSceneJson('{ "formatVersion": 3 }', shown())).toBe('{ "formatVersion": 3 }');
  expect(foldMusicIntoSceneJson('not a scene', music)).toBe('not a scene');
});

it.each([
  null, {}, { musicSegments: [] }, { musicSegments: { segments: [], segment: '', intensity: 1 } },
  { musicSegments: { segments: [{ name: 'calm', stems: [{ name: 'music', assetId: 7 }] }], segment: 'calm', intensity: 1 } },
  { musicSegments: { segments, segment: 'calm', intensity: 4 } },
  { musicSegments: { segments: [segments[0], segments[0]], segment: 'calm', intensity: 1 } },
])('reads music that makes no sense as none: %j', (scene) => {
  expect(readSceneMusic(scene)).toEqual({ musicSegments: [], currentMusicSegment: '', adaptiveMusicIntensity: 0 });
});

it('starts in the first segment when the saved one is gone', () => {
  const scene = { musicSegments: { segments, segment: 'boss', intensity: 1 } };
  expect(readSceneMusic(scene).currentMusicSegment).toBe('calm');
});

it('goes along into a remix, without the file names of the sounds', () => {
  const scene = JSON.parse(foldMusicIntoSceneJson(plain, {
    ...music, musicSegments: [{ name: 'calm', stems: [{ name: 'music', assetId: 'my-secret-idea.mp3' }] }],
  })) as Record<string, unknown>;
  const { sceneData } = toRemixScene(scene) as unknown as { sceneData: unknown };
  expect(JSON.stringify(sceneData)).toContain('"calm"');
  expect(JSON.stringify(sceneData)).not.toContain('my-secret-idea');
});
