/**
 * What each step of a plan is priced at, and what that price assumes (idea.FR-1.OP-03, #10184).
 * An estimate: which provider would do the work, how far the cost may be off, and what cannot
 * be made yet. Never how long it takes.
 */
import { DIRECT_CAPABILITY_PROVIDER, type ProviderCapability, type ProviderName } from '@/lib/config/providers';
import { TOKEN_COSTS as PRICING } from '@/lib/tokens/pricing';
import { AVAILABLE_ASSET_TYPES } from './executors/assetGenerateExecutor';
import type { AssetNeed, EstimateLine, PlanStep } from './types';

// --- Token cost estimates per operation (for U5) ---
// Base costs are derived from pricing.ts TOKEN_COSTS where applicable.
// Variance is the proportional uncertainty for cost estimation UI.
export const PLAN_COST_ESTIMATES: Record<string, { base: number; variance: number }> = {
  scene_create: { base: 0, variance: 0 },
  // Two engine commands per entity and no model call.
  physics_enable: { base: 0, variance: 0 },
  physics_profile: { base: 0, variance: 0 },
  // Pure engine dispatch, no model call — same as the two above.
  camera_setup: { base: 0, variance: 0 },
  character_setup: { base: 0, variance: 0 },
  game_component: { base: 0, variance: 0 },
  // ZERO, and deliberately unlike `custom_script_generate` below. A behaviour
  // step attaches a template that ships in the repo: no model call, no network,
  // no tokens. Pricing it like a generated script would put a cost on the
  // approval gate that the run never incurs, and would make the engine-native
  // path look like the expensive one.
  behavior_script: { base: 0, variance: 0 },
  entity_setup: { base: PRICING.plan_entity_setup, variance: 0.1 },
  // Spawns the ground/platforms/walls the world system planned. Pure engine
  // dispatch — the geometry was decided at plan time, so no model is called.
  world_build: { base: 0, variance: 0 },
  asset_generate: { base: PRICING.plan_asset_generate, variance: 0.4 },
  custom_script_generate: { base: PRICING.plan_script_generate, variance: 0.3 },
  verify_all_scenes: { base: 0, variance: 0 },
  auto_polish: { base: PRICING.plan_auto_polish, variance: 0.2 },
};

const ASSETS: Record<AssetNeed['type'], { what: string; capability: ProviderCapability }> = {
  '3d-model': { what: '3D models', capability: 'model3d' },
  texture: { what: 'Textures', capability: 'texture' },
  sound: { what: 'Sound effects', capability: 'sfx' },
  music: { what: 'Music', capability: 'music' },
  voice: { what: 'Voices', capability: 'voice' },
  sprite: { what: 'Sprites', capability: 'sprite' },
};

const NAMES: Partial<Record<ProviderName, string>> = {
  anthropic: 'Anthropic', meshy: 'Meshy', elevenlabs: 'ElevenLabs', replicate: 'Replicate',
};
const providerOf = (capability: ProviderCapability) => NAMES[DIRECT_CAPABILITY_PROVIDER[capability]] ?? DIRECT_CAPABILITY_PROVIDER[capability];

/** What designing a game with the AI costs. It is paid by then, so it is in no total. */
export const DECOMPOSITION_LINE: EstimateLine = {
  what: 'Writing the brief with AI', count: 1, tokens: PRICING.chat_long, variance: 0, provider: providerOf('chat'),
  basis: 'A fixed price, already paid. Not in the total.', available: true,
};

function lineOf({ executor, input }: PlanStep): Pick<EstimateLine, 'what' | 'provider' | 'basis' | 'available'> {
  if (executor === 'asset_generate') {
    const type = input.type as AssetNeed['type'];
    return {
      what: ASSETS[type].what, provider: providerOf(ASSETS[type].capability), available: AVAILABLE_ASSET_TYPES.has(type),
      basis: 'One average price for every kind of asset, taken from sprites. The real price can be much higher.',
    };
  }
  if (executor === 'custom_script_generate') {
    return { what: 'Scripts', provider: providerOf('chat'), basis: 'An average price for each script.', available: true };
  }
  return { what: 'Setting up the game', provider: null, basis: 'A fixed price for each step. No AI is used.', available: true };
}

/** One line for each kind of priced step. Together they are the total of the plan. */
export function estimateLines(steps: readonly PlanStep[]): EstimateLine[] {
  const lines = new Map<string, EstimateLine & { squares: number }>();
  for (const step of steps) {
    const { base, variance } = PLAN_COST_ESTIMATES[step.executor] ?? { base: 0, variance: 0 };
    if (base === 0) continue;
    const kind = lineOf(step);
    const line = lines.get(kind.what) ?? { ...kind, count: 0, tokens: 0, variance: 0, squares: 0 };
    lines.set(kind.what, { ...line, count: line.count + 1, tokens: line.tokens + base, squares: line.squares + (base * variance) ** 2 });
  }
  // The variances add up as in the total: as if each step were off on its own.
  return [...lines.values()].map(({ squares, ...line }) => ({ ...line, variance: Math.sqrt(squares) / line.tokens }));
}
