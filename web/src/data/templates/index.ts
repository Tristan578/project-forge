/**
 * Game Template Registry
 *
 * Provides pre-built game templates that users can instantiate as starting points.
 * Each template is a complete scene with entities, materials, physics, scripts, and input bindings.
 */

import type {
  EnvironmentData,
  AudioBusDef,
  LightData,
  AssetMetadata,
  Physics2dData,
} from '@/stores/slices/types';
import type { CompletionMode } from '@/lib/playMode/completionMode';

/**
 * One input source as the ENGINE serialises it: `InputSource` is
 * `#[serde(tag = "type", content = "value")]`, so a bare `'ArrowLeft'` is not a
 * source and serde will reject it.
 */
export type EngineInputSource =
  | { type: 'Key'; value: string }
  | { type: 'MouseButton'; value: string };

/**
 * One action as the ENGINE deserialises it — `core/input.rs`'s `ActionDef`,
 * `#[serde(rename_all = "camelCase")]`, with `ActionType` as a `tag = "type"`
 * enum.
 *
 * NOT the same thing as `InputBinding` in `stores/slices/types.ts`, which is
 * the EDITOR STORE's shape (`actionName`, `actionType: 'digital'`,
 * `sources: string[]`). `audioEvents.ts` converts engine -> store when the
 * engine reports bindings back. A template writes engine JSON, so it needs
 * this one.
 *
 * This field used to be typed `Record<string, InputBinding | unknown>`, which
 * is just `Record<string, unknown>` — the union with `unknown` swallowed the
 * constraint, so both shapes typechecked and a template written in the store's
 * spelling produced JSON `load_scene` silently dropped.
 */
export interface EngineActionDef {
  name: string;
  actionType:
    | { type: 'Digital' }
    | { type: 'Axis'; positive: EngineInputSource[]; negative: EngineInputSource[] };
  /** Sources for Digital actions (ignored for Axis). */
  sources?: EngineInputSource[];
  deadZone?: number;
}

// Game template metadata and data
export interface GameTemplate {
  id: string;
  name: string;
  description: string;
  category: 'platformer' | 'runner' | 'shooter' | 'puzzle' | 'explorer' | '2d_platformer' | '2d_topdown' | '2d_shmup' | '2d_puzzle' | '2d_fighter' | '2d_metroidvania';
  difficulty: 'beginner' | 'intermediate';
  thumbnail: TemplateThumbnail;
  tags: string[];

  // Scene data as .forge SceneFile JSON (without scripts -- those are loaded separately)
  sceneData: SceneFileData;

  // Scripts keyed by entityId
  scripts: Record<string, { source: string; enabled: boolean }>;

  /**
   * How the game ends. Left out, it is won, and Play refuses to start without a
   * `winCondition` that the player can meet (#10670).
   */
  completionMode?: CompletionMode;

  // NO INPUT PRESET. A template used to name a genre here and `loadTemplate`
  // applied it, replacing the scene's action map with that genre's handful of
  // bindings — so shipped content could only speak one of four vocabularies,
  // and a two-player game had no way to give its second player a key (#9764).
  //
  // Every scene starts with a complete set of actions, and a template that
  // wants one of its own declares it in `sceneData.inputBindings`, which is
  // carried through to the scene. See `2d-fighter` for a template that does.
}

export interface TemplateThumbnail {
  gradient: string;        // CSS gradient for card background
  icon: string;            // Lucide icon name
  accentColor: string;     // Accent border color
}

// Minimal type for scene file data (matches Rust SceneFile)
export interface SceneFileData {
  formatVersion: number;
  metadata: { name: string; createdAt: string; modifiedAt: string };
  environment: Partial<EnvironmentData>;
  ambientLight: { color: [number, number, number]; brightness: number };
  /** Keyed by action name; the value's own `name` must match the key. */
  inputBindings: Record<string, EngineActionDef>;
  assets?: Record<string, AssetMetadata>;
  /** Post-processing settings. Legacy template format uses flat keys; store format uses PostProcessingData. */
  postProcessing?: Record<string, unknown>;
  audioBuses?: Record<string, AudioBusDef>;
  entities: EntitySnapshotData[];
  gameUi?: string | null;
  /** 2D: pixels per unit when the scene opens. */
  camera2d?: { zoom: number };
}

// Matches Rust EntitySnapshot (serialized via serde)
export interface EntitySnapshotData {
  entityId: string;
  entityName: string;
  entityType: string;
  parentId: string | null;
  visible: boolean;
  transform: {
    translation: [number, number, number];
    rotation: [number, number, number, number]; // quaternion
    scale: [number, number, number];
  };
  /**
   * Material data. Typed as Record<string, unknown> because template data uses
   * number[] for color arrays while the canonical MaterialData uses tuples.
   * Consumers that read from the store should cast to MaterialData.
   */
  material?: Record<string, unknown> | null;
  light?: LightData | null;
  /**
   * Physics data. Typed loosely because template data includes extra fields
   * (e.g. mass) not yet present in PhysicsData.
   */
  physics?: { data: Record<string, unknown>; enabled: boolean } | null;
  gameComponents?: Array<{ type: string; [key: string]: unknown }> | null;
  /** 2D: what the sprite shows. Write it with `sprite()` in `sprites2d.ts`. */
  sprite?: { textureAssetId: string | null; colorTint: [number, number, number, number]; sortingOrder: number };
  /** 2D: the body in the 2D simulation. Present means switched on. */
  physics2d?: Partial<Physics2dData>;
  /** 2D: this entity is the active game camera, and the view follows `targetEntity`. */
  gameCamera?: { targetEntity: string };
  // ... other optional snapshot fields
}

// Template registry entry with lazy loading
export interface TemplateRegistryEntry {
  id: string;
  name: string;
  description: string;
  category: string;
  difficulty: string;
  thumbnail: TemplateThumbnail;
  tags: string[];
  entityCount: number;
  // Lazy loader -- actual template data loaded on demand
  load: () => Promise<GameTemplate>;
}

export const TEMPLATE_REGISTRY: TemplateRegistryEntry[] = [
  {
    id: 'platformer',
    name: '3D Platformer',
    description: 'Jump between floating platforms, collect coins, reach the goal flag.',
    category: 'platformer',
    difficulty: 'beginner',
    thumbnail: { gradient: 'linear-gradient(135deg, #22c55e, #059669)', icon: 'Gamepad2', accentColor: '#22c55e' },
    tags: ['3d', 'platformer', 'physics', 'collectibles'],
    entityCount: 32, // Will be computed at runtime from sceneData
    load: async () => (await import('./platformer')).PLATFORMER_TEMPLATE,
  },
  {
    id: 'runner',
    name: 'Endless Runner',
    description: 'Auto-run forward, dodge obstacles, chase a high score.',
    category: 'runner',
    difficulty: 'beginner',
    thumbnail: { gradient: 'linear-gradient(135deg, #f59e0b, #d97706)', icon: 'Zap', accentColor: '#f59e0b' },
    tags: ['3d', 'runner', 'procedural', 'score'],
    entityCount: 20, // Will be computed at runtime from sceneData
    load: async () => (await import('./runner')).RUNNER_TEMPLATE,
  },
  {
    id: 'shooter',
    name: 'Arena Shooter',
    description: 'First-person shooting gallery. Hit targets, rack up points.',
    category: 'shooter',
    difficulty: 'intermediate',
    thumbnail: { gradient: 'linear-gradient(135deg, #ef4444, #b91c1c)', icon: 'Crosshair', accentColor: '#ef4444' },
    tags: ['3d', 'fps', 'shooter', 'projectile'],
    entityCount: 20, // Will be computed at runtime from sceneData
    load: async () => (await import('./shooter')).SHOOTER_TEMPLATE,
  },
  {
    id: 'puzzle',
    name: 'Block Puzzle',
    description: 'Push blocks onto pressure plates to open doors and escape.',
    category: 'puzzle',
    difficulty: 'intermediate',
    thumbnail: { gradient: 'linear-gradient(135deg, #8b5cf6, #6d28d9)', icon: 'Puzzle', accentColor: '#8b5cf6' },
    tags: ['3d', 'puzzle', 'logic', 'physics'],
    entityCount: 20, // Will be computed at runtime from sceneData
    load: async () => (await import('./puzzle')).PUZZLE_TEMPLATE,
  },
  {
    id: 'explorer',
    name: 'Walking Simulator',
    description: 'Explore a serene environment. Find glowing orbs, discover story fragments.',
    category: 'explorer',
    difficulty: 'beginner',
    thumbnail: { gradient: 'linear-gradient(135deg, #06b6d4, #0891b2)', icon: 'Compass', accentColor: '#06b6d4' },
    tags: ['3d', 'exploration', 'narrative', 'ambient'],
    entityCount: 20, // Will be computed at runtime from sceneData
    load: async () => (await import('./explorer')).EXPLORER_TEMPLATE,
  },
  {
    id: '2d-platformer',
    name: '2D Platformer',
    description: 'Side-scrolling platformer with jumps, enemies, and collectibles.',
    category: '2d_platformer',
    difficulty: 'beginner',
    thumbnail: { gradient: 'linear-gradient(135deg, #3b82f6, #1d4ed8)', icon: 'Gamepad2', accentColor: '#3b82f6' },
    tags: ['2d', 'platformer', 'side-scroller', 'retro'],
    entityCount: 20,
    load: async () => (await import('./2d-platformer')).PLATFORMER_2D_TEMPLATE,
  },
  {
    id: '2d-topdown',
    name: '2D Top-Down RPG',
    description: 'Explore a walled garden, talk to people and find every gem.',
    category: '2d_topdown',
    difficulty: 'beginner',
    thumbnail: { gradient: 'linear-gradient(135deg, #10b981, #059669)', icon: 'Map', accentColor: '#10b981' },
    tags: ['2d', 'rpg', 'exploration', 'dialogue'],
    entityCount: 19,
    load: async () => (await import('./2d-topdown')).TOPDOWN_2D_TEMPLATE,
  },
  {
    id: '2d-shmup',
    name: '2D Shoot-em-up',
    description: 'Fly, dodge and shoot until the whole formation is gone.',
    category: '2d_shmup',
    difficulty: 'intermediate',
    thumbnail: { gradient: 'linear-gradient(135deg, #ef4444, #b91c1c)', icon: 'Target', accentColor: '#ef4444' },
    tags: ['2d', 'shooter', 'shmup', 'arcade'],
    entityCount: 23,
    load: async () => (await import('./2d-shmup')).SHMUP_2D_TEMPLATE,
  },
  {
    id: '2d-puzzle',
    name: '2D Puzzle Game',
    description: 'Line up three tiles of one colour by swapping neighbours. 100 points win.',
    category: '2d_puzzle',
    difficulty: 'intermediate',
    thumbnail: { gradient: 'linear-gradient(135deg, #8b5cf6, #6d28d9)', icon: 'Grid3x3', accentColor: '#8b5cf6' },
    tags: ['2d', 'puzzle', 'match-3', 'logic'],
    entityCount: 29,
    load: async () => (await import('./2d-puzzle')).PUZZLE_2D_TEMPLATE,
  },
  {
    id: '2d-fighter',
    name: '2D Fighter',
    description: 'Two players on one keyboard. Walk up, hit, and knock the other one down.',
    category: '2d_fighter',
    difficulty: 'intermediate',
    thumbnail: { gradient: 'linear-gradient(135deg, #f59e0b, #d97706)', icon: 'Swords', accentColor: '#f59e0b' },
    tags: ['2d', 'fighting', 'pvp', 'action'],
    entityCount: 7,
    load: async () => (await import('./2d-fighter')).FIGHTER_2D_TEMPLATE,
  },
  {
    id: '2d-metroidvania',
    name: '2D Metroidvania',
    description: 'Find the star that teaches a second jump, then reach the door on the cliff.',
    category: '2d_metroidvania',
    difficulty: 'intermediate',
    thumbnail: { gradient: 'linear-gradient(135deg, #06b6d4, #0891b2)', icon: 'Layers', accentColor: '#06b6d4' },
    tags: ['2d', 'metroidvania', 'exploration', 'abilities'],
    entityCount: 16,
    load: async () => (await import('./2d-metroidvania')).METROIDVANIA_2D_TEMPLATE,
  },
];

/**
 * Load a template by ID (dynamic import)
 */
export async function loadTemplate(templateId: string): Promise<GameTemplate | null> {
  const entry = TEMPLATE_REGISTRY.find(t => t.id === templateId);
  if (!entry) return null;
  return entry.load();
}

/**
 * Get template metadata without loading the full data
 */
export function getTemplateInfo(templateId: string): TemplateRegistryEntry | null {
  return TEMPLATE_REGISTRY.find(t => t.id === templateId) ?? null;
}
