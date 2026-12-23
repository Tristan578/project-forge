/**
 * The scripts of a published game, read from its scene. The engine reports a script only
 * for the selected entity, so a player cannot get them from there.
 *
 * Imports nothing, because the player must not bundle the editor.
 */

/** The largest script that `scriptWorker.ts` compiles. A test keeps the two numbers the same. */
export const MAX_SCRIPT_SOURCE_BYTES = 512 * 1024;

export interface SceneScript {
  entityId: string;
  source: string;
}

export interface SceneScripts {
  /** Every script that is on and can run, in the order of the scene. */
  scripts: SceneScript[];
  /** Entities whose script is on, but too large to run. */
  tooLarge: string[];
}

/** Names that would change an object's prototype, or read as inherited, when used as a key. */
const UNSAFE_IDS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** @param scene A stranger's scene. Entries that are not what the engine writes are left out. */
export function readSceneScripts(scene: unknown): SceneScripts {
  const sources = new Map<string, string>();
  for (const entity of isRecord(scene) && Array.isArray(scene.entities) ? scene.entities : []) {
    if (!isRecord(entity) || !isRecord(entity.scriptData)) continue;
    const { entityId, scriptData: { source, enabled } } = entity;
    if (typeof entityId !== 'string' || entityId === '' || UNSAFE_IDS.has(entityId)) continue;
    // Only `true` turns a script on, so one that a remix turned off stays off. As in the
    // editor, the last entity with an id counts.
    if (typeof source === 'string' && enabled === true) sources.set(entityId, source);
    else sources.delete(entityId);
  }

  const encoder = new TextEncoder();
  const result: SceneScripts = { scripts: [], tooLarge: [] };
  for (const [entityId, source] of sources) {
    // No text is shorter in bytes than in characters, so most of a huge one is not encoded.
    if (source.length > MAX_SCRIPT_SOURCE_BYTES || encoder.encode(source).length > MAX_SCRIPT_SOURCE_BYTES) {
      result.tooLarge.push(entityId);
    } else {
      result.scripts.push({ entityId, source });
    }
  }
  return result;
}
