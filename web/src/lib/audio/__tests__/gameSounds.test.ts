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
import { resetEntityAudioGraph, resetEntityAudioGraphForScene } from '../entityAudioGraph';
import { pauseGameSounds, restartGameSounds, startGameSounds, stopGameSounds } from '../gameSounds';

interface Sound { clip: string; gain: () => number }
let sounding: Set<Sound>;
let contextState: 'running' | 'suspended';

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
  currentTime = 0;
  destination = new Node();
  get state() { return contextState; }
  createGain() { return new Node(); }
  createBufferSource() { return new Source(); }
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
  contextState = 'running';
  vi.stubGlobal('AudioContext', Context);
  for (const clip of ['song', 'creak', 'pad', 'drums', 'bang']) {
    await audioManager.loadBuffer(clip, new TextEncoder().encode(clip).buffer as ArrayBuffer);
  }
});
afterAll(() => { vi.unstubAllGlobals(); });

beforeEach(() => {
  vi.useFakeTimers();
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

it('starts each game with the music as its author made it, whatever a script did to it', () => {
  const stems = [{ name: 'pad', assetId: 'pad' }, { name: 'drums', assetId: 'drums', baseVolume: 0.5 }];
  audioManager.setAdaptiveMusic('own', stems, { initialIntensity: 0.6 });
  useEditorStore.setState({ adaptiveMusicIntensity: 0.6 });
  const heard = () => [...sounding].map(({ clip, gain }) => [clip, gain()]).toSorted();
  startGameSounds();
  const authored = heard();
  expect(authored.map(([clip]) => clip)).toEqual(['drums', 'pad', 'song']);

  const changes = [
    () => { audioManager.setMusicIntensity('own', 1); },
    // `forge.audio.loadStems` sets the same track up anew.
    () => { audioManager.setAdaptiveMusic('own', [{ name: 'bang', assetId: 'bang' }]); },
    () => { audioManager.stopAdaptiveMusic('own'); },
  ];
  for (const change of changes) {
    change();
    useEditorStore.getState().setAdaptiveMusicIntensity(1);
    expect(heard()).not.toEqual(authored);
    stopGameSounds();
    expect(audible()).toEqual([]);
    expect(audioManager.getMusicIntensity('own')).toBe(0.6);
    expect(useEditorStore.getState().adaptiveMusicIntensity).toBe(0.6);
    startGameSounds();
    expect(heard()).toEqual(authored);
  }
});

it('holds a fade with Pause, and ends it after what was left of it', () => {
  startGameSounds();
  audioManager.fadeOut('music', 5000);
  vi.advanceTimersByTime(3000);
  pauseGameSounds();
  pauseGameSounds();
  vi.advanceTimersByTime(60_000);
  expect(audible()).toEqual(['song']);
  startGameSounds();
  vi.advanceTimersByTime(1999);
  expect(audible()).toEqual(['song']);
  vi.advanceTimersByTime(1);
  expect(audible()).toEqual([]);
});

it('holds a fade that begins during Pause', () => {
  startGameSounds();
  pauseGameSounds();
  audioManager.fadeOut('music', 5000);
  vi.advanceTimersByTime(60_000);
  expect(audible()).toEqual(['song']);
  startGameSounds();
  vi.advanceTimersByTime(5000);
  expect(audible()).toEqual([]);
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
