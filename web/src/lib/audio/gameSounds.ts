/**
 * The sounds of a running game: those with Autoplay start with Play, Pause holds every sound,
 * and Stop ends them all (#10673). If the browser blocks sound until a click or a key,
 * `audioManager` waits for one and the sounds that were started begin then.
 */
import { useEditorStore } from '@/stores/editorStore';
import type { AudioData } from '@/stores/slices/types';
import { audioManager } from './audioManager';
import type { SceneMusic } from './sceneMusic';

let running = false;
/** The music as its author set it up, by track. What a script sets up goes with the game. */
let ownTracks: ReadonlyMap<string, Parameters<typeof audioManager.setAdaptiveMusic>> = new Map();
/** What the inspector shows of it. */
let ownShown: SceneMusic = { musicSegments: [], currentMusicSegment: '', adaptiveMusicIntensity: 0 };

function shownMusic(): SceneMusic {
  const { adaptiveMusicIntensity, musicSegments, currentMusicSegment } = useEditorStore.getState();
  return { adaptiveMusicIntensity, musicSegments, currentMusicSegment };
}

/** The music to save: that of the author, whatever a running game has made of it. */
export const authoredMusic = (): SceneMusic => (running ? ownShown : shownMusic());

function rememberMusic(): void {
  ownTracks = new Map(audioManager.getAdaptiveTracks().map((trackId) => [trackId, audioManager.getAdaptiveMusic(trackId)!]));
  ownShown = shownMusic();
}

/** A scene was opened. Its music takes the place of the last one's, and is silent until Play or a click on a segment. */
export function openSceneMusic(): void {
  for (const trackId of audioManager.getAdaptiveTracks()) audioManager.stopAdaptiveMusic(trackId);
  const { musicSegments: segments, currentMusicSegment: segment, adaptiveMusicIntensity: initialIntensity } = shownMusic();
  const current = segments.find(({ name }) => name === segment);
  if (current) audioManager.setAdaptiveMusic('default', current.stems, { initialIntensity, segments, segment, start: false });
  if (running) rememberMusic();
}

type Sounds = Readonly<Record<string, AudioData>>;

/** Those of the open scene, without what is left of deleted objects. */
function soundsOfOpenScene(): Sounds {
  const { entityAudio, sceneGraph } = useEditorStore.getState();
  return Object.fromEntries(Object.entries(entityAudio).filter(([entityId]) => Object.hasOwn(sceneGraph.nodes, entityId)));
}

function begin(sounds: Sounds): void {
  for (const trackId of ownTracks.keys()) audioManager.playAdaptiveMusic(trackId);
  for (const [entityId, audio] of Object.entries(sounds)) {
    if (audio.autoplay && audio.assetId) audioManager.play(entityId);
  }
}

function end(sounds: Sounds): void {
  // A script can have changed the stems, the segment and the intensity. Setting music up starts it, so this comes first.
  for (const setup of ownTracks.values()) audioManager.setAdaptiveMusic(...setup);
  useEditorStore.setState(ownShown);
  audioManager.stopAll();
  for (const trackId of audioManager.getAdaptiveTracks()) {
    if (!ownTracks.has(trackId)) audioManager.stopAdaptiveMusic(trackId);
  }
  // A script can have faded a sound out, or changed its speed.
  for (const [entityId, audio] of Object.entries(sounds)) {
    audioManager.setVolume(entityId, audio.volume);
    audioManager.setPitch(entityId, audio.pitch);
  }
}

/** Play has started, or goes on after a pause. */
export function startGameSounds(): void {
  if (running) {
    audioManager.resumeAll();
    return;
  }
  running = true;
  rememberMusic();
  begin(soundsOfOpenScene());
}

/**
 * The running game begins again, or goes to another level: end what plays, and start what has Autoplay.
 * @param sounds Those of the level, when it is not the open scene. They must be ready to play.
 */
export function restartGameSounds(sounds: Sounds = soundsOfOpenScene()): void {
  if (!running) return;
  end(sounds);
  begin(sounds);
}

export function pauseGameSounds(): void {
  if (running) audioManager.pauseAll();
}

export function stopGameSounds(): void {
  // Without this, opening the editor would end the preview of a sound.
  if (!running) return;
  running = false;
  end(soundsOfOpenScene());
}
