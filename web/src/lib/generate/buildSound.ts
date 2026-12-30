import { generatedAudioSink } from '@/lib/assets/importFiles';
import { keepForDownload } from '@/lib/assets/projectAssets';
import type { BuildSound } from '@/lib/game-creation/types';
import { attachGeneratedAudio, generatedAudioAssetName, SoundNotImportedError } from '@/lib/generate/attachGeneratedAudio';
import { BUILD_STEP_HEADER } from '@/lib/tokens/buildStep';
import { useEditorStore } from '@/stores/editorStore';

/** The route itself stops after 60 seconds. */
const MAX_WAIT_MS = 70_000;

/** A sound can meet the limit of the sound route, then the one of all generation routes, whose window is 15 minutes. */
const MAX_REFUSALS = 3;
const MAX_RETRY_AFTER_S = 15 * 60;

/** @throws An AbortError when the build is cancelled first. */
async function pause(seconds: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const cancelled = () => { clearTimeout(timer); reject(signal.reason as Error); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', cancelled); resolve(); }, seconds * 1000);
    signal.addEventListener('abort', cancelled, { once: true });
  });
}

async function canBePlayed(audioBase64: string): Promise<boolean> {
  try {
    const bytes = Uint8Array.from(atob(audioBase64), (char) => char.charCodeAt(0));
    const { duration } = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(bytes.buffer);
    return duration > 0;
  } catch {
    return false;
  }
}

/**
 * Generate a sound for a running build, and put it on its object (#10035).
 *
 * The build's reservation pays, once for a step. The request is not stopped with the build:
 * its tokens are spent when it has begun, so the sound still goes to its object. Without the
 * object, as when another scene is open by then, it can be downloaded in the Assets panel.
 * A request that the rate limit refuses has cost nothing, so it is sent again when the server
 * says. That wait does stop with the build.
 *
 * @throws With a message for the person, when the object does not have the sound. An
 * AbortError when the build is cancelled during a wait.
 */
export async function generateBuildSound(
  reservationId: string,
  { stepId, prompt, durationSeconds, entityId }: BuildSound,
  signal: AbortSignal,
): Promise<{ assetId: string; assetName: string }> {
  const objectIsThere = () =>
    entityId === undefined || Object.hasOwn(useEditorStore.getState().sceneGraph.nodes, entityId);
  const request = () => {
    if (!objectIsThere()) throw new Error('its object is not in the scene.');
    return fetch('/api/generate/sfx', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [BUILD_STEP_HEADER]: `${reservationId}/${stepId}` },
      body: JSON.stringify({ prompt, durationSeconds }),
      signal: AbortSignal.timeout(MAX_WAIT_MS),
    }).catch(() => {
      throw new Error('the server did not answer. Check your token balance before you try again.');
    });
  };
  let response = await request();
  for (let refusals = 1; response.status === 429 && refusals <= MAX_REFUSALS; refusals += 1) {
    const seconds = Number(response.headers.get('Retry-After'));
    if (!(seconds > 0 && seconds <= MAX_RETRY_AFTER_S)) break;
    await pause(seconds, signal);
    response = await request();
  }
  const body = (await response.json().catch(() => ({}))) as { audioBase64?: string; message?: string; error?: string };
  if (!response.ok || !body.audioBase64) {
    throw new Error(body.message ?? body.error ?? `the server answered ${response.status}.`);
  }

  const audioBase64 = body.audioBase64;
  const refusal = !(await canBePlayed(audioBase64)) ? 'this browser cannot play it'
    : !objectIsThere() ? 'its object is no longer in the scene' : null;
  if (refusal) {
    keepForDownload({ name: generatedAudioAssetName('sfx', prompt), kind: 'audio', data: audioBase64 }, refusal);
    throw new SoundNotImportedError(refusal);
  }

  const sink = generatedAudioSink(useEditorStore.getState());
  let assetId = '';
  const assetName = attachGeneratedAudio({
    kind: 'sfx',
    prompt,
    audioBase64,
    entityId,
    sink: {
      ...sink,
      importSound: (data, name) => {
        const result = sink.importSound(data, name);
        assetId = result.assetId;
        return result;
      },
    },
  });
  return { assetId, assetName };
}
