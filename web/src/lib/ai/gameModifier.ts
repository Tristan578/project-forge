/**
 * Core modification engine for incremental game modification via natural language.
 *
 * Allows users to describe changes like "make the enemies faster" or
 * "change the background to sunset" and have the AI produce a structured
 * modification plan. Its steps are tools of the assistant, and run as they do there (#10694).
 */

import type { SceneContext, EntitySummary } from './sceneContext';
import { fetchAI } from './client';
import { NAMES_OBJECTS } from '@/lib/chat/handlers/objectTools';
import type { ExecutionResult } from '@/lib/chat/handlers/types';
import type { ObjectAnswer } from '@/lib/engine/objectState';
import type { GameComponentData } from '@/stores/slices/types';
import { gameComponentFields } from '@/lib/engine/gameComponentWire';
import { MODIFIER_COMMANDS } from './modifierCommands';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Scope of the modification request. */
export type ModificationScope = 'selected' | 'scene' | 'all';

/** User request to modify aspects of the game. */
export interface ModificationRequest {
  description: string;
  scope?: ModificationScope;
}

/** A single step in a modification plan. */
export interface ModificationStep {
  action: 'update' | 'add' | 'remove';
  entityId?: string | undefined;
  component: string;
  changes: Record<string, unknown>;
  command: string;
}

/** A complete plan produced by the AI for a modification request. */
export interface ModificationPlan {
  steps: ModificationStep[];
  affectedEntities: string[];
  summary: string;
  confidence: number;
}

// ---------------------------------------------------------------------------
// Plan generation
// ---------------------------------------------------------------------------

/**
 * Filter entities by scope.
 */
export function filterEntitiesByScope(
  entities: EntitySummary[],
  selectedIds: string[],
  scope: ModificationScope,
): EntitySummary[] {
  if (scope === 'selected') {
    const selectedSet = new Set(selectedIds);
    return entities.filter((e) => selectedSet.has(e.id));
  }
  // 'scene' and 'all' return everything
  return entities;
}

/**
 * The objects that a request may change; undefined for the whole scene.
 * @throws When it is about the selected objects and there are none. It must not become a
 *   request about the whole scene.
 */
export function idsInScope(request: ModificationRequest, context: SceneContext): readonly string[] | undefined {
  if (request.scope !== 'selected') return undefined;
  if (context.selectedIds.length === 0) throw new Error('Select an object first, or choose Entire Scene.');
  return context.selectedIds;
}

/** What the objects have now, by id. */
export interface CurrentValues {
  objects: ReadonlyMap<string, ObjectAnswer>;
  components: Record<string, GameComponentData[] | undefined>;
}

/** Room for the values of the objects, in characters. The list of the objects always goes along. */
const VALUES_BUDGET = 80_000;

const short = (value: unknown): string => JSON.stringify(value, (_key, inner: unknown) => (typeof inner === 'number' ? Math.round(inner * 1000) / 1000 : inner));

/** Only what a step can set, so that a relative change has something to start from. */
function valuesOf(id: string, { objects, components }: CurrentValues): string {
  const object = objects.get(id);
  const parts: string[] = [];
  const pick = (name: string, command: string, from: object | null | undefined) => {
    if (!from) return;
    const known = Object.keys(MODIFIER_COMMANDS[command]).filter((key) => Object.hasOwn(from, key));
    parts.push(`${name} ${short(Object.fromEntries(known.map((key) => [key, (from as Record<string, unknown>)[key]])))}`);
  };
  if (object?.found) {
    const { transform, material, light, physics, physicsEnabled } = object;
    pick('transform', 'update_transform', transform && { ...transform, rotation: transform.rotation.map((radians) => (radians * 180) / Math.PI) });
    pick('material', 'update_material', material);
    pick('light', 'update_light', light);
    if (physicsEnabled) pick('physics', 'update_physics', physics);
  }
  for (const component of (Object.hasOwn(components, id) ? components[id] : undefined) ?? []) {
    parts.push(`${component.type} ${short(gameComponentFields(component))}`);
  }
  return parts.join('; ');
}

/**
 * The request, and the scene for it. They are sent apart: a message is limited to 4,000
 * characters and is searched for attempts to give instructions, which an object's name can
 * look like. The scene context has neither limit, and the server escapes it.
 */
export function buildModificationRequest(
  request: ModificationRequest,
  context: SceneContext,
  values: CurrentValues = { objects: new Map(), components: {} },
): { prompt: string; sceneContext: string } {
  idsInScope(request, context);
  const scope = request.scope ?? 'scene';
  const relevant = filterEntitiesByScope(context.entities, context.selectedIds, scope);
  let room = VALUES_BUDGET;
  const lines = relevant.map((e) => {
    const line = `- ${short(e.name)} (id: ${e.id}, type: ${e.type}, components: [${e.components.join(', ')}]${e.visible ? '' : ', hidden'}${e.parentId ? `, inside: ${e.parentId}` : ''})`;
    const now = valuesOf(e.id, values);
    if (!now || now.length > room) return line;
    room -= now.length;
    return `${line}: ${now}`;
  });
  return {
    prompt: `Change this in my game: ${request.description}\nScope: ${scope}`,
    sceneContext: [
      `## Scene Objects (${relevant.length})`,
      lines.join('\n') || '(empty scene)',
      '',
      '## Selected Objects',
      context.selectedIds.join(', ') || '(none)',
      '',
      '## Scene Settings',
      short(context.sceneSettings),
    ].join('\n'),
  };
}

/**
 * Parse an AI response string into a ModificationPlan.
 * Handles common response quirks (markdown fences, trailing commas).
 */
export function parseModificationPlan(responseText: string): ModificationPlan {
  // Strip markdown code fences if present
  let cleaned = responseText.trim();
  if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```(?:json)?\s*\n?/, '').replace(/\n?```\s*$/, '');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error('The AI did not answer with a plan. Try again, or ask for the change in the chat.');
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('AI response is not an object');
  }

  const obj = parsed as Record<string, unknown>;

  // Validate required fields
  if (!Array.isArray(obj.steps)) {
    throw new Error('Modification plan missing "steps" array');
  }

  const steps: ModificationStep[] = [];
  for (const rawStep of obj.steps) {
    if (!rawStep || typeof rawStep !== 'object') continue;
    const step = rawStep as Record<string, unknown>;

    const { action } = step;
    steps.push({
      // Only a label. A step is not dropped for it, because nobody would hear of that.
      action: action === 'add' || action === 'remove' ? action : 'update',
      entityId: typeof step.entityId === 'string' ? step.entityId : undefined,
      component: typeof step.component === 'string' ? step.component : 'unknown',
      changes: (step.changes && typeof step.changes === 'object')
        ? step.changes as Record<string, unknown>
        : {},
      command: typeof step.command === 'string' ? step.command : '',
    });
  }

  const affectedEntities = Array.isArray(obj.affectedEntities)
    ? (obj.affectedEntities as unknown[]).filter((x): x is string => typeof x === 'string')
    : steps.filter((s) => s.entityId).map((s) => s.entityId!);

  const summary = typeof obj.summary === 'string'
    ? obj.summary
    : `${steps.length} modification step(s) planned`;

  const confidence = typeof obj.confidence === 'number'
    ? Math.max(0, Math.min(1, obj.confidence))
    : 0.5;

  return { steps, affectedEntities, summary, confidence };
}

/** Ask the model for a plan. The server has the instructions for it. */
export async function planModification(
  request: ModificationRequest,
  sceneContext: SceneContext,
  values?: CurrentValues,
): Promise<ModificationPlan> {
  const { prompt, sceneContext: scene } = buildModificationRequest(request, sceneContext, values);
  const text = await fetchAI(prompt, { task: 'plan_changes', sceneContext: scene });
  if (!text) throw new Error('The AI gave no answer. Try again.');
  return parseModificationPlan(text);
}

// ---------------------------------------------------------------------------
// Plan execution
// ---------------------------------------------------------------------------

/** Result of executing a single modification step. */
export interface StepExecutionResult {
  step: ModificationStep;
  success: boolean;
  error?: string;
  /** What a successful step left out, or when its change shows. */
  note?: string;
}

/** Whether a step names something that a plan can do. */
export function isKnownStep(step: ModificationStep): boolean {
  return Object.hasOwn(MODIFIER_COMMANDS, step.command);
}

/** The objects that a step deletes. */
export function deletedBy(step: ModificationStep): string[] {
  if (step.command !== 'delete_entities') return [];
  const ids = step.changes.entityIds;
  if (Array.isArray(ids)) return ids.filter((id): id is string => typeof id === 'string');
  return step.entityId ? [step.entityId] : [];
}

const STEP_WORDS: Record<string, string> = {
  update_transform: 'Move, turn or resize',
  update_material: 'Change the look of',
  update_light: 'Change the light',
  toggle_physics: 'Turn physics on or off for',
  update_physics: 'Change the physics of',
  update_ambient_light: 'Change the ambient light',
  update_environment: 'Change the background or the fog',
  set_skybox: 'Change the sky',
  update_post_processing: 'Change the screen effects',
  spawn_entity: 'Add',
  delete_entities: 'Delete',
  rename_entity: 'Rename',
  set_visibility: 'Show or hide',
  add_game_component: 'Give new behaviour to',
  update_game_component: 'Change the behaviour of',
  remove_game_component: 'Take behaviour from',
};

/**
 * The name of an object that a step is about. After a step that makes an object, its id means
 * that one, also when an object of the scene has the same id: the plan never meant the other.
 */
export function nameInPlan(id: string, step: ModificationStep, nameOf: (id: string) => string | undefined, plan?: ModificationPlan): string {
  const maker = plan?.steps.slice(0, plan.steps.indexOf(step)).findLast((other) => plannedId(other) === id);
  if (maker) return typeof maker.changes.name === 'string' ? `"${maker.changes.name}"` : 'the new object';
  const name = nameOf(id);
  return name === undefined ? 'an object' : `"${name}"`;
}

/**
 * A step in words, for the person who decides about it.
 * @param nameOf The name of an object of the scene, or undefined when it has none.
 */
export function describeStep(step: ModificationStep, nameOf: (id: string) => string | undefined, plan?: ModificationPlan): string {
  if (!isKnownStep(step)) return `${step.component} (cannot be changed here)`;
  const text = (value: unknown) => (typeof value === 'string' ? value : undefined);
  if (step.command === 'spawn_entity') {
    return `Add ${text(step.changes.name) ? `"${text(step.changes.name)}"` : `a ${(text(step.changes.entityType) ?? 'object').replaceAll('_', ' ')}`}`;
  }
  const names = objectsOf(step).map((id) => nameInPlan(id, step, nameOf, plan));
  const component = text(step.changes.componentType) ?? text(step.changes.componentName);
  const values = step.command === 'update_game_component' && typeof step.changes.properties === 'object' && step.changes.properties !== null
    ? Object.keys(step.changes.properties)
    : [];
  const details = [component?.replaceAll('_', ' '), ...values].filter((part) => part !== undefined);
  return `${[STEP_WORDS[step.command], names.join(', ')].filter(Boolean).join(' ')}${details.length > 0 ? ` (${details.join(', ')})` : ''}`;
}

/** The objects that a step changes or deletes. */
function objectsOf(step: ModificationStep): string[] {
  if (step.command === 'delete_entities') return deletedBy(step);
  return Object.hasOwn(MODIFIER_COMMANDS[step.command], 'entityId*') && step.entityId ? [step.entityId] : [];
}

/** The id by which a plan names an object that it makes. */
function plannedId(step: ModificationStep): string | undefined {
  const id = step.command === 'spawn_entity' ? step.changes.id ?? step.entityId : undefined;
  return typeof id === 'string' ? id : undefined;
}

/** Whether a step changes something else than the objects that `isAllowed`. */
function goesBeyond(step: ModificationStep, isAllowed: (id: string) => boolean): boolean {
  if (step.command === 'spawn_entity') return false;
  const ids = objectsOf(step);
  return ids.length === 0 || !ids.every(isAllowed);
}

/**
 * The steps that change something else than `onlyIds` and the objects that the plan makes, to
 * name them before Apply. The model is told about the scope "selected", and does not always
 * listen. `executeModificationPlan` checks again, because a new object may not get made.
 * @param exists Whether the scene has an object with this id.
 */
export function stepsBeyond(plan: ModificationPlan, onlyIds: readonly string[] | undefined, exists: (id: string) => boolean): ModificationStep[] {
  if (!onlyIds) return [];
  const own = new Set(onlyIds);
  return plan.steps.filter((step) => {
    const planned = plannedId(step);
    if (planned !== undefined && !exists(planned)) own.add(planned);
    return isKnownStep(step) && goesBeyond(step, (id) => own.has(id));
  });
}

/**
 * Put the real ids of the objects that this plan made in the place of the planned ones.
 *
 * Only where an object is named: the model may call a new object "checkpoint", which is
 * also a type of component and a fine name.
 */
function withRealIds(value: unknown, realIds: ReadonlyMap<string, string>, namesObject = false): unknown {
  if (typeof value === 'string') return (namesObject ? realIds.get(value) : undefined) ?? value;
  if (Array.isArray(value)) return value.map((entry) => withRealIds(entry, realIds, namesObject));
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, withRealIds(inner, realIds, NAMES_OBJECTS.test(key))]));
}

function argumentsOf(step: ModificationStep, realIds: ReadonlyMap<string, string>): Record<string, unknown> {
  if (step.command === 'spawn_entity') {
    // The engine gives the id. The planned one only links the steps of the plan.
    return Object.fromEntries(Object.entries(step.changes).filter(([key]) => key !== 'id'));
  }
  const ids = objectsOf(step);
  const named = step.command === 'delete_entities' ? { entityIds: ids } : ids.length > 0 && { entityId: ids[0] };
  return withRealIds({ ...step.changes, ...named }, realIds) as Record<string, unknown>;
}

function noteOf(result: unknown): string | undefined {
  if (typeof result !== 'object' || result === null) return undefined;
  const { note, warning, ignoredParameters } = result as { note?: unknown; warning?: unknown; ignoredParameters?: { names?: string[] } };
  const parts = [note, warning].filter((part): part is string => typeof part === 'string');
  if (ignoredParameters?.names?.length) parts.push(`Not changed, because there is no such value: ${ignoredParameters.names.join(', ')}.`);
  return parts.length > 0 ? parts.join(' ') : undefined;
}

/**
 * Run the steps of a plan one after the other.
 * @param run Runs a tool of the assistant. A step that fails does not stop the others.
 * @param exists Whether the scene has an object with this id. The id that the model plans for a
 *   new object must be free, or the steps for one of them would change the other.
 * @param onlyIds With the scope "selected", the objects that may change, beside those that
 *   this run has made.
 */
export async function executeModificationPlan(
  plan: ModificationPlan,
  run: (tool: string, args: Record<string, unknown>) => Promise<ExecutionResult>,
  exists: (id: string) => boolean,
  onlyIds?: readonly string[],
): Promise<StepExecutionResult[]> {
  const results: StepExecutionResult[] = [];
  const realIds = new Map<string, string>();
  const notMade = new Set<string>();
  for (const step of plan.steps) {
    const planned = plannedId(step);
    const refuse = (error: string) => {
      if (planned !== undefined) notMade.add(planned);
      results.push({ step, success: false, error });
    };
    if (!isKnownStep(step)) {
      refuse(`There is no command "${step.command}", so this change was not made.`);
      continue;
    }
    if (planned !== undefined && (exists(planned) || realIds.has(planned))) {
      refuse('The new object could not be made. Plan the changes again.');
      continue;
    }
    if (objectsOf(step).some((id) => notMade.has(id))) {
      refuse('The new object could not be made, so this was left out.');
      continue;
    }
    if (onlyIds && goesBeyond(step, (id) => onlyIds.includes(id) || realIds.has(id))) {
      refuse('This goes beyond the selected objects, so it was not made.');
      continue;
    }
    try {
      const { success, error, result } = await run(step.command, argumentsOf(step, realIds));
      if (!success) {
        refuse(error ?? 'The change was not made.');
        continue;
      }
      const real = (result as { entityId?: unknown } | undefined)?.entityId;
      if (planned !== undefined) {
        if (typeof real === 'string') realIds.set(planned, real);
        else notMade.add(planned);
      }
      const note = noteOf(result);
      results.push({ step, success, ...(note && { note }) });
    } catch (err) {
      refuse(err instanceof Error ? err.message : 'The change was not made.');
    }
  }
  return results;
}
