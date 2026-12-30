/**
 * Tells the person when an undo or redo by an agent turns a script back on (#10588).
 *
 * Nobody is asked about an undo, and only the engine knows what it brings back. It says so
 * in its script events, a frame or more later.
 */
import type { SceneGraph, ScriptData } from '@/stores/slices/types';
import { showPersistentWarning } from '@/lib/toast';

const MAX_LISTED = 4;
/** The engine sends the scripts in the frames around its report of the undo. */
const AFTER_REPORT_MS = 1000;

/** `until` is infinite while the engine has not reported the undo, as in a hidden tab, which gets no frames. */
let watch: { until: number; names: string[] } | null = null;

/** Call it when an agent undoes or redoes something. */
export function watchAgentUndo(): void {
  watch = { until: Infinity, names: [] };
}

export function noteHistoryReport(): void {
  if (watch?.until === Infinity) watch.until = Date.now() + AFTER_REPORT_MS;
}

/** Call it with each script that the engine reports, before the editor takes it over. */
export function noteScriptReport(entityId: string, script: ScriptData | null, { allScripts, sceneGraph }: { allScripts: Record<string, ScriptData>; sceneGraph: SceneGraph }): void {
  if (!watch || Date.now() > watch.until || !script?.enabled) return;
  // A script that a person or a tool sets is in the editor before the engine reports it.
  const known = allScripts[entityId];
  if (known?.enabled && known.source === script.source) return;
  const name = sceneGraph.nodes[entityId]?.name;
  watch.names.push(name ? `"${name}"` : 'an object');
  const more = watch.names.length - MAX_LISTED;
  showPersistentWarning(
    `An undo or redo by the AI, or by a connected agent, turned a script back on: ${watch.names.slice(0, MAX_LISTED).join(', ')}${more > 0 ? ` and ${more} more` : ''}. It runs when you press Play.`,
    { id: 'agent-undo-script' },
  );
}
