/** Which version of a scene this is (#10600): the SHA-256 of its content. */

import { canonical } from '@/lib/utils/canonicalJson';

const entityId = (entity: unknown) => String((entity as { entityId?: unknown } | null)?.entityId ?? '');

/**
 * The same for the same scene, also after the database has stored it, which changes the order
 * of the keys. Neither does the order of the entities count: the engine does not promise one.
 */
export async function sceneVersion(scene: object): Promise<string> {
  const { entities } = scene as { entities?: unknown };
  const content = Array.isArray(entities)
    ? { ...scene, entities: [...entities].sort((a, b) => (entityId(a) < entityId(b) ? -1 : 1)) }
    : scene;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(content)));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
