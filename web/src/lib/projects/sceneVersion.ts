/** Which version of a scene this is (#10600): the SHA-256 of its content. */

import { sceneContent } from '@/lib/scenes/sceneContent';

/** The same for the same scene; see `sceneContent`. */
export async function sceneVersion(scene: object): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sceneContent(scene)));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
