import { SPRITE_TOKEN_COST } from '@/lib/config/providers';

/** Token costs for all AI operations */
export const TOKEN_COSTS = {
  // Chat
  chat_short: 5,
  chat_long: 15,

  // Chat (new granular)
  chat_standard: 1,
  chat_premium: 5,
  chat_premium_opus: 15,

  // 3D Generation
  '3d_generation_standard': 100,
  '3d_generation_high': 200,

  // Texture
  texture_generation: 30,

  // Image-to-3D
  image_to_3d: 150,

  // Voice (per 1k chars)
  voice_generation: 40,

  // Music
  music_generation: 80,

  // SFX
  sfx_generation: 20,

  // Skybox
  skybox_generation: 50,

  // Sprite generation (provider-specific) — derived from providers.ts
  sprite_generation_dalle3: SPRITE_TOKEN_COST.dalle3,
  sprite_generation_replicate: SPRITE_TOKEN_COST.sdxl,

  // Tileset generation
  tileset_generation: 50,

  // Pixel art generation (provider-specific)
  pixel_art_replicate: 10,
  pixel_art_openai: 20,

  // Sprite sheet generation (cost per frame — multiply by frameCount at call site)
  sprite_sheet_cost_per_frame: 15,

  // Voice batch generation (cost per item — multiply by items.length at call site)
  voice_batch_cost_per_item: 5,

  // Localization (cost per chunk per target locale)
  localize_cost_per_chunk: 5,

  // Plan builder estimates (blended averages for cost estimation UI)
  plan_asset_generate: 15,         // average across sprite providers (dalle3: 20, sdxl: 10)
  plan_script_generate: 8,         // per custom script
  plan_auto_polish: 5,             // per polish pass
  plan_entity_setup: 2,            // per entity

  // Compound (estimated averages — actual cost may vary)
  compound_scene_simple: 50,
  compound_scene_complex: 300,
} as const;

export type OperationType = keyof typeof TOKEN_COSTS;

/**
 * What designing a game from a description costs (`/api/game/decompose`). The
 * route charges it and the screens that name the price read it, so the two
 * cannot differ. It is priced like a long chat turn, because it is one large
 * model call.
 */
export const GAME_PLAN_TOKEN_COST = TOKEN_COSTS.chat_long;

/** Monthly token allocation per tier */
export const TIER_MONTHLY_TOKENS = {
  starter: 50,
  hobbyist: 300,
  creator: 1000,
  pro: 3000,
} as const;

/**
 * One-time token grant for brand-new (non-paying) accounts on signup (#7715).
 *
 * Deliberately a separate constant from `TIER_MONTHLY_TOKENS.starter`, which is
 * the PAID starter tier's monthly allocation: a future price change to that
 * tier must not silently change what a trial account receives. Granted once by
 * `grantTrialTokens` (`web/src/lib/billing/trial-grant.ts`) on `user.created`.
 */
export const TRIAL_GRANT_TOKENS = 50;

/** Add-on token packages */
export const TOKEN_PACKAGES = {
  spark: { tokens: 1000, priceCents: 1200, label: 'Spark' },
  blaze: { tokens: 5000, priceCents: 4900, label: 'Blaze' },
  inferno: { tokens: 20000, priceCents: 14900, label: 'Inferno' },
} as const;

export type TokenPackage = keyof typeof TOKEN_PACKAGES;

/** Resolve the token cost for a given operation with optional quality parameter */
export function getTokenCost(operation: string, quality?: string): number {
  // Handle quality variants
  if (operation === '3d_generation') {
    return quality === 'high'
      ? TOKEN_COSTS['3d_generation_high']
      : TOKEN_COSTS['3d_generation_standard'];
  }

  if (operation === 'chat_message') {
    return quality === 'long'
      ? TOKEN_COSTS.chat_long
      : TOKEN_COSTS.chat_short;
  }

  const cost = TOKEN_COSTS[operation as OperationType];
  return cost ?? 0; // Free operations (scene editing) cost 0 tokens
}
