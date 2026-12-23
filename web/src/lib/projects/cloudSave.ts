/** Saving a project to the cloud (#10600). See `specs/2026-12-23-project-scenes-in-the-cloud.md`. */

import { applyArrangementToSceneData } from '@/lib/music/arrangementStore';
import type { MusicArrangement } from '@/lib/music/arrangementTypes';
import {
  hasStoredProjectScenes, loadProjectScenes, saveOpenedProjectScenes, type ProjectScenes, type SceneFileData,
} from '@/lib/scenes/sceneManager';
import { readSceneId, splitProjectSet } from '@/lib/scenes/sceneSetKeys';
import { cloudSession, forEachParallel, writeNote, type CloudSession } from './cloudScenes';
import { SCENE_LIMITS } from './limits';
import { MAX_SCENE_NAME_LENGTH, type SceneItem } from './sceneList';
import { sceneVersion } from './sceneVersion';

export interface CloudSaveResult {
  ok: boolean;
  savedAt?: string;
  error?: string;
  /** What to tell the author, on success as well. */
  message?: string;
  /** The project was saved in another tab or on another computer since. The author decides. */
  conflict?: {
    /** Pass it to `replaceNewerSave` to replace that save. */
    revision: number;
    /** Whether this browser could store the author's version of the scenes. */
    kept: boolean;
  };
}

/** A failure with a text for the author. */
class SaveError extends Error {}

const TRY_AGAIN = 'Your project was not saved to the cloud. What was saved before is unchanged.';

async function send(url: string, body: string, tooBig: string): Promise<Response> {
  if (new TextEncoder().encode(body).length > SCENE_LIMITS.bytesPerRequest) throw new SaveError(tooBig);
  const response = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body });
  if (response.status === 413) {
    // Vercel has no code. Ours say which limit it was.
    const answer = await response.json().catch(() => null) as { code?: string; error?: string } | null;
    throw new SaveError(answer?.error && ['PROJECT_TOO_BIG', 'PROJECT_FULL'].includes(answer.code ?? '')
      ? `${TRY_AGAIN} ${answer.error} ${answer.code === 'PROJECT_FULL' ? 'Wait an hour, then save again, or make scenes smaller.' : 'Make scenes smaller, or delete some.'}`
      : tooBig);
  }
  if (response.status === 401) throw new SaveError(`${TRY_AGAIN} You are signed out. Sign in in another tab, then save again.`);
  if (response.status === 429) throw new SaveError(`${TRY_AGAIN} You saved very often. Wait a minute, then save again.`);
  return response;
}

const tooBig = (name: string, more = '') =>
  `${TRY_AGAIN} The scene "${name.slice(0, 40)}" is too big${more}. Split it into smaller scenes, or remove large terrains and meshes.`;

/** The scenes as they are at this moment, with the open one as it was exported. */
function takeList(projectId: string, sceneData: SceneFileData): { list: ProjectScenes | null; kept: boolean } {
  const openId = readSceneId(sceneData);
  try {
    if (openId === null || !hasStoredProjectScenes(projectId)) return { list: null, kept: false };
    const stored = loadProjectScenes(projectId);
    if (!stored.scenes.some(({ id }) => id === openId)) return { list: null, kept: false };
    const { scene } = splitProjectSet(sceneData);
    const list = {
      ...stored,
      scenes: stored.scenes.map((entry) => (entry.id === openId ? { ...entry, data: scene, updatedAt: new Date().toISOString() } : entry)),
    };
    try {
      saveOpenedProjectScenes(list, projectId);
      return { list, kept: true };
    } catch (error) {
      console.error('[Scenes] The scene could not be stored in this browser before saving to the cloud:', error);
      return { list, kept: false };
    }
  } catch (error) {
    console.error('[Scenes] The scene list could not be read for saving to the cloud:', error);
    return { list: null, kept: false };
  }
}

interface Save { session: CloudSession; name: string; sceneData: SceneFileData; list: ProjectScenes | null; kept: boolean }

async function saveAll({ session, name, sceneData, list, kept }: Save): Promise<CloudSaveResult> {
  const { projectId } = session;
  const openId = readSceneId(sceneData);
  if (list === null && session.complete) {
    throw new SaveError(`${TRY_AGAIN} The list of its scenes could not be read from this browser's storage. Reload the page.`);
  }
  if (list !== null && session.complete && list.scenes.length > SCENE_LIMITS.scenes) {
    throw new SaveError(`${TRY_AGAIN} A project can have at most ${SCENE_LIMITS.scenes} scenes, and this one has ${list.scenes.length}. Delete some in the Scene Browser.`);
  }
  const versions = new Map<string, string>();
  const byVersion = new Map<string, { name: string; data: SceneFileData }>();
  let scenes: SceneItem[] | undefined;
  if (list !== null && session.complete) {
    scenes = [];
    for (const entry of list.scenes) {
      const version = entry.data === null ? null : await sceneVersion(entry.data);
      if (version !== null) {
        versions.set(entry.id, version);
        if (entry.id !== openId) byVersion.set(version, { name: entry.name, data: entry.data! });
      }
      scenes.push({
        id: entry.id, name: entry.name.slice(0, MAX_SCENE_NAME_LENGTH), isStart: entry.isStartScene, version: entry.id === openId ? null : version,
      });
    }
  }

  const store = (wanted: string[]) => forEachParallel(wanted, async (version) => {
    const { name: sceneName, data } = byVersion.get(version)!;
    const response = await send(`/api/projects/${projectId}/scenes/${version}`, JSON.stringify({ data }), tooBig(sceneName));
    if (!response.ok) throw new SaveError(`${TRY_AGAIN} The scene "${sceneName.slice(0, 40)}" could not be sent. Try again.`);
    session.known.add(version);
  });
  await store([...byVersion.keys()].filter((version) => !session.known.has(version)));

  const saveId = crypto.randomUUID();
  const openName = list?.scenes.find(({ id }) => id === openId)?.name ?? name;
  // It can take another turn after a lost answer, and one after content that the cloud has cleaned up.
  for (let turn = 0; turn < 4; turn += 1) {
    session.unconfirmed.add(saveId);
    const response = await send(
      `/api/projects/${projectId}`, JSON.stringify({ name, sceneData, baseRevision: session.revision, saveId, scenes }),
      tooBig(openName, ', together with the menus and conversations of the project'),
    );
    const answer = await response.json().catch(() => null) as
      { saveRevision?: number; updatedAt?: string; code?: string; details?: { saveRevision?: number; saveId?: string | null; versions?: string[] } } | null;
    if (response.ok && answer?.saveRevision !== undefined) {
      const isFirst = !session.hasList && scenes !== undefined && byVersion.size > 0;
      session.revision = answer.saveRevision;
      session.unconfirmed.clear();
      if (scenes !== undefined) {
        session.hasList = true;
        writeNote(projectId, { revision: session.revision, versions: Object.fromEntries(versions) });
      }
      return {
        ok: true,
        savedAt: answer.updatedAt ?? new Date().toISOString(),
        ...(isFirst ? { message: `All ${scenes!.length} scenes of this project are now in the cloud. Until now it had only the open one.` } : {}),
      };
    }
    // From 500 on, nobody knows whether it was stored.
    if (response.status < 500) session.unconfirmed.delete(saveId);
    if (answer?.code === 'SCENES_MISSING') {
      const missing = (answer.details?.versions ?? []).filter((version) => byVersion.has(version));
      await store(missing);
    } else if (answer?.code === 'SAVE_CONFLICT' && answer.details?.saveRevision !== undefined) {
      const { saveRevision, saveId: theirs } = answer.details;
      if (!theirs || !session.unconfirmed.has(theirs)) {
        return { ok: false, error: 'conflict', conflict: { revision: saveRevision, kept: kept && session.complete } };
      }
      session.revision = saveRevision;
    } else {
      break;
    }
  }
  throw new SaveError(`${TRY_AGAIN} The server could not store it. Try again.`);
}

/** The author has seen that there is a newer save, and wants theirs instead. Their next save replaces it. */
export function replaceNewerSave(projectId: string, revision: number): void {
  const session = cloudSession(projectId);
  if (session) session.revision = revision;
}

/** A server from before, which stores the open scene and nothing else. */
async function saveOpenScene(projectId: string, name: string, sceneData: unknown): Promise<CloudSaveResult> {
  const res = await fetch(`/api/projects/${projectId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, sceneData }),
  });
  if (res.ok) return { ok: true, savedAt: new Date().toISOString() };
  const text = await res.text().catch(() => '');
  return { ok: false, error: `Server returned ${res.status}${text ? `: ${text}` : ''}` };
}

/** Saves of this tab run one after another: the next one is based on the last. */
let last: Promise<unknown> = Promise.resolve();

/**
 * Save the open scene, and all other scenes of the project that have changed.
 *
 * @param projectId - The project's database ID
 * @param name - Scene/project name to store
 * @param sceneJson - Serialized scene JSON string from the engine
 * @param arrangement - The music arrangement to persist alongside the scene (#9854), under a
 *   namespaced key in the same `sceneData`; `null`/empty leaves no arrangement behind.
 * @returns What happened. Never throws.
 */
export async function saveSceneToCloud(
  projectId: string,
  name: string,
  sceneJson: string,
  arrangement: MusicArrangement | null = null,
): Promise<CloudSaveResult> {
  let sceneData: unknown;
  try {
    sceneData = JSON.parse(sceneJson);
  } catch {
    return { ok: false, error: 'Invalid scene JSON — could not parse before cloud save' };
  }

  // Only merge when the parsed scene is an object (it always is for a real
  // engine export); a non-object scene is passed through untouched.
  const isScene = typeof sceneData === 'object' && sceneData !== null && !Array.isArray(sceneData);
  if (isScene) sceneData = applyArrangementToSceneData(sceneData as Record<string, unknown>, arrangement);

  const session = cloudSession(projectId);
  let run: () => Promise<CloudSaveResult>;
  if (session && isScene) {
    // Now, because the author can go on to another scene while this save waits or runs.
    const taken = takeList(projectId, sceneData as SceneFileData);
    run = () => saveAll({ session, name, sceneData: sceneData as SceneFileData, ...taken });
  } else {
    run = () => saveOpenScene(projectId, name, sceneData);
  }
  const result = last.then(run).catch((error: unknown): CloudSaveResult => ({
    ok: false,
    error: error instanceof Error ? error.message : 'Network error',
    message: error instanceof SaveError ? error.message : `${TRY_AGAIN} Check your connection and try again.`,
  }));
  last = result;
  return result;
}
