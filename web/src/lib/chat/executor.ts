/**
 * Tool call executor — maps Claude tool calls to editorStore commands.
 * Uses a handler registry pattern; unknown tool names return an error directly.
 */

import type { EditorState } from '@/stores/editorStore';
import { getCommandDispatcher, getCommandBatchDispatcher } from '@/stores/editorStore';
import type { ToolCallContext, ExecutionResult } from './handlers/types';

// Import all handler registries
import { transformHandlers } from './handlers/transformHandlers';
import { materialHandlers } from './handlers/materialHandlers';
import { queryHandlers } from './handlers/queryHandlers';
import { editModeHandlers } from './handlers/editModeHandlers';
import { audioHandlers } from './handlers/audioHandlers';
import { securityHandlers } from './handlers/securityHandlers';
import { exportHandlers } from './handlers/exportHandlers';
import { shaderHandlers } from './handlers/shaderHandlers';
import { performanceHandlers } from './handlers/performanceHandlers';
import { generationHandlers } from './handlers/generationHandlers';
import { handlers2d } from './handlers/handlers2d';
import { entityHandlers } from './handlers/entityHandlers';
import { sceneManagementHandlers } from './handlers/sceneManagementHandlers';
import { uiBuilderHandlers } from './handlers/uiBuilderHandlers';
import { dialogueHandlers } from './handlers/dialogueHandlers';
import { scriptLibraryHandlers } from './handlers/scriptLibraryHandlers';
import { physicsJointHandlers } from './handlers/physicsJointHandlers';
import { animationParticleHandlers } from './handlers/animationParticleHandlers';
import { gameplayHandlers } from './handlers/gameplayHandlers';
import { playtestHandlers } from './handlers/playtestHandlers';
import { assetHandlers } from './handlers/assetHandlers';
import { audioEntityHandlers } from './handlers/audioEntityHandlers';
import { pixelArtHandlers } from './handlers/pixelArtHandlers';
import { compoundHandlers } from './handlers/compoundHandlers';
import { leaderboardHandlers } from './handlers/leaderboardHandlers';
import { ideaHandlers } from './handlers/ideaHandlers';
import { worldHandlers } from './handlers/worldHandlers';
import { localizationHandlers } from './handlers/localizationHandlers';
import { economyHandlers } from './handlers/economyHandlers';
import { cutsceneHandlers } from './handlers/cutsceneHandlers';
import { missingObjects } from './handlers/objectTools';

/**
 * Ordered list of every handler-domain source map spread into the registry.
 * Tests introspect this to detect drift when a new domain is added without
 * extending test coverage (see executorIntegrationBroad.test.ts). The order
 * matches the spread order below — later entries overwrite earlier keys on
 * collision.
 */
export const HANDLER_DOMAIN_SOURCES: ReadonlyArray<{
  name: string;
  handlers: Record<string, unknown>;
}> = [
  { name: 'transformHandlers', handlers: transformHandlers },
  { name: 'materialHandlers', handlers: materialHandlers },
  { name: 'queryHandlers', handlers: queryHandlers },
  { name: 'editModeHandlers', handlers: editModeHandlers },
  { name: 'audioHandlers', handlers: audioHandlers },
  { name: 'securityHandlers', handlers: securityHandlers },
  { name: 'exportHandlers', handlers: exportHandlers },
  { name: 'shaderHandlers', handlers: shaderHandlers },
  { name: 'performanceHandlers', handlers: performanceHandlers },
  { name: 'generationHandlers', handlers: generationHandlers },
  { name: 'handlers2d', handlers: handlers2d },
  { name: 'entityHandlers', handlers: entityHandlers },
  { name: 'sceneManagementHandlers', handlers: sceneManagementHandlers },
  { name: 'uiBuilderHandlers', handlers: uiBuilderHandlers },
  { name: 'dialogueHandlers', handlers: dialogueHandlers },
  { name: 'scriptLibraryHandlers', handlers: scriptLibraryHandlers },
  { name: 'physicsJointHandlers', handlers: physicsJointHandlers },
  { name: 'animationParticleHandlers', handlers: animationParticleHandlers },
  { name: 'gameplayHandlers', handlers: gameplayHandlers },
  { name: 'playtestHandlers', handlers: playtestHandlers },
  { name: 'assetHandlers', handlers: assetHandlers },
  { name: 'audioEntityHandlers', handlers: audioEntityHandlers },
  { name: 'pixelArtHandlers', handlers: pixelArtHandlers },
  { name: 'compoundHandlers', handlers: compoundHandlers },
  { name: 'leaderboardHandlers', handlers: leaderboardHandlers },
  { name: 'ideaHandlers', handlers: ideaHandlers },
  { name: 'worldHandlers', handlers: worldHandlers },
  { name: 'localizationHandlers', handlers: localizationHandlers },
  { name: 'economyHandlers', handlers: economyHandlers },
  { name: 'cutsceneHandlers', handlers: cutsceneHandlers },
];

/**
 * Merged handler registry. Exported for test introspection — production code
 * should use {@link executeToolCall} rather than reaching into this map.
 */
export const handlerRegistry: Record<string, (args: Record<string, unknown>, ctx: ToolCallContext) => Promise<ExecutionResult>> = {
  ...transformHandlers,
  ...materialHandlers,
  ...queryHandlers,
  ...editModeHandlers,
  ...audioHandlers,
  ...securityHandlers,
  ...exportHandlers,
  ...shaderHandlers,
  ...performanceHandlers,
  ...generationHandlers,
  ...handlers2d,
  ...entityHandlers,
  ...sceneManagementHandlers,
  ...uiBuilderHandlers,
  ...dialogueHandlers,
  ...scriptLibraryHandlers,
  ...physicsJointHandlers,
  ...animationParticleHandlers,
  ...gameplayHandlers,
  ...playtestHandlers,
  ...assetHandlers,
  ...audioEntityHandlers,
  ...pixelArtHandlers,
  ...compoundHandlers,
  ...leaderboardHandlers,
  ...ideaHandlers,
  ...worldHandlers,
  ...localizationHandlers,
  ...economyHandlers,
  ...cutsceneHandlers,
};

/**
 * Tools that send many commands for one wish of the creator, and what the Undo button calls
 * them. One Undo takes all of it back (#10680). Not here: a tool that waits for a provider,
 * because what the creator does meanwhile would become a part of its step.
 */
export const ONE_UNDO_STEP: ReadonlyMap<string, string> = new Map([
  ['arrange_entities', 'Arrange objects'],
  ['create_scene_from_description', 'Create scene'],
  ['create_level_layout', 'Create level'],
  ['setup_character', 'Add character'],
  ['configure_game_mechanics', 'Set up game mechanics'],
  ['apply_style', 'Apply style'],
  ['setup_game_from_description', 'Set up game'],
]);

/**
 * What one Undo does not bring back after such a tool, for the model to tell the creator. The
 * engine's history holds objects, and none of these settings (#10844).
 */
function notUndone(toolName: string, input: Record<string, unknown>): string | undefined {
  const kept = [
    toolName === 'create_scene_from_description' && input.clearExisting === true && 'the scene that was there before',
    (toolName === 'setup_game_from_description' || input.environment !== undefined || input.lighting !== undefined) && 'light, sky and fog',
    input.postProcessing !== undefined && 'effects such as bloom',
    toolName === 'setup_game_from_description' && 'the choice between 2D and 3D',
    (input.inputPreset !== undefined || input.customBindings !== undefined) && 'the controls',
  ].filter((what) => what !== false);
  return kept.length === 0 ? undefined : `One Undo takes the objects back, but not: ${kept.join('; ')}.`;
}

/**
 * Notes which arguments a handler looks at. One that it never looks at is one that it does
 * not know: the assistant wrote `roughness` where the tool has `perceptualRoughness`, and
 * was told that all went well (#10647).
 */
function watchArguments(input: Record<string, unknown>): { args: Record<string, unknown>; unread: () => string[] } {
  const read = new Set<string | symbol>();
  const args = new Proxy(input, {
    get(target, key, receiver) {
      read.add(key);
      return Reflect.get(target, key, receiver) as unknown;
    },
    // A handler that lists the arguments has seen them all.
    ownKeys(target) {
      Reflect.ownKeys(target).forEach((key) => read.add(key));
      return Reflect.ownKeys(target);
    },
  });
  return { args, unread: () => Object.keys(input).filter((key) => !read.has(key)) };
}

/** Put the names into `result`, the only part of a success that reaches the model. */
function withUnreadArguments(answer: ExecutionResult, toolName: string, unread: string[]): ExecutionResult {
  if (!answer.success || unread.length === 0) return answer;
  const ignoredParameters = { names: unread, note: `${toolName} has no such parameter, so these had no effect.` };
  const { result } = answer;
  const isPlain = typeof result === 'object' && result !== null && !Array.isArray(result);
  return { ...answer, result: isPlain ? { ...result, ignoredParameters } : { ...(result !== undefined && { result }), ignoredParameters } };
}

/**
 * Execute a tool call against the editor store.
 * Returns the result to feed back to Claude if needed.
 */
export async function executeToolCall(
  toolName: string,
  input: Record<string, unknown>,
  store: EditorState
): Promise<ExecutionResult> {
  try {
    const dispatch = getCommandDispatcher();
    const batchDispatch = getCommandBatchDispatcher();
    const ctx: ToolCallContext = {
      store,
      dispatchCommand: dispatch ?? (() => ({ success: false, error: 'The engine is not ready yet.' })),
      dispatchCommandBatch: batchDispatch ?? undefined,
    };
    // The name comes from the model. `constructor` and the like are no tools.
    const handler = Object.hasOwn(handlerRegistry, toolName) ? handlerRegistry[toolName] : undefined;

    if (typeof handler === 'function') {
      const missing = await missingObjects(ctx, input);
      if (missing.length > 0) {
        return { success: false, error: `There is no object with id ${missing.join(', ')}. Nothing was changed. Take the ids from get_scene_graph.` };
      }
      const { args, unread } = watchArguments(input);
      const step = ONE_UNDO_STEP.get(toolName);
      if (step === undefined) return withUnreadArguments(await handler(args, ctx), toolName, unread());
      const answer = withUnreadArguments(await store.asOneUndoStep(step, () => handler(args, ctx)), toolName, unread());
      const undo = notUndone(toolName, input);
      const { result } = answer;
      if (!answer.success || undo === undefined || typeof result !== 'object' || result === null) return answer;
      return { ...answer, result: { ...result, undo } };
    }

    return { success: false, error: `Unknown tool: ${toolName}` };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Execution failed' };
  }
}
