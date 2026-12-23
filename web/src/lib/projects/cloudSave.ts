/** Saving a project to the cloud (#10600). See `specs/2026-12-23-project-scenes-in-the-cloud.md`. */

import { applyArrangementToSceneData } from '@/lib/music/arrangementStore';
import type { MusicArrangement } from '@/lib/music/arrangementTypes';
import { hasStoredProjectScenes, loadProjectScenes, type ProjectScenes, type SceneEntry, type SceneFileData } from '@/lib/scenes/sceneManager';
import { SceneListError, sceneListTab } from '@/lib/scenes/sceneListTab';
import { readSceneId, splitProjectSet } from '@/lib/scenes/sceneSetKeys';
import { useScenesOnlyHereStore } from '@/stores/scenesOnlyHereStore';
import { cloudSession, forEachParallel, rebaseOn, writeNote, type CloudSession, type NewestSave } from './cloudScenes';
import { SCENE_LIMITS } from './limits';
import { cutName, hasUnstorableText, type SceneItem } from './sceneList';
import { sceneVersion } from './sceneVersion';

export interface CloudSaveResult {
  ok: boolean;
  savedAt?: string;
  error?: string;
  /** What to tell the author, on success as well. */
  message?: string;
  /** Saved, but other scenes that the cloud lacks were left out. */
  isPartial?: boolean;
  /** Which scenes the cloud has in another version than the author: these, or all but the open one. */
  leftOut?: 'others' | string[];
  /** The number of this save. Missing when a server from before has stored it. */
  revision?: number;
  /** The project was saved in another tab or on another computer since. The author decides. */
  conflict?: {
    /** Pass it to `replaceNewerSave` to replace that save. */
    newest: NewestSave;
    /** The open scene as the author has it. No one else has it yet. */
    mine: SceneEntry;
  };
}

/** A failure with a text for the author. */
class SaveError extends Error {}

const TRY_AGAIN = 'Your project was not saved to the cloud. What was saved before is unchanged.';

async function send(url: string, body: string, tooBig: string): Promise<Response> {
  if (new TextEncoder().encode(body).length > SCENE_LIMITS.bytesPerRequest) throw new SaveError(tooBig);
  const response = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body });
  if (response.status === 413) {
    // Vercel has no text for the author. Ours says which limit it was.
    const answer = await response.json().catch(() => null) as { code?: string; error?: string } | null;
    throw new SaveError(answer?.error && ['PROJECT_TOO_BIG', 'STORAGE_FULL'].includes(answer.code ?? '') ? `${TRY_AGAIN} ${answer.error}` : tooBig);
  }
  if (response.status === 401) throw new SaveError(`${TRY_AGAIN} You are signed out. Sign in in another tab, then save again.`);
  if (response.status === 429) throw new SaveError(`${TRY_AGAIN} You saved very often. Wait a minute, then save again.`);
  return response;
}

const tooBig = (name: string, isWithProject = false) =>
  `${TRY_AGAIN} The scene ${quoted(name)} is too big${isWithProject ? ', together with the menus and conversations of the project' : ''}. `
  + `Split it into smaller scenes, ${isWithProject ? 'remove large terrains and meshes, or shorten its menus and conversations' : 'or remove large terrains and meshes'}.`;

/** Which part of a scene holds text that the database refuses, in words for the author. */
function describeUnstorable(scene: { entities?: unknown }): string {
  const object = (Array.isArray(scene.entities) ? scene.entities as unknown[] : []).find((entity) => hasUnstorableText(JSON.stringify(entity)));
  const name = (object as { name?: unknown } | undefined)?.name;
  return typeof name === 'string' ? ` in the object "${name.slice(0, 40).replace(/[\0\uD800-\uDFFF]/g, '?')}"` : '';
}

const badText = (what: string) =>
  `${TRY_AGAIN} ${what} has text that cannot be stored: an invisible character (NUL) or half of an emoji. It often comes from pasted text. `
  + 'Look in names, texts and scripts, delete it and type it again.';

const quoted = (name: string) => `"${cutName(name, 40)}"`;

/** What this tab saves. `list` is `null` when it has no list that it may use. */
interface Taken {
  sceneData: SceneFileData;
  mine: SceneEntry;
  list: ProjectScenes | null;
  before: SceneEntry | null;
  /** Why there is no list, for the author. */
  reason: string;
}

/**
 * The scenes as they are at this moment, with the open one as it was exported. Nothing is
 * stored in the browser yet: the server can refuse the save, and the list there is every tab's.
 */
function take(projectId: string, name: string, sceneData: SceneFileData): Taken {
  const openId = readSceneId(sceneData);
  const { scene } = splitProjectSet(sceneData);
  const now = new Date().toISOString();
  const fresh: SceneEntry = { id: openId ?? 'open', name, isStartScene: false, data: scene, createdAt: now, updatedAt: now };
  try {
    const stored = loadProjectScenes(projectId);
    const before = stored.scenes.find(({ id }) => id === openId) ?? null;
    if (before === null) return { sceneData, mine: fresh, list: null, before, reason: 'The open scene is not in the list of scenes. Reload the page.' };
    const mine = { ...before, data: scene, updatedAt: now };
    return { sceneData, mine, before, reason: '', list: { ...stored, scenes: stored.scenes.map((entry) => (entry === before ? mine : entry)) } };
  } catch (error) {
    console.error('[Scenes] The scene list of this browser is not used for this save:', error);
    return {
      sceneData, mine: { ...fresh, name: sceneListTab(projectId)?.open?.name ?? name }, list: null, before: null,
      reason: error instanceof SceneListError ? error.message : 'The list of scenes in this browser cannot be read. Reload the page.',
    };
  }
}

async function saveAll(session: CloudSession, { sceneData, mine, list, before, reason }: Taken): Promise<CloudSaveResult> {
  const { projectId } = session;
  const openId = readSceneId(sceneData);
  // Without a list this only finds out who has saved, or stores the open scene when nothing else fits here.
  if (list !== null && list.scenes.length > SCENE_LIMITS.scenes) {
    throw new SaveError(`${TRY_AGAIN} A project can have at most ${SCENE_LIMITS.scenes} scenes, and this one has ${list.scenes.length}. Delete some in the Scene Browser.`);
  }
  if (hasUnstorableText(JSON.stringify(sceneData))) {
    throw new SaveError(badText(hasUnstorableText(JSON.stringify(mine.data))
      ? `The scene ${quoted(mine.name)}${describeUnstorable(mine.data as { entities?: unknown })}` : 'A menu, HUD or conversation of the project'));
  }
  const versions = new Map<string, string>();
  const openVersion = await sceneVersion(mine.data!);
  const byVersion = new Map<string, { name: string; data: SceneFileData }>();
  let scenes: SceneItem[] | undefined;
  if (list !== null) {
    scenes = [];
    for (const entry of list.scenes) {
      if (hasUnstorableText(JSON.stringify([entry.name, entry.data]))) {
        throw new SaveError(badText(`The scene ${quoted(entry.name.replace(/[\0\uD800-\uDFFF]/g, '?'))}${describeUnstorable({ ...entry.data })}`));
      }
      const version = entry === mine ? openVersion : entry.data === null ? null : await sceneVersion(entry.data);
      if (version !== null) {
        versions.set(entry.id, version);
        // The open one goes with the save itself.
        if (version !== openVersion) byVersion.set(version, { name: entry.name, data: entry.data! });
      }
      scenes.push({ id: entry.id, name: cutName(entry.name), isStart: entry.isStartScene, version });
    }
  }

  let isUpdating = false;
  const store = (wanted: string[]) => {
    isUpdating = false;
    return forEachParallel(wanted, async (version) => {
      const { name: sceneName, data } = byVersion.get(version)!;
      const response = await send(`/api/projects/${projectId}/scenes/${version}`, JSON.stringify({ data }), tooBig(sceneName));
      // A server from before has no such address, and answers with a page. Ours says it in JSON.
      if (response.status === 404 && !response.headers.get('content-type')?.includes('json')) {
        isUpdating = true;
        return;
      }
      if (!response.ok) throw new SaveError(`${TRY_AGAIN} The scene ${quoted(sceneName)} could not be sent. Try again.`);
      session.known.add(version);
    });
  };
  await store([...byVersion.keys()].filter((version) => !session.known.has(version)));

  const saveId = crypto.randomUUID();
  // It can take another turn after a lost answer, and one after content that the cloud has cleaned up.
  for (let turn = 0; turn < 4; turn += 1) {
    session.unconfirmed.add(saveId);
    const response = await send(
      `/api/projects/${projectId}`,
      JSON.stringify({ sceneData, baseRevision: session.revision, baseUpdatedAt: session.updatedAt, saveId, openVersion, scenes }),
      tooBig(mine.name, true),
    );
    const answer = await response.json().catch(() => null) as {
      saveRevision?: number; updatedAt?: string; code?: string;
      details?: { saveRevision?: number; saveId?: string | null; updatedAt?: string; versions?: string[] };
    } | null;
    if (response.ok && answer?.saveRevision !== undefined) {
      const isFirst = !session.hasList && scenes !== undefined && scenes.length > 1;
      session.unconfirmed.clear();
      session.known.add(openVersion);
      const tab = sceneListTab(projectId);
      rebaseOn(session, { revision: answer.saveRevision, updatedAt: Date.parse(answer.updatedAt ?? '') }, (stored) => ({
        ...stored,
        // Unless a later version is there: the author has gone on to another scene since, or the
        // list has one that this tab has not opened.
        scenes: stored.scenes.map((entry) => {
          if (entry.id !== openId || entry.updatedAt !== before?.updatedAt) return entry;
          if (tab?.open?.id === entry.id) {
            if (tab.open.seen !== entry.updatedAt) return entry;
            tab.open = { ...tab.open, seen: mine.updatedAt, data: mine.data };
          }
          return { ...entry, data: mine.data, updatedAt: mine.updatedAt };
        }),
      }));
      const savedAt = answer.updatedAt ?? new Date().toISOString();
      const { withoutRoom } = useScenesOnlyHereStore.getState();
      const leftOut = withoutRoom.length === 0 ? '' : `Left out: the other version, only in this browser, of ${withoutRoom.map(({ name: other }) => quoted(other)).join(', ')}. `
        + 'See the Scene Browser.';
      if (scenes === undefined) {
        return {
          ok: true, savedAt, isPartial: true, leftOut: 'others', revision: answer.saveRevision,
          message: isUpdating ? `${BY_OLD_SERVER} ${leftOut}`.trim() : `Only the open scene, ${quoted(mine.name)}, and the menus and conversations were saved. Changes to other scenes are not in the cloud. ${reason} ${leftOut}`.trim(),
        };
      }
      session.hasList = true;
      writeNote(projectId, { versions: Object.fromEntries(versions) });
      const message = [
        isFirst ? `All ${scenes.length} scenes of this project are now in the cloud. Until now it had only the open one.` : '',
        leftOut === '' ? '' : `The project was saved, but not everything that this browser has. ${leftOut}`,
      ].filter(Boolean).join(' ');
      return { ok: true, savedAt, revision: answer.saveRevision, ...(leftOut === '' ? {} : { isPartial: true, leftOut: withoutRoom.map(({ id }) => id) }), ...(message === '' ? {} : { message }) };
    }
    if (response.ok) {
      // A server from before, while a release is rolled out or back. It has stored the open scene and nothing else.
      session.unconfirmed.clear();
      session.updatedAt = Date.parse(answer?.updatedAt ?? '');
      return { ok: true, savedAt: answer?.updatedAt ?? new Date().toISOString(), isPartial: true, leftOut: 'others', message: BY_OLD_SERVER };
    }
    // From 500 on, nobody knows whether it was stored.
    if (response.status < 500) session.unconfirmed.delete(saveId);
    const { details } = answer ?? {};
    if (answer?.code === 'SCENES_MISSING') {
      await store((details?.versions ?? []).filter((version) => byVersion.has(version)));
      // The open scene can be saved all the same, and the list stays as it is.
      if (isUpdating) scenes = undefined;
    } else if (answer?.code === 'SAVE_CONFLICT' && details?.saveRevision !== undefined) {
      const newest = { revision: details.saveRevision, updatedAt: Date.parse(details.updatedAt ?? '') };
      if (!details.saveId || !session.unconfirmed.has(details.saveId)) return { ok: false, error: 'conflict', conflict: { newest, mine } };
      // It was this tab's own.
      rebaseOn(session, newest);
    } else if (answer?.code === 'SCENES_REQUIRED' && isUpdating) {
      throw new SaveError(`${TRY_AGAIN} SpawnForge is being updated. Your scenes are safe in this browser. Save again in a few minutes.`);
    } else if (answer?.code === 'SCENES_REQUIRED') {
      throw new SaveError(`${TRY_AGAIN} The cloud has another scene open than you, and this browser has no room for the list of scenes that would tell it so. `
        + 'Download this scene as a file, free up browser storage and reload the page.');
    } else {
      break;
    }
  }
  throw new SaveError(`${TRY_AGAIN} The server could not store it. Try again.`);
}

/** The author has seen that there is a newer save, and wants theirs instead. Their next save replaces it. */
export function replaceNewerSave(projectId: string, newest: NewestSave): void {
  const session = cloudSession(projectId);
  if (session) rebaseOn(session, newest);
}

const BY_OLD_SERVER = 'Only the open scene, and the menus and conversations, were saved, because SpawnForge is being updated. '
  + 'Your other scenes are safe in this browser. Save again in a few minutes to store them, too.';

/** Whether this browser has scenes besides the open one. */
function hasOtherScenes(projectId: string): boolean {
  try {
    return hasStoredProjectScenes(projectId) && loadProjectScenes(projectId).scenes.length > 1;
  } catch {
    return false;
  }
}

/** A server from before, which stores the open scene and nothing else. */
async function saveOpenScene(projectId: string, sceneData: unknown): Promise<CloudSaveResult> {
  const res = await fetch(`/api/projects/${projectId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sceneData }),
  });
  if (res.ok) {
    return { ok: true, savedAt: new Date().toISOString(), ...(hasOtherScenes(projectId) ? { isPartial: true, leftOut: 'others' as const, message: BY_OLD_SERVER } : {}) };
  }
  const text = await res.text().catch(() => '');
  return {
    ok: false,
    error: `Server returned ${res.status}${text ? `: ${text}` : ''}`,
    ...(text.includes('EDITOR_OUTDATED') ? {
      message: `${TRY_AGAIN} SpawnForge was updated since you opened this page. Download the open scene as a file if it has changes, then reload the page.`,
    } : {}),
  };
}

/** Saves of this tab run one after another: the next one is based on the last. */
let last: Promise<unknown> = Promise.resolve();

/**
 * Save the open scene, and all other scenes of the project that have changed.
 *
 * @param projectId - The project's database ID
 * @param name - The name of the open scene, for messages. The project keeps its own, which the dashboard changes (#10669).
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
    const taken = take(projectId, name, sceneData as SceneFileData);
    run = () => saveAll(session, taken);
  } else {
    run = () => saveOpenScene(projectId, sceneData);
  }
  const result = last.then(run).catch((error: unknown): CloudSaveResult => ({
    ok: false,
    error: error instanceof Error ? error.message : 'Network error',
    message: error instanceof SaveError ? error.message : `${TRY_AGAIN} Check your connection and try again.`,
  }));
  last = result;
  return result;
}
