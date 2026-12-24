/** What a scene consists of, as text, to tell whether two are the same (#10600). */

import { canonical } from '@/lib/utils/canonicalJson';

const entityId = (entity: unknown) => String((entity as { entityId?: unknown } | null)?.entityId ?? '');

/**
 * The same text for the same scene, also after the database has stored it, which changes the
 * order of the keys. Neither does the order of the entities count: the engine does not promise
 * one. It also adds `gameUi: null` to whatever it exports.
 */
export function sceneContent(scene: object): string {
  const { gameUi, entities, ...rest } = scene as { gameUi?: unknown; entities?: unknown };
  return canonical({
    ...rest,
    ...(gameUi == null ? {} : { gameUi }),
    ...(entities === undefined ? {}
      : { entities: Array.isArray(entities) ? [...entities].sort((a, b) => (entityId(a) < entityId(b) ? -1 : 1)) : entities }),
  });
}

/** Whether two scenes are the same. `null` is an empty one. */
export const isSameScene = (a: object | null, b: object | null): boolean =>
  a === b || (a !== null && b !== null && (JSON.stringify(a) === JSON.stringify(b) || sceneContent(a) === sceneContent(b)));
