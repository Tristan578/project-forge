/**
 * Core modification engine for incremental game modification via natural language.
 *
 * Allows users to describe changes like "make the enemies faster" or
 * "change the background to sunset" and have the AI produce a structured
 * modification plan. Its steps are tools of the assistant, and run as they do there (#10694).
 */

import type { SceneContext, EntitySummary } from './sceneContext';
import { fetchAI } from './client';
import type { ExecutionResult } from '@/lib/chat/handlers/types';
import { buildStoreComponent, ENGINE_COMPONENT_TYPES, gameComponentFields } from '@/lib/engine/gameComponentWire';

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
// System prompt
// ---------------------------------------------------------------------------

const COMPONENT_TYPES = ENGINE_COMPONENT_TYPES.join(' | ');

/**
 * The changes that a plan can make: a tool and the parameters that the model is told about.
 * A `*` marks a required one. `gameModifierCommands.test.ts` compares them with the manifest.
 *
 * Nothing else runs, whatever the model answers. A script is left to the chat, which shows
 * it and asks before it turns it on.
 */
export const MODIFIER_COMMANDS: Record<string, Record<string, string>> = {
  update_transform: { 'entityId*': 'id', position: '[x, y, z]', rotation: '[x, y, z] in degrees', scale: '[x, y, z]' },
  update_material: {
    'entityId*': 'id', baseColor: '[r, g, b, a] 0-1', metallic: '0-1', perceptualRoughness: '0-1',
    emissive: '[r, g, b, a] 0-1', alphaMode: 'opaque | blend | mask', unlit: 'boolean',
  },
  update_light: { 'entityId*': 'id', color: '[r, g, b] 0-1', intensity: 'lumens', range: 'number', shadowsEnabled: 'boolean' },
  update_physics: {
    'entityId*': 'id', bodyType: 'dynamic | fixed | kinematic_position | kinematic_velocity',
    restitution: '0-1', friction: '0-1', density: 'number', gravityScale: 'number', isSensor: 'boolean',
  },
  update_ambient_light: { color: '[r, g, b] 0-1', brightness: 'number' },
  update_environment: { clearColor: '[r, g, b] 0-1', fogEnabled: 'boolean', fogColor: '[r, g, b] 0-1', fogStart: 'number', fogEnd: 'number' },
  set_skybox: { preset: 'studio | sunset | overcast | night | bright_day', brightness: '100-5000' },
  update_post_processing: {
    bloom: '{ enabled, intensity 0-1 }', chromaticAberration: '{ enabled, intensity 0-0.2 }',
    colorGrading: '{ enabled, global: { exposure, temperature, tint, postSaturation } }', sharpening: '{ enabled, sharpeningStrength 0-1 }',
  },
  spawn_entity: {
    'entityType*': 'cube | sphere | plane | cylinder | cone | torus | capsule | point_light | directional_light | spot_light',
    name: 'string', id: 'a new id, if a later step changes this object', position: '[x, y, z]',
  },
  delete_entities: { 'entityIds*': '[id, ...]' },
  rename_entity: { 'entityId*': 'id', 'name*': 'string' },
  set_visibility: { 'entityId*': 'id', 'visible*': 'boolean' },
  add_game_component: { 'entityId*': 'id', 'componentType*': COMPONENT_TYPES, properties: 'object' },
  update_game_component: { 'entityId*': 'id', 'componentType*': COMPONENT_TYPES, 'properties*': 'only the values that change' },
  remove_game_component: { 'entityId*': 'id', 'componentName*': COMPONENT_TYPES },
};

const commandList = Object.entries(MODIFIER_COMMANDS)
  .map(([name, params]) => `- ${name}: { ${Object.entries(params).map(([param, hint]) => `${param}: ${hint}`).join(', ')} }`)
  .join('\n');

const componentProperties = ENGINE_COMPONENT_TYPES
  .map((type) => {
    const component = buildStoreComponent(type);
    return `- ${type}: ${component ? Object.keys(gameComponentFields(component)).join(', ') : ''}`;
  })
  .join('\n');

export const MODIFIER_SYSTEM_PROMPT = `You are a game modification assistant for SpawnForge, a browser-based 2D/3D game engine.
Given the current scene context and a user's modification request, produce a JSON modification plan.

The plan must be a JSON object with these fields:
- "steps": array of modification steps, each with:
  - "action": "update" | "add" | "remove"
  - "command": one of the commands below
  - "entityId": the id of the object that the step changes; leave it out for a step about the whole scene or a new object
  - "component": what is modified, in one word, such as "transform", "material" or "light"
  - "changes": object with the other parameters of the command
- "affectedEntities": array of the ids of all objects that change
- "summary": what changes, for the user (1-2 sentences). If a part of the request cannot be done with these commands, say so here
- "confidence": number 0-1

Commands, with * for a required parameter. There are no others:
${commandList}

Properties of the game components:
${componentProperties}

When the scope is "selected", only modify entities in the selectedIds list.
When the scope is "scene", modify any entity in the scene.
Match entities by name or type when the user refers to them naturally.

IMPORTANT: Return ONLY valid JSON. No markdown, no explanation, just the JSON object.`;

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
  if (scope === 'selected' && selectedIds.length > 0) {
    const selectedSet = new Set(selectedIds);
    return entities.filter((e) => selectedSet.has(e.id));
  }
  // 'scene' and 'all' return everything
  return entities;
}

/**
 * Build the user prompt that includes scene context + modification request.
 */
export function buildModificationPrompt(
  request: ModificationRequest,
  context: SceneContext,
): string {
  // Fall back to 'scene' scope when 'selected' is requested but nothing is selected
  const requestedScope = request.scope ?? 'scene';
  const scope: ModificationScope =
    requestedScope === 'selected' && context.selectedIds.length === 0
      ? 'scene'
      : requestedScope;
  const relevantEntities = filterEntitiesByScope(
    context.entities,
    context.selectedIds,
    scope,
  );

  const entityList = relevantEntities
    .map((e) => `  - "${e.name}" (id: ${e.id}, type: ${e.type}, components: [${e.components.join(', ')}]${!e.visible ? ', hidden' : ''})`)
    .join('\n');

  const sections = [
    `## Modification Request`,
    `"${request.description}"`,
    `Scope: ${scope}`,
    '',
    `## Scene Entities (${relevantEntities.length})`,
    entityList || '(empty scene)',
    '',
    `## Selected Entities`,
    context.selectedIds.length > 0
      ? context.selectedIds.join(', ')
      : '(none)',
    '',
    `## Scene Settings`,
    JSON.stringify(context.sceneSettings, null, 2),
  ];

  return sections.join('\n');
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

/** Ask the model for a plan. */
export async function planModification(request: ModificationRequest, sceneContext: SceneContext): Promise<ModificationPlan> {
  const text = await fetchAI(buildModificationPrompt(request, sceneContext), { systemOverride: MODIFIER_SYSTEM_PROMPT });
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

function argumentsOf(step: ModificationStep): Record<string, unknown> {
  if (step.command === 'delete_entities') return { ...step.changes, entityIds: deletedBy(step) };
  const takesEntity = Object.hasOwn(MODIFIER_COMMANDS[step.command], 'entityId*');
  return { ...step.changes, ...(takesEntity && step.entityId && { entityId: step.entityId }) };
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
 */
export async function executeModificationPlan(
  plan: ModificationPlan,
  run: (tool: string, args: Record<string, unknown>) => Promise<ExecutionResult>,
): Promise<StepExecutionResult[]> {
  const results: StepExecutionResult[] = [];
  for (const step of plan.steps) {
    if (!isKnownStep(step)) {
      results.push({ step, success: false, error: `There is no command "${step.command}", so this change was not made.` });
      continue;
    }
    try {
      const { success, error, result } = await run(step.command, argumentsOf(step));
      const note = noteOf(result);
      results.push(success ? { step, success, ...(note && { note }) } : { step, success, error: error ?? 'The change was not made.' });
    } catch (err) {
      results.push({ step, success: false, error: err instanceof Error ? err.message : 'The change was not made.' });
    }
  }
  return results;
}
