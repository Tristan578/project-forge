/**
 * Compound action handlers — 9 multi-step AI compound tools that orchestrate
 * multiple store mutations.
 *
 *   1. describe_scene
 *   2. analyze_gameplay
 *   3. arrange_entities
 *   4. create_scene_from_description
 *   5. create_level_layout
 *   6. setup_character
 *   7. configure_game_mechanics
 *   8. apply_style
 *   9. setup_game_from_description
 */

import { z } from 'zod';
import type { ToolHandler, ExecutionResult, ToolCallContext } from './types';
import type { EntityType, InputBinding, MaterialData, SceneNode } from './types';
import { ownEntry, parseArgs, sceneDispatchThrewResult, toRadians, zEntityId, zF32, zSetupGameFromDescription, zVec3, zVec4 } from './types';
import { askAbout } from './objectTools';
import { omitUndefinedValues } from '@/lib/utils/omitUndefined';
import { buildPhysicsPatch } from '@/lib/physics/updatePhysicsPayload';
import { getPresetById } from '@/lib/materialPresets';
import { getCapabilityUnavailability } from '@/lib/config/providers';
import { EngineDispatchThrewError } from '@/lib/scenes/engineDispatchThrew';
import { describeNewSceneRefusal } from '@/lib/scenes/newSceneRefusal';
import { useEditorStore } from '@/stores/editorStore';
import { isTabHidden } from '@/lib/engine/engineAnswers';
import { PLAY_SCENE_LOAD_TIMEOUT_MS } from '@/lib/config/timeouts';
import { buildEntityIndex, findEntityByName } from '@/lib/engine/entityIndex';
import { buildStoreComponent, buildStoreComponentWithReport } from '@/lib/engine/gameComponentWire';
import { withCorrectionSummary, type GameComponentFieldCorrection } from '@/lib/engine/gameComponentCorrections';
import type { GameplayAnalysis } from './helpers';
import {
  buildCompoundResult,
  buildMaterialFromPartial,
  buildLightFromPartial,
  buildPhysicsFromPartial,
  inferEntityType,
  identifyRole,
  mulberry32,
  wallFromStartEnd,
} from './helpers';

/** An accepted new scene during Play queues Stop, which restores its blank
 * snapshot. Do not enqueue authored edits until both engine events confirm
 * that the replacement is loaded and the engine is in Edit (#10642). */
async function waitForReplacementInEdit(before: ToolCallContext['store']): Promise<boolean> {
  const isCurrent = (state: ToolCallContext['store']) =>
    state.projectId === before.projectId
    && state.projectRevision === before.projectRevision
    && state.activeSceneId === before.activeSceneId
    && state.sceneOperationRevision === before.sceneOperationRevision + 1
    && state.openedSceneCount === before.openedSceneCount + 1;
  const isReady = (state: ToolCallContext['store']) =>
    isCurrent(state) && state.sceneLoadCount > before.sceneLoadCount && state.engineMode === 'edit';

  const applied = await new Promise<boolean>((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (value: boolean) => {
      clearTimeout(timer);
      unsubscribe();
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', waitWhileVisible);
      resolve(value);
    };
    const check = (state: ToolCallContext['store']) => {
      if (!isCurrent(state)) finish(false);
      else if (isReady(state)) finish(true);
    };
    // A queued clear cannot be cancelled just because the tab stopped rendering.
    // Give the engine its confirmation window on return to the visible tab.
    const waitWhileVisible = () => {
      clearTimeout(timer);
      if (!isTabHidden()) {
        timer = setTimeout(() => {
          if (!isTabHidden()) finish(false);
        }, PLAY_SCENE_LOAD_TIMEOUT_MS);
      }
    };
    const unsubscribe = useEditorStore.subscribe(check);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', waitWhileVisible);
    waitWhileVisible();
    // Also handles a synchronous engine response received inside newScene().
    check(useEditorStore.getState());
  });
  // A different scene/mode can supersede a completed wait before this
  // continuation runs; do not send the author's objects to that scene.
  return applied && isReady(useEditorStore.getState());
}

/**
 * Attach a game component built from a MODEL-AUTHORED properties bag, and keep
 * what the build did to the request (PF-1148).
 *
 * The store is handed the report so the inspector marks each adjusted field;
 * the caller's `corrections` list gets a copy of each record tagged with the
 * entity, because one compound call touches many and "speed was capped" is not
 * actionable without "on which one". Returns `false` for an unknown component
 * type, which the callers here have always skipped silently.
 */
function attachModelComponent(
  ctx: ToolCallContext,
  entityId: string,
  componentType: string,
  props: Record<string, unknown>,
  corrections: GameComponentFieldCorrection[],
): boolean {
  const built = buildStoreComponentWithReport(componentType, props);
  if (!built) return false;
  ctx.store.addGameComponent(entityId, built.component, built);
  for (const correction of built.corrections) corrections.push({ ...correction, entityId });
  return true;
}

// ===== setup_game_from_description planner =====

/**
 * Deterministic, rule-based decomposition of a free-text game description into a
 * fixed scene plan. This is intentionally NOT an LLM call: the acceptance
 * criteria for setup_game_from_description require the scaffold to be
 * reproducible and idempotent (the same description always yields the same
 * entity counts/names/layout), and immediately playable before any generated
 * asset lands. An LLM planner would add non-determinism, a network round-trip,
 * cost, and a failure surface — so we parse counts/intent from the string and
 * clamp to a playable layout instead.
 *
 * Counts are extracted via `<number> <noun>` matches (e.g. "5 coins", "3
 * enemies") and clamped to a small range so a pathological description can't
 * spawn thousands of entities. `genre` is read only for the 2D/3D hint; it no
 * longer selects an input preset, because the scene's actions are the creator's
 * and a regex over their description is not a decision this code gets to make.
 */
type ProjectType = '2d' | '3d';

interface GamePlan {
  projectType: ProjectType;
  enemyCount: number;
  coinCount: number;
  enemyBehavior: 'follower' | 'moving_platform';
}

function clampCount(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

/**
 * Pluralize a base noun for matching: regular `+s`, and the `y→ies` case
 * (enemy→enemies). Returns a regex alternation fragment.
 */
function nounPattern(noun: string): string {
  if (noun.endsWith('y')) {
    const stem = noun.slice(0, -1);
    return `(?:${noun}|${stem}ies)`;
  }
  return `${noun}s?`;
}

/** Extract the count for the first matching noun, or a default. Deterministic. */
function extractCount(text: string, nouns: string[], fallback: number): number {
  for (const noun of nouns) {
    // `<number> <noun>` — singular or plural. Word-boundary anchored.
    const re = new RegExp(`(\\d{1,3})\\s+${nounPattern(noun)}\\b`, 'i');
    const m = text.match(re);
    if (m) return Number(m[1]);
  }
  return fallback;
}

function planGameFromDescription(
  description: string,
  genre: string | undefined,
): GamePlan {
  const text = `${description} ${genre ?? ''}`.toLowerCase();

  // NO GENRE IS INFERRED FROM THE PROMPT, AND NO PRESET IS APPLIED.
  //
  // This used to read the description for "fps", "racing", "roguelike" and so
  // on, fall back to `platformer` when it recognised nothing, and hand the
  // winner to `setInputPreset` — so a creator describing a game the regexes did
  // not know was told they were making a platformer, and their scene's action
  // map was replaced with that genre's five bindings.
  //
  // `InputMap::default()` binds every action the scaffolded scripts name, in
  // every direction, so there is nothing left for a guess to add. A game that
  // needs an action of its own — `grapple`, `possess`, `p2_attack` — gets one
  // from `set_input_binding`, which is a decision the creator makes rather than
  // one a regex makes for them.

  const projectType: ProjectType = /\b2d\b|side[- ]?scroll|pixel/.test(text) ? '2d' : '3d';

  // Enemies that "chase/follow/hunt" the player use the follower component;
  // everything else patrols via a moving_platform waypoint loop.
  const enemyBehavior: GamePlan['enemyBehavior'] = /\b(chase|follow|hunt|seek|pursue)/.test(text)
    ? 'follower'
    : 'moving_platform';

  return {
    projectType,
    enemyCount: clampCount(extractCount(text, ['enemy', 'monster', 'foe'], 2), 0, 20),
    coinCount: clampCount(extractCount(text, ['coin', 'gem', 'collectible', 'pickup', 'star'], 5), 0, 50),
    enemyBehavior,
  };
}

// ===== Handler Registry =====

/** Names and shapes as the manifest has them; a name it does not have is refused. */
const zStyle = z.object({
  targetEntityIds: z.array(zEntityId).optional(),
  palette: z.strictObject({
    primary: zVec4.optional(),
    secondary: zVec4.optional(),
    accent: zVec4.optional(),
    background: zVec4.optional(),
  }).optional(),
  materialOverrides: z.strictObject({
    metallic: zF32.optional(),
    roughness: zF32.optional(),
    emissiveMultiplier: zF32.optional(),
  }).optional(),
  lighting: z.strictObject({
    ambientColor: zVec3.optional(),
    ambientBrightness: zF32.optional(),
    skyboxPreset: z.string().min(1).optional(),
    fogEnabled: z.boolean().optional(),
    fogColor: zVec3.optional(),
    fogStart: zF32.optional(),
    fogEnd: zF32.optional(),
  }).optional(),
  postProcessing: z.strictObject({
    bloomEnabled: z.boolean().optional(),
    bloomIntensity: zF32.optional(),
    chromaticAberrationEnabled: z.boolean().optional(),
    chromaticAberrationStrength: zF32.optional(),
    colorGradingExposure: zF32.optional(),
    colorGradingSaturation: zF32.optional(),
    sharpeningEnabled: z.boolean().optional(),
  }).optional(),
});

export const compoundHandlers: Record<string, ToolHandler> = {
  describe_scene: async (args, ctx): Promise<ExecutionResult> => {
    const detail = (args.detail as string) ?? 'standard';
    const filterIds = args.filterEntityIds as string[] | undefined;
    const { sceneGraph } = ctx.store;

    const nodes = filterIds
      ? filterIds.map((id) => ownEntry(sceneGraph.nodes, id)).filter((node): node is SceneNode => node !== undefined)
      : Object.values(sceneGraph.nodes);

    if (detail === 'summary') {
      const typeCounts: Record<string, number> = Object.create(null) as Record<string, number>;
      for (const node of nodes) {
        const entityType = inferEntityType(node);
        typeCounts[entityType] = (ownEntry(typeCounts, entityType) ?? 0) + 1;
      }
      return {
        success: true,
        result: {
          entityCount: nodes.length,
          typeCounts,
          sceneName: ctx.store.sceneName,
          engineMode: ctx.store.engineMode,
          hasPhysics: ctx.store.physicsEnabled,
          hasScripts: Object.keys(ctx.store.allScripts).length > 0,
          summary: `Scene contains ${nodes.length} entities. Physics: ${ctx.store.physicsEnabled ? 'enabled' : 'disabled'}. Scripts: ${Object.keys(ctx.store.allScripts).length} active.`,
        },
      };
    }

    if (detail === 'standard') {
      const entities = nodes.map((node) => ({
        id: node.entityId,
        name: node.name,
        type: inferEntityType(node),
        visible: node.visible,
        parentId: node.parentId,
        childCount: node.children.length,
        hasPhysics: node.components.some((c) => c.includes('Physics')),
        hasScript: !!ownEntry(ctx.store.allScripts, node.entityId),
        hasAudio: node.components.some((c) => c.includes('Audio')),
        gameComponents: ((ctx.store.allGameComponents ? ownEntry(ctx.store.allGameComponents, node.entityId) : undefined) ?? []).map((c) => c.type),
      }));
      return {
        success: true,
        result: {
          entities,
          environment: {
            ambient: ctx.store.ambientLight,
            clearColor: ctx.store.environment.clearColor,
            fogEnabled: ctx.store.environment.fogEnabled,
            skyboxPreset: ctx.store.environment.skyboxPreset,
          },
          inputPreset: ctx.store.inputPreset,
          engineMode: ctx.store.engineMode,
        },
      };
    }

    // detail === 'full'
    const entities = nodes.map((node) => ({
      id: node.entityId,
      name: node.name,
      type: inferEntityType(node),
      components: node.components,
      visible: node.visible,
      parentId: node.parentId,
      children: node.children,
      hasPhysics: node.components.some((c) => c.includes('Physics')),
      hasScript: !!ownEntry(ctx.store.allScripts, node.entityId),
      hasAudio: node.components.some((c) => c.includes('Audio')),
      hasParticles: node.components.some((c) => c.includes('Particle')),
      gameComponents: (ctx.store.allGameComponents ? ownEntry(ctx.store.allGameComponents, node.entityId) : undefined) ?? [],
      terrain: (ctx.store.terrainData ? ownEntry(ctx.store.terrainData, node.entityId) : undefined) ?? null,
    }));

    return {
      success: true,
      result: {
        entities,
        environment: {
          ambient: ctx.store.ambientLight,
          environment: ctx.store.environment,
          postProcessing: ctx.store.postProcessing,
        },
        inputBindings: ctx.store.inputBindings,
        inputPreset: ctx.store.inputPreset,
        audioBuses: ctx.store.audioBuses,
        scenes: ctx.store.scenes,
        engineMode: ctx.store.engineMode,
      },
    };
  },

  analyze_gameplay: async (_args, ctx): Promise<ExecutionResult> => {
    const { sceneGraph } = ctx.store;
    const allNodes = Object.values(sceneGraph.nodes);

    const analysis: GameplayAnalysis = {
      entityCount: allNodes.length,
      mechanics: [],
      entityRoles: [],
      issues: [],
      suggestions: [],
    };

    for (const node of allNodes) {
      const components = (ctx.store.allGameComponents ? ownEntry(ctx.store.allGameComponents, node.entityId) : undefined) ?? [];
      const hasPhysics = node.components.some((c) => c.includes('Physics'));
      const hasScript = !!ownEntry(ctx.store.allScripts, node.entityId);

      const role = identifyRole(node, components, hasPhysics, hasScript);
      analysis.entityRoles.push({ name: node.name, id: node.entityId, role });
    }

    if (analysis.entityRoles.some((e) => e.role === 'player')) analysis.mechanics.push('player_character');
    if (ctx.store.inputBindings.length > 0) analysis.mechanics.push('input_system');
    if (ctx.store.physicsEnabled) analysis.mechanics.push('physics');
    if (Object.keys(ctx.store.allScripts).length > 0) analysis.mechanics.push('scripting');
    if (analysis.entityRoles.some((e) => e.role === 'collectible')) analysis.mechanics.push('collectibles');
    if (analysis.entityRoles.some((e) => e.role === 'checkpoint')) analysis.mechanics.push('checkpoints');
    if (analysis.entityRoles.some((e) => e.role === 'goal')) analysis.mechanics.push('win_condition');

    const players = analysis.entityRoles.filter((e) => e.role === 'player');
    if (players.length === 0 && allNodes.length > 0) {
      analysis.issues.push('No player character found. Consider adding a character_controller component.');
    }
    if (players.length > 1) {
      analysis.issues.push(
        `Multiple potential player characters: ${players.map((p) => p.name).join(', ')}. Only one should have character_controller.`
      );
    }
    if (ctx.store.inputBindings.length === 0 && players.length > 0) {
      analysis.issues.push('Player character exists but no input bindings are configured.');
    }

    const collectibles = analysis.entityRoles.filter((e) => e.role === 'collectible');
    const winConditions = allNodes.filter((n) =>
      ((ctx.store.allGameComponents ? ownEntry(ctx.store.allGameComponents, n.entityId) : undefined) ?? []).some((c) => c.type === 'winCondition')
    );
    if (collectibles.length > 0 && winConditions.length === 0) {
      analysis.suggestions.push(
        'Scene has collectibles but no win condition. Consider adding a win_condition component.'
      );
    }

    const dynamicEntities = allNodes.filter((n) =>
      n.components.some((c) => c.includes('Physics'))
    );
    if (dynamicEntities.length > 0 && ctx.store.environment.fogEnabled === false) {
      analysis.suggestions.push(
        'Scene has dynamic physics objects. Consider adding fog or skybox for depth perception.'
      );
    }

    const lights = analysis.entityRoles.filter((e) => e.role === 'light');
    if (lights.length === 0 && allNodes.length > 5) {
      analysis.suggestions.push(
        'No dedicated lights found. Consider adding point or directional lights for better visuals.'
      );
    }

    return { success: true, result: analysis };
  },

  arrange_entities: async (args, ctx): Promise<ExecutionResult> => {
    const entityIds = args.entityIds as string[];
    const pattern = args.pattern as string;
    const center = (args.center as [number, number, number]) ?? [0, 0, 0];
    const yOffset = (args.yOffset as number) ?? 0;
    const spacing = (args.spacing as number) ?? 2.0;
    const radius = (args.radius as number) ?? 5.0;
    const scatterRadius = (args.scatterRadius as number) ?? 10.0;
    const scatterSeed = (args.scatterSeed as number) ?? Date.now();
    const faceCenter = (args.faceCenter as boolean) ?? false;
    const direction = (args.direction as [number, number, number]) ?? [1, 0, 0];
    const pathPoints = (args.pathPoints as [number, number, number][]) ?? [];
    const gridColumns = (args.gridColumns as number) ?? Math.ceil(Math.sqrt(entityIds.length));

    const operations: Array<{ action: string; success: boolean; entityId?: string; error?: string }> = [];

    for (let i = 0; i < entityIds.length; i++) {
      const entityId = entityIds[i];
      const node = ownEntry(ctx.store.sceneGraph.nodes, entityId);
      if (!node) {
        operations.push({ action: `arrange "${entityId}"`, success: false, error: 'Entity not found' });
        continue;
      }

      let newPosition: [number, number, number] = [0, 0, 0];

      try {
        if (pattern === 'grid') {
          const cols = gridColumns;
          const rows = Math.ceil(entityIds.length / cols);
          const row = Math.floor(i / cols);
          const col = i % cols;
          newPosition = [
            center[0] + col * spacing - ((cols - 1) * spacing) / 2,
            center[1] + yOffset,
            center[2] + row * spacing - ((rows - 1) * spacing) / 2,
          ];
        } else if (pattern === 'circle') {
          const theta = (i * (2 * Math.PI)) / entityIds.length;
          newPosition = [
            center[0] + radius * Math.cos(theta),
            center[1] + yOffset,
            center[2] + radius * Math.sin(theta),
          ];
          if (faceCenter) {
            const rotY = Math.atan2(-Math.sin(theta), -Math.cos(theta));
            ctx.store.updateTransform(entityId, 'rotation', [0, rotY, 0]);
          }
        } else if (pattern === 'line') {
          const t = i * spacing;
          const dirLength = Math.sqrt(direction[0] ** 2 + direction[1] ** 2 + direction[2] ** 2);
          const normDir = [
            direction[0] / dirLength,
            direction[1] / dirLength,
            direction[2] / dirLength,
          ];
          newPosition = [
            center[0] + normDir[0] * t,
            center[1] + normDir[1] * t + yOffset,
            center[2] + normDir[2] * t,
          ];
        } else if (pattern === 'scatter') {
          const rng = mulberry32(scatterSeed + i);
          const randX = (rng() * 2 - 1) * scatterRadius;
          const randZ = (rng() * 2 - 1) * scatterRadius;
          newPosition = [center[0] + randX, center[1] + yOffset, center[2] + randZ];
        } else if (pattern === 'path') {
          if (pathPoints.length < 2) {
            throw new Error('Path pattern requires at least 2 waypoints');
          }
          let totalLength = 0;
          const segmentLengths: number[] = [];
          for (let j = 0; j < pathPoints.length - 1; j++) {
            const dx = pathPoints[j + 1][0] - pathPoints[j][0];
            const dy = pathPoints[j + 1][1] - pathPoints[j][1];
            const dz = pathPoints[j + 1][2] - pathPoints[j][2];
            const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
            segmentLengths.push(len);
            totalLength += len;
          }

          const targetDist = entityIds.length <= 1 ? 0 : (i / (entityIds.length - 1)) * totalLength;
          let accumulatedDist = 0;
          let segmentIndex = 0;
          for (let j = 0; j < segmentLengths.length; j++) {
            if (accumulatedDist + segmentLengths[j] >= targetDist) {
              segmentIndex = j;
              break;
            }
            accumulatedDist += segmentLengths[j];
          }

          const segLen = segmentLengths[segmentIndex] || 1;
          const localT = (targetDist - accumulatedDist) / segLen;
          const p1 = pathPoints[segmentIndex];
          const p2 = pathPoints[segmentIndex + 1];
          newPosition = [
            p1[0] + localT * (p2[0] - p1[0]),
            p1[1] + localT * (p2[1] - p1[1]) + yOffset,
            p1[2] + localT * (p2[2] - p1[2]),
          ];
        } else {
          throw new Error(`Unknown pattern: ${pattern}`);
        }

        ctx.store.updateTransform(entityId, 'position', newPosition);
        operations.push({ action: `arrange "${node.name}"`, success: true, entityId });
      } catch (err) {
        operations.push({
          action: `arrange "${node.name}"`,
          success: false,
          entityId,
          error: err instanceof Error ? err.message : 'Failed to arrange',
        });
      }
    }

    const successCount = operations.filter((op) => op.success).length;
    return {
      success: successCount === operations.length,
      result: { arranged: successCount, pattern, operations },
    };
  },

  create_scene_from_description: async (args, ctx): Promise<ExecutionResult> => {
    const entities = args.entities as Array<Record<string, unknown>>;
    const clearExisting = (args.clearExisting as boolean) ?? false;
    const envSettings = args.environment as Record<string, unknown> | undefined;
    const results: Array<{ action: string; success: boolean; entityId?: string; error?: string }> = [];
    const nameToId: Record<string, string> = Object.create(null) as Record<string, string>;
    const corrections: GameComponentFieldCorrection[] = [];

    // `newScene()` returns false when the engine refuses to clear the scene.
    // Discarding it would spawn every entity below on top of the scene the user
    // asked to replace, then report success — the same false-success class
    // `newScene` was made boolean to close (#10056). Stop before spawning.
    if (clearExisting) {
      const beforeReplacement = useEditorStore.getState();
      if (beforeReplacement.engineMode !== 'edit' && isTabHidden()) {
        return {
          success: false,
          error: 'The existing scene was not cleared. Make the editor tab visible before replacing a running or paused scene, then try again.',
        };
      }
      let cleared: boolean;
      try {
        cleared = ctx.store.newScene();
      } catch (error) {
        // A THROWN `new_scene` is re-raised after the store has locked saving
        // (#10079, #10202): the viewport may be half-cleared, so nothing may
        // be spawned onto it and the user is told to reload. Only the typed
        // engine throw carries that lockout; anything else is rethrown —
        // still before spawning — for the executor's generic catch to report
        // as the plain failure it is (#10202 review).
        if (!(error instanceof EngineDispatchThrewError)) throw error;
        const threw = sceneDispatchThrewResult('The existing scene could not be cleared', error);
        return { ...threw, error: `${threw.error} Nothing was created.` };
      }
      if (cleared === false) {
        // By cause (#10202 review): the store also answers `false` when no
        // engine is attached yet, or when browser storage refused the
        // registry write that precedes the dispatch — neither is the engine
        // refusing, and the model should not be told it was.
        return {
          success: false,
          error: `${describeNewSceneRefusal(ctx.store.newSceneRefusal())} The existing scene was not cleared, so nothing was created.`,
        };
      }
      if (beforeReplacement.engineMode !== 'edit' && !(await waitForReplacementInEdit(beforeReplacement))) {
        return {
          success: false,
          error: 'The engine accepted the new scene, but its return to Edit was not confirmed or the scene changed. Nothing was created. Check the scene before trying again.',
        };
      }
    }

    if (envSettings) {
      if (envSettings.ambientColor || envSettings.ambientBrightness) {
        const ambientUpdate: Record<string, unknown> = {};
        if (envSettings.ambientColor) ambientUpdate.color = envSettings.ambientColor;
        if (envSettings.ambientBrightness) ambientUpdate.brightness = envSettings.ambientBrightness;
        ctx.store.updateAmbientLight(ambientUpdate);
      }
      if (envSettings.skyboxPreset) ctx.store.setSkybox(envSettings.skyboxPreset as string);
      if (envSettings.fogEnabled !== undefined) {
        const fogUpdate: Record<string, unknown> = { fogEnabled: envSettings.fogEnabled };
        if (envSettings.fogColor) fogUpdate.fogColor = envSettings.fogColor;
        if (envSettings.fogStart !== undefined) fogUpdate.fogStart = envSettings.fogStart;
        if (envSettings.fogEnd !== undefined) fogUpdate.fogEnd = envSettings.fogEnd;
        ctx.store.updateEnvironment(fogUpdate);
      }
    }

    for (const ent of entities) {
      try {
        const entType = ent.type as string;
        const entName = ent.name as string;

        const entityId = ctx.store.spawnEntity(entType as EntityType, entName);
        if (!entityId) throw new Error('spawn failed');
        nameToId[entName] = entityId;

        if (ent.position) ctx.store.updateTransform(entityId, 'position', ent.position as [number, number, number]);
        if (ent.rotation) ctx.store.updateTransform(entityId, 'rotation', toRadians(ent.rotation as [number, number, number]));
        if (ent.scale) ctx.store.updateTransform(entityId, 'scale', ent.scale as [number, number, number]);

        if (ent.material) {
          const matInput = ent.material as Record<string, unknown>;
          if (matInput.presetId) {
            const preset = getPresetById(matInput.presetId as string);
            if (preset) ctx.store.updateMaterial(entityId, preset.data);
          } else {
            ctx.store.updateMaterial(entityId, buildMaterialFromPartial(matInput));
          }
        }

        if (ent.light) {
          ctx.store.updateLight(entityId, buildLightFromPartial(ent.light as Record<string, unknown>));
        }

        if (ent.physics) {
          ctx.store.togglePhysics(entityId, true);
          ctx.store.updatePhysics(entityId, buildPhysicsFromPartial(ent.physics as Record<string, unknown>));
        }

        if (ent.gameComponent) {
          const componentType = ent.gameComponent as string;
          const componentProps = (ent.gameComponentProps as Record<string, unknown>) ?? {};
          // `buildStoreComponent`, not `parseGameComponentWire`: this tool's
          // documented contract is a snake_case component TYPE alongside STORE
          // field names, which is the mixed vocabulary every other call in this
          // file speaks. `parseGameComponentWire` renames out of the ENGINE's
          // vocabulary, so it would read `dialogueTreeId`/`interactionRadius` and
          // answer a fully-defaulted dialogue trigger for a bag that named every
          // field — `dialogueTrigger` is the one component whose store field names
          // diverge from the Rust struct's, so it is also the only one where the
          // choice is visible at all.
          attachModelComponent(ctx, entityId, componentType, componentProps, corrections);
        }

        results.push({ action: `spawn "${entName}"`, success: true, entityId });
      } catch (err) {
        results.push({
          action: `spawn "${ent.name as string}"`,
          success: false,
          error: err instanceof Error ? err.message : 'Spawn failed',
        });
      }
    }

    for (const ent of entities) {
      const childId = ownEntry(nameToId, ent.name as string);
      const parentId = typeof ent.parentName === 'string' ? ownEntry(nameToId, ent.parentName) : undefined;
      if (childId && parentId) {
        ctx.store.reparentEntity(childId, parentId);
      }
    }

    return { success: true, result: buildCompoundResult(results, nameToId, corrections) };
  },

  create_level_layout: async (args, ctx): Promise<ExecutionResult> => {
    const levelName = (args.levelName as string) ?? 'Level';
    const ground = args.ground as Record<string, unknown> | undefined;
    const walls = (args.walls as Array<Record<string, unknown>>) ?? [];
    const obstacles = (args.obstacles as Array<Record<string, unknown>>) ?? [];
    const spawnPoints = (args.spawnPoints as Array<Record<string, unknown>>) ?? [];
    const goals = (args.goals as Array<Record<string, unknown>>) ?? [];
    const inputPreset = args.inputPreset as string | undefined;

    const results: Array<{ action: string; success: boolean; entityId?: string; error?: string }> = [];
    const nameToId: Record<string, string> = Object.create(null) as Record<string, string>;
    const corrections: GameComponentFieldCorrection[] = [];

    const rootId = ctx.store.spawnEntity('cube', levelName);
    if (!rootId) return { success: false, error: 'Failed to create level root' };
    nameToId[levelName] = rootId;
    ctx.store.updateTransform(rootId, 'scale', [1, 1, 1]);
    results.push({ action: `create root "${levelName}"`, success: true, entityId: rootId });

    if (ground) {
      try {
        const width = (ground.width as number) ?? 20;
        const depth = (ground.depth as number) ?? 20;
        const useTerrain = (ground.useTerrain as boolean) ?? false;

        if (useTerrain) {
          const terrainConfig = (ground.terrainConfig as Record<string, unknown>) ?? {};
          // `spawnTerrain` now returns the id it handed the engine, so this is
          // the same synchronous path the primitive branch uses. Reading
          // `primaryId` here was the stale-read defect #8748 fixed for
          // primitives: `primaryId` is only written by the async
          // SELECTION_CHANGED event, so on a fresh scene it was still null and
          // the terrain ground was silently dropped.
          const groundId = ctx.store.spawnTerrain(terrainConfig);
          if (groundId) {
            nameToId['Ground'] = groundId;
            ctx.store.reparentEntity(groundId, rootId);
            results.push({ action: 'create terrain ground', success: true, entityId: groundId });
          } else {
            // `spawnTerrain` returns undefined only when the engine isn't loaded
            // and nothing was dispatched. Surface that as an explicit failure
            // instead of silently omitting the ground op — otherwise the caller
            // sees a compound result that falsely implies the ground exists.
            results.push({
              action: 'create terrain ground',
              success: false,
              error: 'terrain spawn failed — engine not ready, ground not created',
            });
          }
        } else {
          const groundId = ctx.store.spawnEntity('plane', 'Ground');
          if (groundId) {
            nameToId['Ground'] = groundId;
            ctx.store.updateTransform(groundId, 'scale', [width / 2, 1, depth / 2]);
            if (ground.material) {
              ctx.store.updateMaterial(groundId, buildMaterialFromPartial(ground.material as Record<string, unknown>));
            }
            ctx.store.reparentEntity(groundId, rootId);
            results.push({ action: 'create ground plane', success: true, entityId: groundId });
          }
        }
      } catch (err) {
        results.push({
          action: 'create ground',
          success: false,
          error: err instanceof Error ? err.message : 'Failed',
        });
      }
    }

    for (let i = 0; i < walls.length; i++) {
      const wall = walls[i];
      try {
        const name = (wall.name as string) ?? `Wall_${i}`;
        const start = wall.start as [number, number, number];
        const end = wall.end as [number, number, number];
        const height = (wall.height as number) ?? 3;
        const thickness = (wall.thickness as number) ?? 0.3;

        const geom = wallFromStartEnd(start, end, height, thickness);

        const wallId = ctx.store.spawnEntity('cube', name);
        if (wallId) {
          nameToId[name] = wallId;
          ctx.store.updateTransform(wallId, 'position', geom.position);
          ctx.store.updateTransform(wallId, 'rotation', geom.rotation);
          ctx.store.updateTransform(wallId, 'scale', geom.scale);
          ctx.store.togglePhysics(wallId, true);
          ctx.store.updatePhysics(wallId, buildPhysicsFromPartial({ bodyType: 'fixed' }));
          if (wall.material) {
            ctx.store.updateMaterial(wallId, buildMaterialFromPartial(wall.material as Record<string, unknown>));
          }
          ctx.store.reparentEntity(wallId, rootId);
          results.push({ action: `create wall "${name}"`, success: true, entityId: wallId });
        }
      } catch (err) {
        results.push({
          action: `create wall ${i}`,
          success: false,
          error: err instanceof Error ? err.message : 'Failed',
        });
      }
    }

    for (let i = 0; i < obstacles.length; i++) {
      const obstacle = obstacles[i];
      try {
        const obstType = obstacle.type as string;
        const obstName = (obstacle.name as string) ?? `Obstacle_${i}`;
        const position = obstacle.position as [number, number, number];
        const scale = obstacle.scale as [number, number, number] | undefined;

        const obstId = ctx.store.spawnEntity(obstType as EntityType, obstName);
        if (obstId) {
          nameToId[obstName] = obstId;
          ctx.store.updateTransform(obstId, 'position', position);
          if (scale) ctx.store.updateTransform(obstId, 'scale', scale);
          if (obstacle.material) {
            ctx.store.updateMaterial(obstId, buildMaterialFromPartial(obstacle.material as Record<string, unknown>));
          }
          if (obstacle.physics) {
            ctx.store.togglePhysics(obstId, true);
            ctx.store.updatePhysics(obstId, buildPhysicsFromPartial(obstacle.physics as Record<string, unknown>));
          }
          if (obstacle.gameComponent) {
            attachModelComponent(
              ctx,
              obstId,
              obstacle.gameComponent as string,
              (obstacle.gameComponentProps as Record<string, unknown>) ?? {},
              corrections,
            );
          }
          ctx.store.reparentEntity(obstId, rootId);
          results.push({ action: `create obstacle "${obstName}"`, success: true, entityId: obstId });
        }
      } catch (err) {
        results.push({
          action: `create obstacle ${i}`,
          success: false,
          error: err instanceof Error ? err.message : 'Failed',
        });
      }
    }

    for (let i = 0; i < spawnPoints.length; i++) {
      const sp = spawnPoints[i];
      try {
        const isPlayerSpawn = (sp.isPlayerSpawn as boolean) ?? false;
        const spName = (sp.name as string) ?? (isPlayerSpawn ? 'PlayerSpawn' : `SpawnPoint_${i}`);
        const position = sp.position as [number, number, number];

        const spId = ctx.store.spawnEntity('sphere', spName);
        if (spId) {
          nameToId[spName] = spId;
          ctx.store.updateTransform(spId, 'position', position);
          ctx.store.updateTransform(spId, 'scale', [0.3, 0.3, 0.3]);
          ctx.store.updateMaterial(spId, buildMaterialFromPartial({ baseColor: [0, 1, 0, 0.5], unlit: true }));
          ctx.store.reparentEntity(spId, rootId);
          results.push({ action: `create spawn point "${spName}"`, success: true, entityId: spId });
        }
      } catch (err) {
        results.push({
          action: `create spawn point ${i}`,
          success: false,
          error: err instanceof Error ? err.message : 'Failed',
        });
      }
    }

    for (let i = 0; i < goals.length; i++) {
      const goal = goals[i];
      try {
        const goalName = (goal.name as string) ?? `Goal_${i}`;
        const position = goal.position as [number, number, number];
        const goalType = (goal.type as string) ?? 'reach';

        const goalId = ctx.store.spawnEntity('sphere', goalName);
        if (goalId) {
          nameToId[goalName] = goalId;
          ctx.store.updateTransform(goalId, 'position', position);
          ctx.store.updateTransform(goalId, 'scale', [0.5, 0.5, 0.5]);
          ctx.store.updateMaterial(goalId, buildMaterialFromPartial({ baseColor: [1, 1, 0, 1], unlit: true }));

          if (goal.gameComponent) {
            attachModelComponent(
              ctx,
              goalId,
              goal.gameComponent as string,
              (goal.gameComponentProps as Record<string, unknown>) ?? {},
              corrections,
            );
          } else if (goalType === 'reach') {
            const triggerComp = buildStoreComponent('trigger_zone', {
              eventName: 'goal_reached',
              oneShot: true,
            });
            if (triggerComp) ctx.store.addGameComponent(goalId, triggerComp);
          }

          ctx.store.reparentEntity(goalId, rootId);
          results.push({ action: `create goal "${goalName}"`, success: true, entityId: goalId });
        }
      } catch (err) {
        results.push({
          action: `create goal ${i}`,
          success: false,
          error: err instanceof Error ? err.message : 'Failed',
        });
      }
    }

    if (inputPreset) {
      ctx.store.setInputPreset(inputPreset as 'fps' | 'platformer' | 'topdown' | 'racing');
    }

    return { success: true, result: buildCompoundResult(results, nameToId, corrections) };
  },

  setup_character: async (args, ctx): Promise<ExecutionResult> => {
    const charName = (args.name as string) ?? 'Player';
    const position = (args.position as [number, number, number]) ?? [0, 1, 0];
    const entityType = (args.entityType as string) ?? 'capsule';
    const material = args.material as Record<string, unknown> | undefined;
    const controller = (args.controller as Record<string, unknown>) ?? {};
    const health = args.health as Record<string, unknown> | undefined | null;
    // No fallback. A caller that names a preset gets it; one that does not
    // keeps the scene's own bindings, rather than being told it is a platformer.
    const inputPreset = args.inputPreset as string | undefined;
    const cameraFollow = (args.cameraFollow as boolean) ?? true;

    const results: Array<{ action: string; success: boolean; entityId?: string; error?: string }> = [];
    const nameToId: Record<string, string> = Object.create(null) as Record<string, string>;
    const corrections: GameComponentFieldCorrection[] = [];

    try {
      const charId = ctx.store.spawnEntity(entityType as EntityType, charName);
      if (!charId) throw new Error('Character spawn failed');
      nameToId[charName] = charId;

      ctx.store.updateTransform(charId, 'position', position);

      if (material) ctx.store.updateMaterial(charId, buildMaterialFromPartial(material));

      ctx.store.togglePhysics(charId, true);
      const physData = buildPhysicsFromPartial({
        bodyType: 'dynamic',
        colliderShape: 'capsule',
        lockRotationX: true,
        lockRotationZ: true,
      });
      ctx.store.updatePhysics(charId, physData);

      attachModelComponent(ctx, charId, 'character_controller', controller, corrections);

      if (health !== null) {
        attachModelComponent(ctx, charId, 'health', health ?? {}, corrections);
      }

      // ONLY IF THE CALLER NAMED ONE. This ran unconditionally on a value that
      // defaulted to 'platformer', so setting up a character quietly decided
      // what kind of game it was in. With the default gone the call has to be
      // guarded, or it reaches the store as `setInputPreset(undefined)`.
      if (inputPreset) {
        ctx.store.setInputPreset(inputPreset as 'fps' | 'platformer' | 'topdown' | 'racing');
      }

      if (cameraFollow) {
        // Use forge.camera.setTarget with entity ID (not coordinates)
        // The game camera system handles follow offset natively
        const scriptSource = `forge.camera.setTarget("${charId}");`;
        ctx.store.setScript(charId, scriptSource, true);
      }

      results.push({ action: `setup character "${charName}"`, success: true, entityId: charId });
    } catch (err) {
      results.push({
        action: `setup character "${charName}"`,
        success: false,
        error: err instanceof Error ? err.message : 'Setup failed',
      });
    }

    return { success: true, result: buildCompoundResult(results, nameToId, corrections) };
  },

  configure_game_mechanics: async (args, ctx): Promise<ExecutionResult> => {
    const inputPreset = args.inputPreset as string | undefined;
    const customBindings = (args.customBindings as Array<Record<string, unknown>>) ?? [];
    const entityConfigs = (args.entityConfigs as Array<Record<string, unknown>>) ?? [];
    const qualityPreset = args.qualityPreset as string | undefined;
    const gravity = (args.physicsDefaults as { gravity?: unknown } | undefined)?.gravity;
    const physicsDefaults = typeof gravity === 'number' && Number.isFinite(gravity) ? { gravityScale: gravity } : {};

    const results: Array<{ action: string; success: boolean; entityId?: string; error?: string }> = [];
    const corrections: GameComponentFieldCorrection[] = [];
    const entityNames = new Map<string, string>();

    if (inputPreset) {
      ctx.store.setInputPreset(inputPreset as 'fps' | 'platformer' | 'topdown' | 'racing');
      results.push({ action: `set input preset "${inputPreset}"`, success: true });
    }

    for (const binding of customBindings) {
      try {
        const inputBinding: InputBinding = {
          actionName: binding.actionName as string,
          actionType: (binding.actionType as 'digital' | 'axis') ?? 'digital',
          sources: (binding.sources as string[]) ?? [],
          positiveKeys: binding.positiveKeys as string[] | undefined,
          negativeKeys: binding.negativeKeys as string[] | undefined,
          deadZone: binding.deadZone as number | undefined,
        };
        ctx.store.setInputBinding(inputBinding);
        results.push({ action: `add binding "${inputBinding.actionName}"`, success: true });
      } catch (err) {
        results.push({
          action: 'add binding',
          success: false,
          error: err instanceof Error ? err.message : 'Binding failed',
        });
      }
    }

    const mechIndex = buildEntityIndex(ctx.store.sceneGraph);
    for (const config of entityConfigs) {
      try {
        const entityName = config.entityName as string;
        const entityId = findEntityByName(mechIndex, entityName);
        if (!entityId) {
          results.push({ action: `configure "${entityName}"`, success: false, error: 'Entity not found' });
          continue;
        }

        if (config.physics) {
          ctx.store.togglePhysics(entityId, true);
          // Only the given values: the engine keeps the others of this object.
          ctx.dispatchCommand('update_physics', buildPhysicsPatch(entityId, {
            ...physicsDefaults,
            ...(config.physics as Parameters<typeof buildPhysicsPatch>[1]),
          }));
        }

        if (config.gameComponents) {
          const components = config.gameComponents as Array<Record<string, unknown>>;
          for (const comp of components) {
            attachModelComponent(
              ctx,
              entityId,
              comp.type as string,
              (comp.props as Record<string, unknown>) ?? {},
              corrections,
            );
          }
          entityNames.set(entityId, entityName);
        }

        if (config.script) {
          const script = config.script as Record<string, unknown>;
          // Text only, as the approval question reads it (`scriptsOf`): anything else was not shown.
          if (typeof script.source === 'string' && script.source !== '') {
            ctx.store.setScript(entityId, script.source, true, script.template as string | undefined);
          }
        }

        results.push({ action: `configure "${entityName}"`, success: true, entityId });
      } catch (err) {
        results.push({
          action: 'configure entity',
          success: false,
          error: err instanceof Error ? err.message : 'Configuration failed',
        });
      }
    }

    if (qualityPreset) {
      ctx.store.setQualityPreset(qualityPreset as 'low' | 'medium' | 'high' | 'ultra');
      results.push({ action: `set quality preset "${qualityPreset}"`, success: true });
    }

    const successCount = results.filter((r) => r.success).length;
    return {
      success: successCount === results.length,
      result: {
        configured: successCount,
        operations: results,
        summary: withCorrectionSummary(
          `Configured ${successCount} settings/entities.`,
          corrections,
          (entityId) => entityNames.get(entityId),
        ),
        corrections,
      },
    };
  },

  apply_style: async (args, ctx): Promise<ExecutionResult> => {
    const p = parseArgs(zStyle, args);
    if (p.error) return p.error;
    const { targetEntityIds, palette, materialOverrides, lighting, postProcessing } = p.data;

    const results: Array<{ action: string; success: boolean; entityId?: string; error?: string }> = [];

    let targets: string[] = [];
    if (targetEntityIds) {
      targets = targetEntityIds.filter((id) => ownEntry(ctx.store.sceneGraph.nodes, id) !== undefined);
    } else {
      const styleIndex = buildEntityIndex(ctx.store.sceneGraph);
      const meshSet = styleIndex.byComponent.get('Mesh3d');
      targets = meshSet ? [...meshSet] : [];
    }

    if (palette && targets.length > 0) {
      const entitiesWithVolume = targets
        .map((id, idx) => ({ id, volume: targets.length - idx }))
        .sort((a, b) => b.volume - a.volume);

      const thirdSize = Math.ceil(entitiesWithVolume.length / 3);
      for (let i = 0; i < entitiesWithVolume.length; i++) {
        const entityId = entitiesWithVolume[i].id;
        const second = i < thirdSize * 2 ? palette.secondary : undefined;
        const color = (i < thirdSize ? palette.primary : second) ?? palette.accent;
        if (!color) continue;
        // Only the colour: the engine keeps the rest of each material.
        ctx.dispatchCommand('update_material', { entityId, baseColor: color });
        results.push({
          // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- a blank entity display name is unset; falls back to showing the raw entity id
          action: `apply palette to ${ownEntry(ctx.store.sceneGraph.nodes, entityId)?.name || entityId}`,
          success: true,
          entityId,
        });
      }
    }

    if (materialOverrides && targets.length > 0) {
      for (const entityId of targets) {
        try {
          const { metallic, roughness, emissiveMultiplier } = materialOverrides;
          let emissive: MaterialData['emissive'] | undefined;
          if (emissiveMultiplier !== undefined) {
            const { object, error } = await askAbout(ctx, entityId);
            if (error) throw new Error(error.error);
            const current = object.material?.emissive ?? [0, 0, 0, 1];
            emissive = [
              current[0] * emissiveMultiplier,
              current[1] * emissiveMultiplier,
              current[2] * emissiveMultiplier,
              current[3],
            ];
          }
          ctx.dispatchCommand('update_material', {
            entityId,
            ...omitUndefinedValues({ metallic, perceptualRoughness: roughness, emissive }),
          });
          results.push({
            // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- a blank entity display name is unset; falls back to showing the raw entity id
            action: `apply material override to ${ownEntry(ctx.store.sceneGraph.nodes, entityId)?.name || entityId}`,
            success: true,
            entityId,
          });
        } catch (err) {
          results.push({
            action: `apply material override to ${entityId}`,
            success: false,
            entityId,
            error: err instanceof Error ? err.message : 'Failed',
          });
        }
      }
    }

    if (lighting) {
      if (lighting.ambientColor || lighting.ambientBrightness) {
        const ambientUpdate: Record<string, unknown> = {};
        if (lighting.ambientColor) ambientUpdate.color = lighting.ambientColor;
        if (lighting.ambientBrightness) ambientUpdate.brightness = lighting.ambientBrightness;
        ctx.store.updateAmbientLight(ambientUpdate);
        results.push({ action: 'update ambient light', success: true });
      }

      if (lighting.skyboxPreset) {
        ctx.store.setSkybox(lighting.skyboxPreset);
        results.push({ action: `set skybox "${lighting.skyboxPreset}"`, success: true });
      }

      if (lighting.fogEnabled !== undefined) {
        const fogUpdate: Record<string, unknown> = { fogEnabled: lighting.fogEnabled };
        if (lighting.fogColor) fogUpdate.fogColor = lighting.fogColor;
        if (lighting.fogStart !== undefined) fogUpdate.fogStart = lighting.fogStart;
        if (lighting.fogEnd !== undefined) fogUpdate.fogEnd = lighting.fogEnd;
        ctx.store.updateEnvironment(fogUpdate);
        results.push({ action: 'update fog settings', success: true });
      }
    }

    if (postProcessing) {
      const {
        bloomEnabled, bloomIntensity, chromaticAberrationEnabled, chromaticAberrationStrength,
        colorGradingExposure, colorGradingSaturation, sharpeningEnabled,
      } = postProcessing;
      const grading = omitUndefinedValues({ exposure: colorGradingExposure, postSaturation: colorGradingSaturation });
      const effects = {
        bloom: omitUndefinedValues({ enabled: bloomEnabled, intensity: bloomIntensity }),
        chromaticAberration: omitUndefinedValues({ enabled: chromaticAberrationEnabled, intensity: chromaticAberrationStrength }),
        // It has no switch of its own here, and its values do nothing while it is off.
        colorGrading: Object.keys(grading).length > 0 ? { enabled: true, global: grading } : {},
        sharpening: omitUndefinedValues({ enabled: sharpeningEnabled }),
      };
      const changed = Object.fromEntries(Object.entries(effects).filter(([, values]) => Object.keys(values).length > 0));
      const response = ctx.dispatchCommand('update_post_processing', changed);
      results.push(response && !response.success
        ? { action: 'update post-processing', success: false, error: response.error ?? 'The engine refused the change.' }
        : { action: 'update post-processing', success: true });
    }

    const successCount = results.filter((r) => r.success).length;
    return {
      success: successCount === results.length,
      result: {
        appliedTo: targets.length,
        operations: results,
        summary: `Applied style to ${targets.length} entities with ${successCount} operations.`,
      },
    };
  },

  setup_game_from_description: async (args, ctx): Promise<ExecutionResult> => {
    const parsed = parseArgs(zSetupGameFromDescription, args);
    if (parsed.error) return parsed.error;
    const { description, genre, targetTier } = parsed.data;

    const plan = planGameFromDescription(description, genre);
    const operations: Array<{ action: string; success: boolean; entityId?: string; error?: string }> = [];
    const nameToId: Record<string, string> = Object.create(null) as Record<string, string>;

    // Deterministic spawn helper: spawn by type/name, capture the returned id
    // (the #8748 fix — never read ctx.store.primaryId after a spawn), record the
    // op, and run an optional configuration callback. Returns the id or null.
    const spawn = (
      type: EntityType,
      name: string,
      configure?: (id: string) => void,
    ): string | null => {
      try {
        const id = ctx.store.spawnEntity(type, name);
        if (!id) {
          operations.push({ action: `spawn "${name}"`, success: false, error: 'spawn failed' });
          return null;
        }
        nameToId[name] = id;
        configure?.(id);
        operations.push({ action: `spawn "${name}"`, success: true, entityId: id });
        return id;
      } catch (err) {
        operations.push({
          action: `spawn "${name}"`,
          success: false,
          error: err instanceof Error ? err.message : 'spawn failed',
        });
        return null;
      }
    };

    // (1) Project type (2d vs 3d) — drives camera/rendering defaults.
    ctx.store.setProjectType(plan.projectType);
    operations.push({ action: `set project type "${plan.projectType}"`, success: true });

    // (2) Environment: a directional skybox + ambient light so the scaffold is
    // visible immediately. Deterministic — no randomness.
    ctx.store.setSkybox('day');
    ctx.store.updateAmbientLight({ color: [1, 1, 1], brightness: 1 });
    operations.push({ action: 'set environment (skybox + ambient)', success: true });

    // (3) Ground plane — fixed body so the player has something to stand on.
    spawn('plane', 'Ground', (id) => {
      ctx.store.updateTransform(id, 'scale', [10, 1, 10]);
      ctx.store.togglePhysics(id, true);
      ctx.store.updatePhysics(id, buildPhysicsFromPartial({ bodyType: 'fixed' }));
    });

    // (3) Player — capsule with dynamic physics, character controller, health.
    const playerId = spawn('capsule', 'Player', (id) => {
      ctx.store.updateTransform(id, 'position', [0, 1, 0]);
      ctx.store.togglePhysics(id, true);
      ctx.store.updatePhysics(
        id,
        buildPhysicsFromPartial({
          bodyType: 'dynamic',
          colliderShape: 'capsule',
          lockRotationX: true,
          lockRotationZ: true,
        }),
      );
      const controller = buildStoreComponent('character_controller', {});
      if (controller) ctx.store.addGameComponent(id, controller);
      const health = buildStoreComponent('health', {});
      if (health) ctx.store.addGameComponent(id, health);
    });

    // (3) Enemies — deterministic line layout. Chase-type enemies follow the
    // player (needs the player id, hence player spawns first); otherwise patrol
    // via a moving_platform waypoint loop. If the player spawn failed (playerId
    // is null), a 'follower' would get targetEntityId: null and chase nothing —
    // so fall back to patrol, keeping enemies functional rather than inert.
    for (let i = 0; i < plan.enemyCount; i++) {
      const offset = (i - (plan.enemyCount - 1) / 2) * 3;
      spawn('cube', `Enemy_${i}`, (id) => {
        ctx.store.updateTransform(id, 'position', [offset, 1, 8]);
        ctx.store.updateMaterial(id, buildMaterialFromPartial({ baseColor: [1, 0.2, 0.2, 1] }));
        const behavior =
          plan.enemyBehavior === 'follower' && playerId
            ? buildStoreComponent('follower', { targetEntityId: playerId })
            : buildStoreComponent('moving_platform', {
                waypoints: [
                  [offset, 1, 8],
                  [offset, 1, 4],
                ],
              });
        if (behavior) ctx.store.addGameComponent(id, behavior);
      });
    }

    // (3) Coins — deterministic line layout, each a collectible trigger zone.
    for (let i = 0; i < plan.coinCount; i++) {
      const offset = (i - (plan.coinCount - 1) / 2) * 2;
      spawn('sphere', `Coin_${i}`, (id) => {
        ctx.store.updateTransform(id, 'position', [offset, 1, 4]);
        ctx.store.updateTransform(id, 'scale', [0.4, 0.4, 0.4]);
        ctx.store.updateMaterial(id, buildMaterialFromPartial({ baseColor: [1, 0.9, 0, 1], unlit: true }));
        // Physics is REQUIRED for the collectible/trigger paths to fire. The
        // engine attaches a Rapier collider + ActiveEvents (and so populates
        // runtime.active_collisions from CollisionEvents) ONLY to entities with
        // PhysicsEnabled (engine/src/core/physics.rs). A collider-less coin emits
        // zero collision events → system_collectible/system_trigger_zone never
        // run → coins never collect. A static SENSOR body lets the dynamic Player
        // pass through it while still generating the collision pair. (#8541/#8764)
        ctx.store.togglePhysics(id, true);
        ctx.store.updatePhysics(
          id,
          buildPhysicsFromPartial({ bodyType: 'fixed', isSensor: true }),
        );
        const collectible = buildStoreComponent('collectible', { value: 1 });
        if (collectible) ctx.store.addGameComponent(id, collectible);
        const trigger = buildStoreComponent('trigger_zone', { eventName: 'coin_collected' });
        if (trigger) ctx.store.addGameComponent(id, trigger);
      });
    }

    // (3) Goal — the win marker. Carries the win_condition component itself so
    // the engine-side once-guard (runtime.game_won) owns win firing. We attach
    // exactly ONE win_condition and emit NO script-side forge.game.win() — that
    // would double-fire the win event (see win-event gotcha).
    const goalId = spawn('sphere', 'Goal', (id) => {
      ctx.store.updateTransform(id, 'position', [0, 1, 12]);
      ctx.store.updateTransform(id, 'scale', [0.6, 0.6, 0.6]);
      ctx.store.updateMaterial(id, buildMaterialFromPartial({ baseColor: [0.2, 1, 0.4, 1], unlit: true }));
      // Physics is REQUIRED for the win path to fire. system_win_condition reads
      // runtime.active_collisions, which the engine populates ONLY from Rapier
      // CollisionEvents — and Rapier colliders + ActiveEvents are attached ONLY
      // to entities with PhysicsEnabled (engine/src/core/physics.rs). A
      // collider-less Goal produces zero collision events → reaching it never
      // wins (the exact #8764 break). A static SENSOR body lets the dynamic
      // Player overlap it while still generating the collision pair. (#8541)
      ctx.store.togglePhysics(id, true);
      ctx.store.updatePhysics(
        id,
        buildPhysicsFromPartial({ bodyType: 'fixed', isSensor: true }),
      );
      const trigger = buildStoreComponent('trigger_zone', {
        eventName: 'goal_reached',
        oneShot: true,
      });
      if (trigger) ctx.store.addGameComponent(id, trigger);
    });

    // (4) Camera-follow script targeting the player by id.
    //
    // No input preset. This used to set one chosen by regexes over the player's
    // own description — defaulting to `platformer` for anything they did not
    // recognise — which replaced the scene's action map with one genre's
    // bindings. The scene's defaults already bind every action the scaffolded
    // scripts name, so scaffolding a game no longer decides what kind of game
    // it is.
    if (playerId) {
      ctx.store.setScript(playerId, `forge.camera.setTarget("${playerId}");`, true);
      operations.push({ action: 'attach camera-follow script', success: true });
    }

    // (5) Win condition — a reachGoal win_condition attached to the goal entity,
    // pointing at the goal as its targetEntityId. Reaching the goal wins the game.
    if (goalId) {
      const winCondition = buildStoreComponent('win_condition', {
        conditionType: 'reachGoal',
        targetEntityId: goalId,
      });
      if (winCondition) {
        ctx.store.addGameComponent(goalId, winCondition);
        operations.push({ action: 'attach win condition', success: true });
      }
    }

    // (6) OPTIONAL asset generation — only when a targetTier is requested.
    // Dispatch parallel generate_* jobs targeting the scaffolded entity by the
    // key each handler actually consumes (generate_3d_model: targetEntityId;
    // generate_texture: entityId) so #8540 auto-wires the completed assets back
    // onto them. The scaffold is fully playable before any of these land
    // (deterministic + immediate).
    let generationJobs = 0;
    if (targetTier) {
      if (playerId) {
        ctx.dispatchCommand('generate_3d_model', {
          prompt: `${description} player character`,
          targetEntityId: playerId,
        });
        generationJobs++;
      }
      if (goalId) {
        // generate_texture's handler schema accepts `entityId` (NOT
        // `targetEntityId`, which other generate_* handlers take); Zod strips
        // the unknown key, so passing targetEntityId here is a silent no-op and
        // the texture never wires back onto the goal entity.
        ctx.dispatchCommand('generate_texture', {
          prompt: `${description} goal marker texture`,
          entityId: goalId,
        });
        generationJobs++;
      }
      // #9117: skip a capability declared unavailable rather than dispatching
      // a job the route refuses; the skip is recorded so the summary is honest.
      const musicUnavailable = getCapabilityUnavailability('music');
      if (musicUnavailable) {
        operations.push({ action: 'skip background music (not available yet)', success: true });
      } else {
        ctx.dispatchCommand('generate_music', { prompt: `${description} background music` });
        generationJobs++;
      }
      operations.push({ action: `dispatch ${generationJobs} generation job(s)`, success: true });
    }

    const successCount = operations.filter((op) => op.success).length;
    const allOk = successCount === operations.length;
    return {
      success: allOk,
      result: {
        ...buildCompoundResult(operations, nameToId),
        plan,
        generationJobs,
        playerId,
        goalId,
      },
    };
  },
};
