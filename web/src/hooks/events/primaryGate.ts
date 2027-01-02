/**
 * Entity gate for engine events that write "the primary entity's X".
 *
 * Several inbound handlers route a payload straight into a `primary*` store
 * field without checking WHICH entity it describes. That was survivable while
 * the only emitter was a selection-gated one, because then the engine only ever
 * sent the selected entity's state. It stops being survivable the moment
 * anything emits for a non-selected entity — and the undo/redo re-report drain
 * (`ComponentResync`, #9290/#9291) does exactly that, as does restoring a
 * snapshot, which re-reports every component of the entity being brought back.
 *
 * Writing a foreign payload into `primaryMaterial` / `primaryLight` /
 * `primaryShaderEffect` / `primaryTransform` is destructive rather than merely
 * wrong: the inspectors edit with `update*(primaryId, { ...primaryX, ...patch })`,
 * so the next slider move writes the FOREIGN body onto the selected entity. That
 * is the same corruption `applyPrimaryPhysics` in `physicsEvents.ts` already
 * guards against; this is that guard, generalized.
 *
 * Viewport selection resolves one microtask late
 * — `useEngineEvents` routes SELECTION_CHANGED through `createSelectionBatcher`,
 * which coalesces via `queueMicrotask`, while these events are handled
 * synchronously in the same tick — so on a viewport pick the store still reports
 * the PREVIOUS primary when the newly-selected entity's state arrives. Re-check
 * on a microtask of our own, queued after the batcher's, but only when the
 * synchronous description boundary already names this entity. A foreign or
 * pre-description event must never be deferred into a later description.
 */

import { useEditorStore } from '@/stores/editorStore';

/**
 * Is `entityId` the primary selection, and do the `primary*` fields already describe it?
 * Right after a click they still describe the object before (`describedId`). A report that
 * comes in between is dropped, because the engine's answer to the click reports everything
 * again (#10665).
 */
interface PendingDescription {
  entityId: string;
  revision: number;
  reports: Array<() => void>;
}

let pending: PendingDescription | null = null;

/**
 * Run `apply` only for the current description and matching primary selection.
 * Queue reports for that description in arrival order while the viewport's
 * selection batch catches up; a newer description, even of the same entity,
 * invalidates the older queue.
 */
export function applyWhenPrimary(entityId: string, apply: () => void): void {
  const { primaryId, describedId, descriptionRevision } = useEditorStore.getState();
  if (describedId !== entityId) return;
  if (pending?.entityId === entityId && pending.revision === descriptionRevision) {
    pending.reports.push(apply);
    return;
  }
  if (primaryId === entityId) {
    apply();
    return;
  }

  const batch = { entityId, revision: descriptionRevision, reports: [apply] };
  pending = batch;
  queueMicrotask(() => {
    if (pending !== batch) return;
    try {
      for (const report of batch.reports) {
        const now = useEditorStore.getState();
        if (now.primaryId !== entityId || now.describedId !== entityId || now.descriptionRevision !== batch.revision) break;
        report();
      }
    } finally {
      if (pending === batch) pending = null;
    }
  });
}
