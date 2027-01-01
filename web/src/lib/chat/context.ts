/**
 * Scene context builder for AI chat.
 *
 * Builds a structured summary of the current editor state (entities, materials,
 * physics, scripts, etc.) to inject into each AI request. This lets the AI make
 * informed decisions about what already exists in the scene.
 */

import type { SceneGraph, SceneNode, TransformData, MaterialData, LightData, PhysicsData, AmbientLightData, EnvironmentData, EngineMode, InputBinding, InputPreset, AssetMetadata, ScriptData, AudioData, ParticleData, PostProcessingData, AudioBusDef, AnimationPlaybackState, AnimationClipData, ShaderEffectData, JointData } from '@/stores/editorStore';
import type { GenerationJob } from '@/stores/generationStore';
import { listTrees, useDialogueStore } from '@/stores/dialogueStore';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import { loadScripts as loadLibraryScripts } from '@/stores/scriptLibraryStore';
import { buildEntityIndex } from '@/lib/engine/entityIndex';
import { DEFAULT_COMPLETION_MODE, isCompletionMode, requiresWinCondition } from '@/lib/playMode/completionMode';

/**
 * Render an entity id the scene graph has no name for.
 *
 * Engine ids are uuids, but `entityAudio` can be rebuilt from a `.forge` file,
 * which is untrusted input. This context string is concatenated into the
 * model's system prompt, so an unbounded id is a place a file can write
 * arbitrary instructions into it. Newlines are what let such a string pose as a
 * new section header, so they go first.
 */
const MAX_ENTITY_LABEL = 64;

function safeEntityLabel(entityId: string): string {
  // Keep printable ASCII only. Engine ids are uuids, so nothing legitimate is
  // lost, and a negated class drops newlines and every other control character
  // without naming one (which `no-control-regex` would flag).
  const flattened = entityId.replace(/[^\x20-\x7E]+/g, ' ').trim();
  return flattened.length > MAX_ENTITY_LABEL
    ? `${flattened.slice(0, MAX_ENTITY_LABEL)}…`
    : flattened || 'unnamed entity';
}

/**
 * Render a name an author typed. It can come from someone else's scene, so it gets the
 * same treatment as an id, but it keeps every script's letters: only control, format
 * and separator characters go, and the quote that would end the name early. The server
 * normalizes the whole text later, which would turn a full-width quote into that quote.
 */
function safeName(name: unknown): string {
  const flattened = typeof name === 'string'
    ? name.normalize('NFKC').replace(/[\p{C}\p{Z}]+/gu, ' ').replaceAll('"', "'").trim()
    : '';
  const letters = Array.from(flattened);
  return letters.length > MAX_ENTITY_LABEL ? `${letters.slice(0, MAX_ENTITY_LABEL).join('')}…` : flattened || 'unnamed';
}

/** How many dialogue trees, and how many UI screens, are listed. A scene can hold any number. */
const MAX_LISTED = 50;

/** One line for each of the first items, then a count of the rest. */
function listSome<T>(items: readonly T[], describe: (item: T) => string): string[] {
  const lines = items.slice(0, MAX_LISTED).map(describe);
  return items.length > MAX_LISTED ? [...lines, `- (${items.length - MAX_LISTED} more not listed)`] : lines;
}

interface EditorSnapshot {
  sceneGraph: SceneGraph;
  selectedIds: Set<string>;
  primaryId: string | null;
  describedId: string | null;
  primaryTransform: TransformData | null;
  primaryMaterial: MaterialData | null;
  primaryShaderEffect?: ShaderEffectData | null | undefined;
  primaryLight: LightData | null;
  primaryPhysics?: PhysicsData | null | undefined;
  physicsEnabled?: boolean | undefined;
  ambientLight: AmbientLightData;
  environment: EnvironmentData;
  engineMode?: EngineMode | undefined;
  canUndo: boolean;
  canRedo: boolean;
  undoDescription: string | null;
  redoDescription: string | null;
  inputBindings?: InputBinding[] | undefined;
  inputPreset?: InputPreset | undefined;
  sceneName?: string | undefined;
  assetRegistry?: Record<string, AssetMetadata> | undefined;
  allScripts?: Record<string, ScriptData> | undefined;
  entityAudio?: Record<string, AudioData> | undefined;
  primaryParticle?: ParticleData | null | undefined;
  particleEnabled?: boolean | undefined;
  primaryAnimation?: AnimationPlaybackState | null | undefined;
  primaryAnimationClip?: AnimationClipData | null | undefined;
  postProcessing?: PostProcessingData | undefined;
  audioBuses?: AudioBusDef[] | undefined;
  terrainData?: Record<string, import('@/stores/editorStore').TerrainDataState> | undefined;
  primaryJoint?: JointData | null | undefined;
  scenes?: Array<{ id: string; name: string; isStartScene: boolean }> | undefined;
  activeSceneId?: string | null | undefined;
  allGameComponents?: Record<string, import('@/stores/editorStore').GameComponentData[]> | undefined;
  allGameCameras?: Record<string, import('@/stores/editorStore').GameCameraData> | undefined;
  activeGameCameraId?: string | null | undefined;
  activeGenerations?: GenerationJob[] | undefined;
}

function formatVec3(v: [number, number, number]): string {
  return `[${v.map((n) => Math.round(n * 100) / 100).join(', ')}]`;
}

function formatColor(c: [number, number, number] | [number, number, number, number]): string {
  return `[${c.slice(0, 3).map((n) => Math.round(n * 100) / 100).join(', ')}]`;
}

function describeEntity(node: SceneNode, graph: SceneGraph, indent: string = ''): string {
  const entityType = node.components.includes('TerrainEnabled')
    ? 'terrain'
    : node.components.includes('Mesh3d')
      ? 'mesh'
      : node.components.includes('PointLight')
        ? 'point_light'
        : node.components.includes('DirectionalLight')
          ? 'directional_light'
          : node.components.includes('SpotLight')
            ? 'spot_light'
            : 'entity';

  let line = `${indent}- "${node.name}" (${entityType}, id: ${node.entityId})`;
  if (!node.visible) line += ' [hidden]';
  return line;
}

function describeEntityDetailed(
  node: SceneNode,
  graph: SceneGraph,
  transform: TransformData | null,
  material: MaterialData | null,
  shader: ShaderEffectData | null | undefined,
  light: LightData | null,
  physics?: PhysicsData | null,
  physicsEnabled?: boolean,
  terrain?: import('@/stores/editorStore').TerrainDataState | null,
  gameComponents?: import('@/stores/editorStore').GameComponentData[],
  gameCamera?: import('@/stores/editorStore').GameCameraData | null,
  isActiveGameCamera?: boolean,
  sprite?: import('@/stores/editorStore').SpriteData | null,
): string {
  const lines: string[] = [];
  lines.push(`  Entity: "${node.name}" (id: ${node.entityId})`);
  lines.push(`  Components: ${node.components.join(', ')}`);
  if (!node.visible) lines.push(`  Visibility: hidden`);

  if (transform) {
    lines.push(`  Position: ${formatVec3(transform.position)}`);
    const rotDeg = transform.rotation.map((r) => Math.round((r * 180) / Math.PI)) as [number, number, number];
    lines.push(`  Rotation: ${formatVec3(rotDeg)}deg`);
    lines.push(`  Scale: ${formatVec3(transform.scale)}`);
  }

  if (material) {
    lines.push(`  Material: color=${formatColor(material.baseColor)}, metallic=${material.metallic}, roughness=${material.perceptualRoughness}`);
    if (material.unlit) lines.push(`  Material mode: unlit`);
    if (material.clearcoat && material.clearcoat > 0) lines.push(`  Clearcoat: ${material.clearcoat}`);
    if (material.specularTransmission && material.specularTransmission > 0) lines.push(`  Transmission: specular=${material.specularTransmission}, ior=${material.ior ?? 1.5}`);
    if (material.diffuseTransmission && material.diffuseTransmission > 0) lines.push(`  Diffuse transmission: ${material.diffuseTransmission}`);
  }

  if (shader && shader.shaderType !== 'none') {
    lines.push(`  Custom shader: ${shader.shaderType}, emission=${shader.emissionStrength.toFixed(1)}`);
  }

  if (light) {
    lines.push(`  Light: ${light.lightType}, color=${formatColor(light.color)}, intensity=${light.intensity}`);
    if (light.shadowsEnabled) lines.push(`  Shadows: enabled`);
  }

  if (physicsEnabled && physics) {
    lines.push(`  Physics: ${physics.bodyType}, collider=${physics.colliderShape}, restitution=${physics.restitution}, friction=${physics.friction}, density=${physics.density}`);
    if (physics.gravityScale !== 1.0) lines.push(`  Gravity scale: ${physics.gravityScale}`);
    if (physics.isSensor) lines.push(`  Sensor: true`);
  } else if (physicsEnabled) {
    lines.push(`  Physics: enabled (default settings)`);
  }

  if (terrain) {
    lines.push(`  Terrain: ${terrain.noiseType} noise, resolution=${terrain.resolution}x${terrain.resolution}, size=${terrain.size}`);
    lines.push(`  Noise params: octaves=${terrain.octaves}, frequency=${terrain.frequency}, amplitude=${terrain.amplitude}, height=${terrain.heightScale}, seed=${terrain.seed}`);
  }

  if (gameComponents && gameComponents.length > 0) {
    const componentNames = gameComponents.map((c: import('@/stores/editorStore').GameComponentData) => {
      if (c.type === 'characterController') return 'character_controller';
      if (c.type === 'health') return 'health';
      if (c.type === 'collectible') return 'collectible';
      if (c.type === 'damageZone') return 'damage_zone';
      if (c.type === 'checkpoint') return 'checkpoint';
      if (c.type === 'teleporter') return 'teleporter';
      if (c.type === 'movingPlatform') return 'moving_platform';
      if (c.type === 'triggerZone') return 'trigger_zone';
      if (c.type === 'spawner') return 'spawner';
      if (c.type === 'follower') return 'follower';
      if (c.type === 'projectile') return 'projectile';
      if (c.type === 'winCondition') return 'win_condition';
      return 'unknown';
    });
    lines.push(`  Game components: ${componentNames.join(', ')}`);
  }

  if (gameCamera) {
    let cameraLine = `  Game camera: ${gameCamera.mode}`;
    if (gameCamera.targetEntity) cameraLine += ` (target: ${gameCamera.targetEntity})`;
    if (isActiveGameCamera) cameraLine += ' [ACTIVE]';
    lines.push(cameraLine);
  }

  if (sprite) {
    const spriteParts: string[] = [];
    if (sprite.textureAssetId) spriteParts.push(`texture=${sprite.textureAssetId}`);
    if (sprite.colorTint) spriteParts.push(`tint=[${sprite.colorTint.map((n: number) => n.toFixed(2)).join(',')}]`);
    if (sprite.flipX || sprite.flipY) spriteParts.push(`flip(x=${sprite.flipX}, y=${sprite.flipY})`);
    spriteParts.push(`layer=${sprite.sortingLayer}, order=${sprite.sortingOrder}`);
    if (sprite.anchor !== 'center') spriteParts.push(`anchor=${sprite.anchor}`);
    lines.push(`  Sprite: ${spriteParts.join(', ')}`);
  }

  if (node.children.length > 0) {
    const childNames = node.children
      .map((cid) => graph.nodes[cid]?.name)
      .filter(Boolean);
    lines.push(`  Children: ${childNames.join(', ')}`);
  }

  return lines.join('\n');
}

export function buildSceneContext(state: EditorSnapshot): string {
  const { sceneGraph, selectedIds, primaryId, primaryTransform, primaryMaterial, primaryLight, ambientLight, environment } = state;
  const ownsDescription = primaryId !== null && primaryId === state.describedId;
  const nodeCount = Object.keys(sceneGraph.nodes).length;
  const sections: string[] = [];

  // Project type
  const projectType = (state as { projectType?: '2d' | '3d' }).projectType ?? '3d';
  sections.push(`## Project Type: ${projectType.toUpperCase()}`);

  // Engine mode
  if (state.engineMode && state.engineMode !== 'edit') {
    sections.push(`## Engine Mode: ${state.engineMode.toUpperCase()}\n(Scene editing commands are disabled during play mode)`);
  }

  // Scene overview
  const sceneLabel = state.sceneName && state.sceneName !== 'Untitled' ? ` "${state.sceneName}"` : '';
  // The completion mode (#9998) is stated so the AI can tell a sandbox the
  // creator chose from a win game missing its goal — and so it reads the mode
  // before `set_completion_mode` changes it, rather than overriding a manual
  // choice it never saw. Absent is the legacy `win`, said as such. Narrowed
  // before interpolation: this string is part of the system prompt, so only
  // one of the four known words may ever reach it.
  const mode = isCompletionMode(sceneGraph.completionMode) ? sceneGraph.completionMode : undefined;
  const modeLabel = mode ?? `${DEFAULT_COMPLETION_MODE} (default, not set)`;
  const modeRule = requiresWinCondition(mode)
    ? 'Play requires a win condition the player can complete'
    : 'Play does not require a win condition';
  sections.push(`## Current Scene State${sceneLabel}\nEntities: ${nodeCount}\nCompletion mode: ${modeLabel} — ${modeRule}`);

  if (nodeCount === 0) {
    sections.push('(Empty scene — no entities yet)');
  } else if (nodeCount <= 20) {
    // Full detail for small scenes
    const lines: string[] = [];
    function walk(ids: string[], indent: string) {
      for (const id of ids) {
        const node = sceneGraph.nodes[id];
        if (!node) continue;
        lines.push(describeEntity(node, sceneGraph, indent));
        if (node.children.length > 0) walk(node.children, indent + '  ');
      }
    }
    walk(sceneGraph.rootIds, '');
    sections.push(lines.join('\n'));
  } else if (nodeCount <= 100) {
    // Names for all, detail for selected
    const lines: string[] = [];
    for (const id of sceneGraph.rootIds) {
      const node = sceneGraph.nodes[id];
      if (!node) continue;
      lines.push(describeEntity(node, sceneGraph));
      // Show only direct children count
      if (node.children.length > 0) lines.push(`    (${node.children.length} children)`);
    }
    sections.push(lines.join('\n'));
  } else {
    // Large scene — use indexed counts by entity type (each entity counted once)
    const largeSceneIndex = buildEntityIndex(sceneGraph);
    const meshCount = largeSceneIndex.byType.get('mesh')?.size ?? 0;
    const lightCount = (largeSceneIndex.byType.get('point_light')?.size ?? 0)
      + (largeSceneIndex.byType.get('directional_light')?.size ?? 0)
      + (largeSceneIndex.byType.get('spot_light')?.size ?? 0);
    const otherCount = nodeCount - meshCount - lightCount;
    sections.push(`Scene summary: ${meshCount} meshes, ${lightCount} lights, ${otherCount} other`);
  }

  // Selected entity detail
  if (primaryId && sceneGraph.nodes[primaryId]) {
    const terrainData = state.terrainData && primaryId ? state.terrainData[primaryId] : null;
    const gameComponents = state.allGameComponents?.[primaryId];
    const gameCamera = state.allGameCameras?.[primaryId] ?? null;
    const isActiveGameCamera = state.activeGameCameraId === primaryId;
    const spriteData = (state as { sprites?: Record<string, import('@/stores/editorStore').SpriteData> }).sprites?.[primaryId] ?? null;
    sections.push('\n## Selected Entity');
    sections.push(describeEntityDetailed(sceneGraph.nodes[primaryId], sceneGraph,
      ownsDescription ? primaryTransform : null, ownsDescription ? primaryMaterial : null,
      ownsDescription ? state.primaryShaderEffect : null, ownsDescription ? primaryLight : null,
      ownsDescription ? state.primaryPhysics : undefined, ownsDescription ? state.physicsEnabled : undefined,
      terrainData, gameComponents, gameCamera, isActiveGameCamera, spriteData));
    if (!ownsDescription || !primaryTransform) {
      sections.push('  Selected-object engine details are pending; do not assume missing components or reuse the previous selection’s values.');
    }
    if (ownsDescription && state.primaryJoint) {
      const j = state.primaryJoint;
      const connectedName = sceneGraph.nodes[j.connectedEntityId]?.name ?? j.connectedEntityId;
      sections.push(`  Joint: ${j.jointType} → "${connectedName}", anchors=self${formatVec3(j.anchorSelf)} other${formatVec3(j.anchorOther)}${j.limits ? `, limits=[${j.limits.min}, ${j.limits.max}]` : ''}${j.motor ? `, motor(vel=${j.motor.targetVelocity}, force=${j.motor.maxForce})` : ''}`);
    }
  } else if (selectedIds.size > 0) {
    const names = [...selectedIds]
      .map((id) => sceneGraph.nodes[id]?.name)
      .filter(Boolean);
    sections.push(`\n## Selection\n${selectedIds.size} entities selected: ${names.join(', ')}`);
  } else {
    sections.push('\nNo entity selected.');
  }

  // Environment
  sections.push(`\n## Environment\nAmbient light: color=${formatColor(ambientLight.color)}, brightness=${ambientLight.brightness}`);
  if (environment.skyboxPreset) {
    sections.push(`Skybox: preset=${environment.skyboxPreset}, brightness=${environment.skyboxBrightness}, IBL intensity=${environment.iblIntensity}, rotation=${environment.iblRotationDegrees}°`);
  }
  if (environment.fogEnabled) {
    sections.push(`Fog: enabled, color=${formatColor(environment.fogColor)}, range=${environment.fogStart}-${environment.fogEnd}`);
  }

  // Post-processing
  if (state.postProcessing) {
    const pp = state.postProcessing;
    const enabledEffects: string[] = [];
    if (pp.bloom.enabled) enabledEffects.push(`bloom (intensity=${pp.bloom.intensity.toFixed(2)})`);
    if (pp.chromaticAberration.enabled) enabledEffects.push(`chromatic aberration (intensity=${pp.chromaticAberration.intensity.toFixed(3)})`);
    if (pp.colorGrading.enabled) enabledEffects.push(`color grading (exposure=${pp.colorGrading.global.exposure.toFixed(2)})`);
    if (pp.sharpening.enabled) enabledEffects.push(`sharpening (strength=${pp.sharpening.sharpeningStrength.toFixed(2)})`);
    if (enabledEffects.length > 0) {
      sections.push(`\n## Post-Processing\n${enabledEffects.join(', ')}`);
    }
  }

  // 2D Physics
  if (projectType === '2d') {
    const physics2dState = (state as { physics2d?: Record<string, import('@/stores/editorStore').Physics2dData>; physics2dEnabled?: Record<string, boolean> });
    const physics2dEntries = Object.entries(physics2dState.physics2d ?? {});
    if (physics2dEntries.length > 0) {
      const lines: string[] = [];
      for (const [id, data] of physics2dEntries) {
        const node = sceneGraph.nodes[id];
        const name = node?.name ?? id;
        const enabled = physics2dState.physics2dEnabled?.[id] ?? false;
        const enabledStr = enabled ? '' : ' [disabled]';
        lines.push(`- "${name}" (${id}): ${data.bodyType} ${data.colliderShape}, mass=${data.mass}${enabledStr}`);
      }
      sections.push(`\n## 2D Physics Entities\n${lines.join('\n')}`);
    }
  }

  // Tilemaps
  if (projectType === '2d') {
    const tilemapState = (state as { tilemaps?: Record<string, import('@/stores/editorStore').TilemapData> });
    const tilemapEntries = Object.entries(tilemapState.tilemaps ?? {});
    if (tilemapEntries.length > 0) {
      const lines: string[] = [];
      for (const [id, data] of tilemapEntries) {
        const node = sceneGraph.nodes[id];
        const name = node?.name ?? id;
        lines.push(`- "${name}" (${id}): ${data.mapSize[0]}x${data.mapSize[1]} tiles, ${data.layers.length} layer${data.layers.length === 1 ? '' : 's'}`);
      }
      sections.push(`\n## Tilemaps\n${lines.join('\n')}`);
    }
  }

  // Sprite Entities
  if (projectType === '2d') {
    const spriteState = (state as { sprites?: Record<string, import('@/stores/editorStore').SpriteData> });
    const spriteEntries = Object.entries(spriteState.sprites ?? {});
    if (spriteEntries.length > 0) {
      sections.push('## Sprite Entities');
      for (const [entityId, sprite] of spriteEntries) {
        const name = sceneGraph.nodes[entityId]?.name || 'Unknown';
        const texInfo = sprite.textureAssetId ? ` texture=${sprite.textureAssetId}` : '';
        sections.push(`- "${name}" (${entityId}):${texInfo}`);
      }
    }
  }

  // Skeleton 2D Entities
  if (projectType === '2d') {
    const skeletons2d = (state as { skeletons2d?: Record<string, import('@/stores/editorStore').SkeletonData2d> }).skeletons2d ?? {};
    const skeletonEntries = Object.entries(skeletons2d);
    if (skeletonEntries.length > 0) {
      sections.push('## Skeleton 2D Entities');
      for (const [entityId, skeleton] of skeletonEntries) {
        const name = sceneGraph.nodes[entityId]?.name || 'Unknown';
        const boneCount = skeleton.bones?.length || 0;
        const skinCount = Object.keys(skeleton.skins || {}).length;
        sections.push(`- "${name}" (${entityId}): ${boneCount} bones, ${skinCount} skins`);
      }
    }
  }

  // Skeletal 2D Animations
  if (projectType === '2d') {
    const skeletonState = (state as { skeletons2d?: Record<string, import('@/stores/editorStore').SkeletonData2d>; skeletalAnimations2d?: Record<string, import('@/stores/editorStore').SkeletalAnimation2d[]> });
    const skeletonEntries = Object.entries(skeletonState.skeletons2d ?? {});
    if (skeletonEntries.length > 0) {
      const lines: string[] = [];
      for (const [id, data] of skeletonEntries) {
        const node = sceneGraph.nodes[id];
        const name = node?.name ?? id;
        const animations = skeletonState.skeletalAnimations2d?.[id] ?? [];
        const skinCount = Object.keys(data.skins).length;
        lines.push(`- "${name}" (${id}): ${data.bones.length} bone${data.bones.length === 1 ? '' : 's'}, ${skinCount} skin${skinCount === 1 ? '' : 's'}, ${animations.length} animation${animations.length === 1 ? '' : 's'}`);
      }
      sections.push(`\n## Skeletal Animations\n${lines.join('\n')}`);
    }
  }

  // Assets
  if (state.assetRegistry) {
    const assets = Object.values(state.assetRegistry);
    if (assets.length > 0) {
      const models = assets.filter((a) => a.kind === 'gltf_model').length;
      const textures = assets.filter((a) => a.kind === 'texture').length;
      const parts: string[] = [];
      if (models > 0) parts.push(`${models} model${models > 1 ? 's' : ''}`);
      if (textures > 0) parts.push(`${textures} texture${textures > 1 ? 's' : ''}`);
      sections.push(`\n## Assets\n${assets.length} assets: ${parts.join(', ')}`);
    }
  }

  // Scripts
  if (state.allScripts) {
    const scripts = Object.entries(state.allScripts);
    if (scripts.length > 0) {
      const enabled = scripts.filter(([, s]) => s.enabled).length;
      const withTemplates = scripts.filter(([, s]) => s.template).length;
      const parts: string[] = [`${scripts.length} scripted entit${scripts.length === 1 ? 'y' : 'ies'}`];
      if (enabled < scripts.length) parts.push(`${enabled} enabled`);
      if (withTemplates > 0) parts.push(`${withTemplates} from templates`);
      sections.push(`\n## Scripts\n${parts.join(', ')}`);
    }
  }

  // Script Library
  try {
    const libraryScripts = loadLibraryScripts();
    if (libraryScripts.length > 0) {
      const names = libraryScripts.map((s) => s.name).join(', ');
      sections.push(`\n## Script Library\n${libraryScripts.length} standalone script${libraryScripts.length === 1 ? '' : 's'}: ${names}`);
    }
  } catch {
    // Script library not available (SSR or test)
  }

  // Audio
  if (state.assetRegistry) {
    const audioAssets = Object.values(state.assetRegistry).filter((a) => a.kind === 'audio');
    if (audioAssets.length > 0) {
      const assetNames = audioAssets.map((a) => a.name).join(', ');
      sections.push(`\n## Audio Assets\n${audioAssets.length} audio file${audioAssets.length === 1 ? '' : 's'}: ${assetNames}`);
    }
  }

  // Sound sources. Distinct from the asset list above: an imported file the
  // model can reference is not the same as an entity already wired to play it,
  // and without this the model re-attaches audio to entities that already have
  // it. Names come from the scene graph so the model can address them the same
  // way the user does.
  if (state.entityAudio) {
    const sources = Object.entries(state.entityAudio);
    if (sources.length > 0) {
      const described = sources.map(([entityId, audio]) => {
        // `Object.hasOwn` before the lookup: `entityId` can come from a `.forge`
        // file, and a bare index walks the prototype chain, so an id of
        // `toString` would read a function off `Object.prototype` rather than a
        // node. Falling back to a BOUNDED id keeps a file-supplied string from
        // landing verbatim in the model's system prompt.
        const node = Object.hasOwn(state.sceneGraph.nodes, entityId)
          ? state.sceneGraph.nodes[entityId]
          : undefined;
        const name = typeof node?.name === 'string' ? node.name : safeEntityLabel(entityId);
        const traits = [audio.bus];
        if (audio.loopAudio) traits.push('looping');
        if (audio.spatial) traits.push('spatial');
        if (audio.autoplay) traits.push('autoplay');
        return `${name} (${traits.join(', ')})`;
      }).join(', ');
      sections.push(`\n## Sound Sources\n${sources.length} entit${sources.length === 1 ? 'y' : 'ies'} with audio: ${described}`);
    }
  }

  // Audio Buses
  if (state.audioBuses && state.audioBuses.length > 0) {
    const busesInfo = state.audioBuses.map((bus) => {
      const status = [];
      if (bus.muted) status.push('muted');
      if (bus.soloed) status.push('solo');
      if (bus.effects.length > 0) status.push(`${bus.effects.length} FX`);
      const statusStr = status.length > 0 ? ` (${status.join(', ')})` : '';
      return `${bus.name}: vol=${(bus.volume * 100).toFixed(0)}%${statusStr}`;
    }).join(', ');
    sections.push(`\n## Audio Buses\n${busesInfo}`);
  }

  // Animation (selected entity)
  if (ownsDescription && state.primaryAnimation && state.primaryAnimation.availableClips.length > 0) {
    const anim = state.primaryAnimation;
    const clipNames = anim.availableClips.map((c) => `${c.name} (${c.durationSecs.toFixed(1)}s)`).join(', ');
    const statusParts: string[] = [`${anim.availableClips.length} clips: ${clipNames}`];
    if (anim.activeClipName) {
      statusParts.push(`active: "${anim.activeClipName}", ${anim.isPlaying ? (anim.isPaused ? 'paused' : 'playing') : 'stopped'}, speed=${anim.speed}x, loop=${anim.isLooping}`);
    }
    sections.push(`\n## Animation\n${statusParts.join('\n')}`);
  }

  // Keyframe animation clip (D-2)
  if (ownsDescription && state.primaryAnimationClip) {
    const clip = state.primaryAnimationClip;
    sections.push(`\n## Keyframe Animation Clip\n${clip.tracks.length} tracks, duration=${clip.duration}s, mode=${clip.playMode}, speed=${clip.speed}x, autoplay=${clip.autoplay}`);
  }

  // Input bindings
  if (state.inputBindings && state.inputBindings.length > 0) {
    // THE ACTION LIST IS THE FACT; the preset is only where some of it came
    // from. This read `(preset: fps)`, which presents the label as a
    // description of the whole map — and since presets merge rather than
    // replace, the map also holds the defaults and anything the creator
    // authored. "includes" keeps it true. The `(custom)` alternative is gone
    // too: it implied that a map with no preset is a deviation, when it is the
    // ordinary case.
    const presetLabel = state.inputPreset ? ` (includes the ${state.inputPreset} starting set)` : '';
    const actionNames = state.inputBindings.map((b) => b.actionName).join(', ');
    sections.push(`\n## Input Bindings${presetLabel}\n${state.inputBindings.length} actions: ${actionNames}`);
  }

  // History
  if (state.canUndo || state.canRedo) {
    const historyParts: string[] = [];
    if (state.canUndo) historyParts.push(`can undo: "${state.undoDescription}"`);
    if (state.canRedo) historyParts.push(`can redo: "${state.redoDescription}"`);
    sections.push(`\n## History\n${historyParts.join(', ')}`);
  }

  // Prefabs
  sections.push('\nPrefabs: Use list_prefabs to see available reusable templates.');

  // Scenes
  if (state.scenes && state.scenes.length > 1) {
    const sceneList = state.scenes.map(s => {
      let label = s.name;
      if (s.isStartScene) label += ' (start)';
      if (s.id === state.activeSceneId) label += ' (active)';
      return label;
    }).join(', ');
    sections.push(`\nScenes: ${sceneList}`);
  }

  // Active AI Generations
  if (state.activeGenerations && state.activeGenerations.length > 0) {
    const genLines = state.activeGenerations.map(job => {
      const typeLabel = job.type === 'model' ? '3D Model' : job.type === 'texture' ? 'Texture' : job.type === 'sfx' ? 'Sound Effect' : job.type === 'voice' ? 'Voice' : job.type === 'skybox' ? 'Skybox' : 'Music';
      return `- ${typeLabel}: "${job.prompt.slice(0, 40)}..." (${job.status}, ${job.progress}%)`;
    });
    sections.push(`\n## Active AI Generations\n${genLines.join('\n')}`);
  }

  // Dialogue Trees
  try {
    const dialogueStore = useDialogueStore.getState();
    // `listTrees`, not `Object.values`: `tree.nodes.length` on an unwalkable entry
    // throws, and the throw lands in the `catch` below — which would silently
    // delete the entire Dialogue Trees section from what the model gets to see.
    // One corrupt tree would make the model believe the game has no dialogue at all.
    const trees = listTrees(dialogueStore.dialogueTrees);
    if (trees.length > 0) {
      sections.push('');
      sections.push(`## Dialogue Trees (${trees.length}, shared by every scene of the project)`);
      sections.push(...listSome(trees, (tree) =>
        `- "${safeName(tree.name)}" (id: ${safeEntityLabel(tree.id)}, ${tree.nodes.length} nodes)`));
    }
  } catch {
    // A summary the AI can do without.
  }

  // UI Screens
  try {
    const uiStore = useUIBuilderStore.getState();
    if (uiStore.screens && uiStore.screens.length > 0) {
      sections.push('');
      sections.push(`## Game UI (${uiStore.screens.length} screens, shared by every scene of the project)`);
      sections.push(...listSome(uiStore.screens, (screen) =>
        `- "${safeName(screen.name)}" (${screen.widgets.length} widgets${screen.showOnStart ? ', auto-show' : ''}${screen.showOnKey ? `, key: ${safeName(screen.showOnKey)}` : ''}${screen.sceneIds ? `, only in: ${(state.scenes ?? []).filter(({ id }) => screen.sceneIds?.includes(id)).slice(0, 10).map(({ name }) => safeName(name)).join(', ') || 'no scene'}` : ''})`));
    }
  } catch {
    // A summary the AI can do without.
  }

  // AI Memory (project preferences)
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { buildMemoryContext } = require('./aiMemory');
    const projectId = (state as { projectId?: string }).projectId ?? 'default';
    const memoryContext = buildMemoryContext(projectId);
    if (memoryContext) {
      sections.push('\n' + memoryContext);
    }
  } catch {
    // aiMemory not available
  }

  // Entity reference hint
  sections.push('\n## Entity References\nUsers may reference entities with @EntityName format. When mentioned, entity IDs are provided in brackets at the end of the message. Use the provided entity IDs for commands.');

  return sections.join('\n');
}
