/**
 * The editor's reconstituted Play frame (#10375). The merge itself is in
 * `lib/scripting/playTickFrames.ts`, which the published-game player shares.
 *
 * Every consumer downstream of `firePlayTick` — the script runner's worker tick
 * and the record/replay bus — reads a FULL frame, so the delta is merged here
 * and nothing downstream has to know about deltas.
 *
 * The snapshot is forgotten on every transition out of Play (`useEngineEvents`,
 * on `ENGINE_MODE_CHANGED`) and whenever the engine is reset or re-initialised
 * (`resetEngine` in `useEngine.ts`, and the hub's callback registration): a
 * recovered engine starts from an empty cache and emits no mode event, so a
 * snapshot left over from before the crash would have its full first frame
 * merged ONTO it and never lose an entity that no longer exists (Sentry review
 * on #10390).
 *
 * `useEngine.ts` has to reset the snapshot, and `gameEvents.ts` is reached from
 * `useEngine.ts` only through a cycle (`gameEvents -> useScriptRunner /
 * renderErrorEvents -> useEngine`), so the state lives here where both can
 * import it without one.
 */
import { createPlayTickFrames } from '@/lib/scripting/playTickFrames';

export type { PlayTickDeltaPayload, PlayTickFrame } from '@/lib/scripting/playTickFrames';

const frames = createPlayTickFrames();

/**
 * Forget the reconstituted frame, so the next delta is treated as a keyframe.
 *
 * Called on every transition out of Play, on engine reset/recovery, when the
 * hub registers its callback against a (re)initialised engine, and by tests.
 */
export const resetPlayTickSnapshot = frames.reset;

/**
 * Take a full frame. The engine has no caller for `PLAY_TICK` today, but the
 * wire shape is still declared and this keeps a build that sends full frames
 * working.
 */
export const replacePlayTickSnapshot = frames.replace;

/** Merge one delta onto the snapshot and return the full frame. */
export const mergePlayTickDelta = frames.merge;
