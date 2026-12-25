import type { SceneGraph } from '@/stores/slices/types';

/**
 * Capture invalidation signals, independent of the editor store and recorder.
 * A listener latches the first change: editing and then undoing must not make
 * a mixed-workload capture appear stable again. Runtime script/physics ticks
 * do not pass through the authoring dispatcher.
 */
const listeners = new Set<() => void>();

/** Observe authoring, scene replacement and engine lifecycle changes. */
export function onCaptureWorkloadChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Notify before a capture can publish a report for an obsolete workload. */
export function notifyCaptureWorkloadChange(): void {
  for (const listener of [...listeners]) listener();
}

const READ_ONLY_COMMANDS = new Set([
  'export_scene', 'export_scene_json', 'validate_scene',
  'list_assets', 'list_scene_assets', 'list_script_templates', 'list_shaders',
  'list_joints', 'list_animations', 'list_game_component_types',
]);

/** Accepted authoring commands invalidate, except known side-effect-free reads. */
export function observeCaptureCommand(command: string): void {
  if (/^(get_|query_)/.test(command) || READ_ONLY_COMMANDS.has(command)) return;
  notifyCaptureWorkloadChange();
}

const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((value, index) => value === b[index]);

/** Whether two graphs have the same nodes, with the same names, parents, children and components. */
export function hasSameNodes(previous: SceneGraph, next: SceneGraph): boolean {
  const ids = Object.keys(next.nodes);
  return Object.keys(previous.nodes).length === ids.length && ids.every((id) => {
    const a = previous.nodes[id];
    const b = next.nodes[id];
    return a && a.entityId === b.entityId && a.name === b.name
      && a.parentId === b.parentId && a.visible === b.visible
      && sameList(a.children, b.children) && sameList(a.components, b.components);
  });
}

/**
 * Full graph events can repeat without an edit. Compare the engine-owned
 * fields only: completionMode is frontend-only and absent from engine replies.
 * Avoid graph traversal entirely when there is no active capture listener.
 */
export function observeCaptureGraph(previous: SceneGraph, next: SceneGraph): void {
  if (listeners.size === 0) return;
  if (!sameList(previous.rootIds, next.rootIds) || !hasSameNodes(previous, next)) notifyCaptureWorkloadChange();
}
