/**
 * How a new project starts, handed from the dashboard to the editor (#10149, #10150).
 *
 * The dashboard has no engine, so the editor does the work. The choice waits in this tab's
 * `sessionStorage` under the project's id. It never goes into the address: page views are sent to
 * analytics with their address, so a description there would be sent along.
 *
 * It is also kept in memory. In a browser that blocks storage it still reaches the editor, because
 * going there does not load a new page, and only a reload loses it.
 */

import { isSceneProjectType, type SceneProjectType } from '@/lib/scenes/sceneProjectType';
import { emptySceneFile } from '@/lib/scenes/sceneValidation';

/** What the person chose in the New Project dialog. */
export type ProjectStart =
  | { kind: 'description'; text: string; projectType: SceneProjectType }
  | { kind: 'template'; templateId: string }
  | { kind: 'empty'; projectType: SceneProjectType };

/** A choice that the editor has something to do for. */
export type PendingStart = Exclude<ProjectStart, { kind: 'empty' }>;

export interface StoredStart {
  start: PendingStart;
  /** How often the editor has begun with it, counted before it begins. */
  tries: number;
}

const inMemory = new Map<string, StoredStart>();

const keyFor = (projectId: string) => `forge-project-start:${projectId}`;

function removeStored(projectId: string): void {
  try {
    sessionStorage.removeItem(keyFor(projectId));
  } catch {
    // Blocked, so nothing could be stored either.
  }
}

function store(projectId: string, value: StoredStart): void {
  inMemory.set(projectId, value);
  try {
    sessionStorage.setItem(keyFor(projectId), JSON.stringify(value));
  } catch {
    // Blocked or full. The copy in memory is enough unless the page is reloaded. An older copy must
    // not stay: with its lower count, a reload would plan again by itself, and charge again.
    removeStored(projectId);
  }
}

function parse(json: string | null): StoredStart | null {
  if (json === null) return null;
  const value = JSON.parse(json) as { start?: Record<string, unknown>; tries?: unknown } | null;
  const start = value?.start;
  const tries = typeof value?.tries === 'number' ? value.tries : 0;
  if (start?.kind === 'description' && typeof start.text === 'string' && isSceneProjectType(start.projectType)) {
    return { start: { kind: 'description', text: start.text, projectType: start.projectType }, tries };
  }
  if (start?.kind === 'template' && typeof start.templateId === 'string') {
    return { start: { kind: 'template', templateId: start.templateId }, tries };
  }
  return null;
}

/** Leave the choice for the editor. An empty project needs nothing. */
export function stashProjectStart(projectId: string, start: ProjectStart): void {
  if (start.kind !== 'empty') store(projectId, { start, tries: 0 });
}

/** The choice that waits for this project, if any. Reading does not use it up. */
export function readProjectStart(projectId: string): StoredStart | null {
  const known = inMemory.get(projectId);
  if (known) return known;
  try {
    return parse(sessionStorage.getItem(keyFor(projectId)));
  } catch {
    return null;
  }
}

/** Note that the editor begins with it now, so that a reload does not begin again by itself. */
export function countProjectStartTry(projectId: string): void {
  const known = readProjectStart(projectId);
  if (known) store(projectId, { ...known, tries: known.tries + 1 });
}

/** It worked. It may be done again as long as the project is not saved, see `keepStartOnlyIfUnused`. */
export function resetProjectStartTries(projectId: string): void {
  const known = readProjectStart(projectId);
  if (known) store(projectId, { ...known, tries: 0 });
}

const UNUSED_KEYS = new Set(Object.keys(emptySceneFile('')));

/**
 * Whether a stored scene is still as the dashboard created it. The engine writes more into every
 * scene that the editor saves, such as the controls. The objects say nothing: a new project can
 * start with some (#10674).
 */
function isUnused(sceneData: unknown): boolean {
  return typeof sceneData === 'object' && sceneData !== null && Object.keys(sceneData).every((key) => UNUSED_KEYS.has(key));
}

/**
 * Drop the choice if the project has been saved since: a waiting template would replace that work,
 * for example when it was built in another tab.
 *
 * @param sceneData The scene as the server has it. What this tab holds can be older.
 */
export function keepStartOnlyIfUnused(projectId: string, sceneData: unknown): void {
  if (!isUnused(sceneData)) clearProjectStart(projectId);
}

/** It is done, or the person has decided against it. */
export function clearProjectStart(projectId: string): void {
  inMemory.delete(projectId);
  removeStored(projectId);
}

/** Forget the copies in memory, as a reload does. For tests. */
export function _forgetProjectStartsInMemory(): void {
  inMemory.clear();
}
