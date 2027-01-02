/** State for the authoritative named-project replacement handshake.
 * A scene name is not identity: two projects (or two requests) may have the
 * same name. Only the exact engine receipt followed by its graph can confirm.
 */
export const CLOSED_GENERATION_PROJECT = {
  pendingGenerationProjectRevision: null,
  pendingGenerationSceneRequestId: null,
  generationSceneLoadedRequestId: null,
  confirmedGenerationProjectRevision: null,
  confirmedGenerationSceneRequestId: null,
} as const;
