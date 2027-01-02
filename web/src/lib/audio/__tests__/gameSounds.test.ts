/**
 * @vitest-environment jsdom
 *
 * With the real `audioManager`: only the browser's audio nodes are replaced. What counts is
 * which of them still sound.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { useEditorStore } from '@/stores/editorStore';
import type { AudioData } from '@/stores/slices/types';
import { audioManager } from '../audioManager';
import { handleTransformEvent } from '@/hooks/events/transformEvents';
import { resetEntityAudioGraph, resetEntityAudioGraphForScene, syncEntitiesUsingAudioAsset } from '../entityAudioGraph';
import { disposeEditorGameSounds, pauseGameSounds, restartGameSounds, resumeGameSounds, startGameSounds, stopGameSounds } from '../gameSounds';

interface Sound { clip: string; gain: () => number }
let sounding: Set<Sound>;
let contextState: 'running' | 'suspended';
let audioTime: number;
let sources: Source[];

class Param {
  value = 1;
  cancelScheduledValues() {}
  setValueAtTime(value: number) { this.value = value; }
  linearRampToValueAtTime(value: number) { this.value = value; }
}
class Node {
  gain = new Param();
  connect<T>(target: T): T { return target; }
  disconnect() {}
}
class Source extends Node {
  buffer: { clip: string } | null = null;
  loop = false;
  playbackRate = new Param();
  onended: (() => void) | null = null;
  private sound: Sound | null = null;
  private output: Node | null = null;
  override connect<T>(target: T): T { this.output = target as Node; return target; }
  start() {
    this.sound = { clip: this.buffer!.clip, gain: () => this.output!.gain.value };
    sounding.add(this.sound);
  }
  stop() { if (this.sound) sounding.delete(this.sound); }
}
class Context {
  get currentTime() { return audioTime; }
  destination = new Node();
  get state() { return contextState; }
  createGain() { return new Node(); }
  createBufferSource() { const source = new Source(); sources.push(source); return source; }
  decodeAudioData(data: ArrayBuffer) { return Promise.resolve({ clip: new TextDecoder().decode(data) }); }
  suspend() { contextState = 'suspended'; return Promise.resolve(); }
  resume() { contextState = 'running'; return Promise.resolve(); }
}

const audible = () => [...sounding].map(({ clip }) => clip).toSorted();
const node = (entityId: string) => ({ entityId, name: entityId, parentId: null, children: [], components: [], visible: true });
const audio = (assetId: string | null, autoplay: boolean): AudioData => ({
  assetId, autoplay, volume: 0.8, pitch: 1, loopAudio: true, spatial: false, maxDistance: 50, refDistance: 1, rolloffFactor: 1, bus: 'music',
});

beforeAll(async () => {
  sounding = new Set();
  sources = [];
  contextState = 'running';
  audioTime = 0;
  vi.stubGlobal('AudioContext', Context);
  for (const clip of ['song', 'creak', 'pad', 'drums', 'bang']) {
    await audioManager.loadBuffer(clip, new TextEncoder().encode(clip).buffer as ArrayBuffer);
  }
});
afterAll(() => { vi.unstubAllGlobals(); });

beforeEach(() => {
  vi.useFakeTimers();
  audioTime = 0;
  sources = [];
  useEditorStore.setState({
    sceneGraph: { nodes: { music: node('music'), door: node('door'), quiet: node('quiet') }, rootIds: ['music', 'door', 'quiet'] },
    entityAudio: { music: audio('song', true), door: audio('creak', false), quiet: audio(null, true), deleted: audio('song', true) },
  });
  resetEntityAudioGraphForScene(useEditorStore.getState().entityAudio);
});
afterEach(() => {
  stopGameSounds();
  for (const trackId of audioManager.getAdaptiveTracks()) audioManager.stopAdaptiveMusic(trackId);
  audioManager.destroyAll();
  resetEntityAudioGraph();
  sounding.clear();
  vi.useRealTimers();
});

it('starts exactly the sounds with Autoplay, although no object was selected since the scene was opened', () => {
  startGameSounds();
  expect(audible()).toEqual(['song']);
  // A script can play the others.
  audioManager.play('door');
  expect(audible()).toEqual(['creak', 'song']);
});

it('ends everything with Stop: objects, layers, music of stems only, and one-shots', () => {
  startGameSounds();
  audioManager.play('door');
  audioManager.addLayer('music', 'more', 'drums');
  // On an object without a sound of its own.
  audioManager.addLayer('quiet', 'layer', 'pad');
  audioManager.setAdaptiveMusic('main', [{ name: 'pad', assetId: 'pad' }, { name: 'drums', assetId: 'drums' }]);
  audioManager.setMusicIntensity('main', 1);
  audioManager.playOneShot('bang');
  expect(audible()).toEqual(['bang', 'creak', 'drums', 'drums', 'pad', 'pad', 'song']);

  stopGameSounds();
  expect(audible()).toEqual([]);
  // The music that a script set up does not come back by itself.
  startGameSounds();
  expect(audible()).toEqual(['song']);
});

it('plays the music of the author in every game', () => {
  audioManager.setAdaptiveMusic('own', [{ name: 'pad', assetId: 'pad' }]);
  startGameSounds();
  expect(audible()).toEqual(['pad', 'song']);
  stopGameSounds();
  expect(audible()).toEqual([]);
  startGameSounds();
  expect(audible()).toEqual(['pad', 'song']);
});

it('starts each game with the sound as its author made it, whatever a script did to it', () => {
  startGameSounds();
  audioManager.fadeOut('music', 5000);
  stopGameSounds();
  startGameSounds();
  expect([...sounding].map(({ clip, gain }) => [clip, gain()])).toEqual([['song', 0.8]]);
  // The end of the old fade belongs to the last game.
  vi.advanceTimersByTime(6000);
  expect(audible()).toEqual(['song']);
});

it('holds every sound with Pause, and goes on without starting any anew', () => {
  startGameSounds();
  pauseGameSounds();
  expect(contextState).toBe('suspended');
  startGameSounds();
  expect(contextState).toBe('running');
  expect(audible()).toEqual(['song']);

  pauseGameSounds();
  stopGameSounds();
  // Or no preview in the editor could be heard.
  expect(contextState).toBe('running');
});

it('begins anew when the game starts again, also out of a pause', () => {
  startGameSounds();
  audioManager.play('door');
  audioManager.setAdaptiveMusic('main', [{ name: 'pad', assetId: 'pad' }]);
  audioManager.setVolume('music', 0.1);
  pauseGameSounds();

  restartGameSounds();
  expect([...sounding].map(({ clip, gain }) => [clip, gain()])).toEqual([['song', 0.8]]);
  expect(contextState).toBe('running');
});

it('plays the sounds of a level that the store does not have (#10786)', () => {
  startGameSounds();
  const level = { bell: audio('bang', true), step: audio('creak', false) };
  resetEntityAudioGraphForScene(level);
  restartGameSounds(level);
  expect(audible()).toEqual(['bang']);
});

it('does not start a game that does not run', () => {
  restartGameSounds();
  expect(audible()).toEqual([]);
});

it('leaves a preview alone while no game runs', () => {
  audioManager.createInstance('door', 'creak', audio('creak', false));
  audioManager.play('door');
  pauseGameSounds();
  stopGameSounds();
  expect(audible()).toEqual(['creak']);
  expect(contextState).toBe('running');
});


function advanceAudio(ms: number) {
  if (contextState === 'running') audioTime += ms / 1000;
  vi.advanceTimersByTime(ms);
}

it('holds a partially elapsed fade during Pause until the audio clock reaches its end', () => {
  startGameSounds();
  audioManager.fadeOut('music', 1000);
  advanceAudio(400);
  pauseGameSounds();
  advanceAudio(2000);
  expect(audible()).toEqual(['song']);
  startGameSounds();
  advanceAudio(599);
  expect(audible()).toEqual(['song']);
  advanceAudio(1);
  expect(audible()).toEqual([]);
});

it('holds the fading source of a crossfade during Pause', () => {
  startGameSounds();
  audioManager.crossfade('music', 'door', 1000);
  advanceAudio(400);
  pauseGameSounds();
  advanceAudio(2000);
  expect(audible()).toEqual(['creak', 'song']);
  startGameSounds();
  advanceAudio(600);
  expect(audible()).toEqual(['creak']);
});

it('does not let a previous fade stop the replacement source in the same game', () => {
  startGameSounds();
  audioManager.fadeOut('music', 1000);
  audioManager.stop('music');
  audioManager.play('music');
  advanceAudio(1200);
  expect(audible()).toEqual(['song']);
});

it('restores an authored adaptive track definition and intensity after a script replaces it', () => {
  audioManager.setAdaptiveMusic('own', [{ name: 'pad', assetId: 'pad' }], { initialIntensity: 0.25 });
  startGameSounds();
  audioManager.setAdaptiveMusic('own', [{ name: 'drums', assetId: 'drums' }], { initialIntensity: 1 });
  stopGameSounds();
  expect(audible()).toEqual([]);
  startGameSounds();
  expect(audible()).toEqual(['pad', 'song']);
  expect(audioManager.getMusicIntensity('own')).toBe(0.25);
});

it('begins an authored autoplay clip that decodes after Play starts', async () => {
  const sounds = { music: audio('late-fixture', true) };
  useEditorStore.setState({ entityAudio: sounds });
  resetEntityAudioGraphForScene(sounds);
  startGameSounds();
  expect(audible()).toEqual([]);
  await audioManager.loadBuffer('late-fixture', new TextEncoder().encode('late-fixture').buffer as ArrayBuffer);
  syncEntitiesUsingAudioAsset('late-fixture', sounds);
  expect(audible()).toEqual(['late-fixture']);
});

it('does not autoplay a late clip after Stop or a level switch', async () => {
  const sounds = { music: audio('late-stopped', true) };
  useEditorStore.setState({ entityAudio: sounds });
  resetEntityAudioGraphForScene(sounds);
  startGameSounds();
  stopGameSounds();
  await audioManager.loadBuffer('late-stopped', new TextEncoder().encode('late-stopped').buffer as ArrayBuffer);
  syncEntitiesUsingAudioAsset('late-stopped', sounds);
  expect(audible()).toEqual([]);

  const next = { music: audio('late-previous-level', true) };
  useEditorStore.setState({ entityAudio: next });
  resetEntityAudioGraphForScene(next);
  startGameSounds();
  restartGameSounds({});
  await audioManager.loadBuffer('late-previous-level', new TextEncoder().encode('late-previous-level').buffer as ArrayBuffer);
  syncEntitiesUsingAudioAsset('late-previous-level', next);
  expect(audible()).toEqual([]);
});

it('ignores a delayed completion from a stopped non-loop source after the next Play', () => {
  const clip = { ...audio('song', true), loopAudio: false };
  useEditorStore.setState({ entityAudio: { music: clip } });
  resetEntityAudioGraphForScene({ music: clip });
  startGameSounds();
  const ended = sources.at(-1)!.onended!;
  stopGameSounds();
  startGameSounds();
  ended();
  expect(audioManager.isPlaying('music')).toBe(true);
  audioManager.play('music');
  expect(audible()).toEqual(['song']);
  stopGameSounds();
  expect(audible()).toEqual([]);
});

it('ignores a delayed source completion after per-instance Pause and Resume', () => {
  const clip = { ...audio('song', true), loopAudio: false };
  useEditorStore.setState({ entityAudio: { music: clip } });
  resetEntityAudioGraphForScene({ music: clip });
  startGameSounds();
  const ended = sources.at(-1)!.onended!;
  audioManager.pause('music');
  audioManager.resume('music');
  ended();
  expect(audioManager.isPlaying('music')).toBe(true);
  audioManager.play('music');
  expect(audible()).toEqual(['song']);
});

it('does not restore outgoing adaptive tracks after the actual scene-loaded event', () => {
  audioManager.setAdaptiveMusic('outgoing', [{ name: 'pad', assetId: 'pad' }]);
  startGameSounds();
  expect(audible()).toContain('pad');
  expect(handleTransformEvent('SCENE_LOADED', { name: 'B' }, useEditorStore.setState, useEditorStore.getState)).toBe(true);
  // The actual Stop acknowledgement can follow this event.
  stopGameSounds();
  expect(audioManager.getAdaptiveTracks()).toEqual([]);
  useEditorStore.setState({ sceneGraph: { nodes: {}, rootIds: [] }, entityAudio: {} });
  startGameSounds();
  expect(audible()).toEqual([]);
  stopGameSounds();
  startGameSounds();
  expect(audible()).toEqual([]);
});

it('revokes pending autoplay at scene-loaded before the Stop acknowledgement', async () => {
  const outgoing = { music: audio('late-boundary', true) };
  useEditorStore.setState({ entityAudio: outgoing });
  resetEntityAudioGraphForScene(outgoing);
  startGameSounds();
  expect(handleTransformEvent('SCENE_LOADED', { name: 'Replacement' }, useEditorStore.setState, useEditorStore.getState)).toBe(true);
  // The same entity/asset id may be in the replacement. Old pending Play
  // ownership cannot turn its decode into a new audible start before Stop.
  useEditorStore.setState({ entityAudio: outgoing });
  await audioManager.loadBuffer('late-boundary', new TextEncoder().encode('late-boundary').buffer as ArrayBuffer);
  syncEntitiesUsingAudioAsset('late-boundary', outgoing);
  expect(audible()).toEqual([]);
});

it('ends sources, authored definitions, held context and pending decode on editor exit', async () => {
  const outgoing = { music: audio('song', true), door: audio('late-exit', true) };
  useEditorStore.setState({ entityAudio: outgoing });
  resetEntityAudioGraphForScene(outgoing);
  audioManager.setAdaptiveMusic('outgoing', [{ name: 'pad', assetId: 'pad' }]);
  startGameSounds();
  pauseGameSounds();
  expect(audible()).toEqual(['pad', 'song']);
  disposeEditorGameSounds();
  expect(audible()).toEqual([]);
  expect(audioManager.getAdaptiveTracks()).toEqual([]);
  expect(contextState).toBe('running');
  await audioManager.loadBuffer('late-exit', new TextEncoder().encode('late-exit').buffer as ArrayBuffer);
  syncEntitiesUsingAudioAsset('late-exit', outgoing);
  resumeGameSounds();
  expect(audible()).toEqual([]);
  // The decoded buffer remains available to a fresh explicitly opened scene.
  resetEntityAudioGraphForScene(outgoing);
  startGameSounds();
  expect(audible()).toEqual(['late-exit', 'song']);
});
