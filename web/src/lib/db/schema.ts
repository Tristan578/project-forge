/**
 * Drizzle ORM schema — single source of truth for all database tables.
 *
 * Any change here requires a migration: `npm run db:generate` (production) or
 * `npm run db:push` (dev only). See CLAUDE.md gotcha: "Schema changes need migrations".
 */

import {
  boolean,
  pgTable,
  uuid,
  text,
  integer,
  bigint,
  timestamp,
  jsonb,
  primaryKey,
  uniqueIndex,
  index,
  pgEnum,
  vector,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { DEFAULT_API_KEY_SCOPES } from '@/lib/config/scopes';

// --- Enums ---

export const tierEnum = pgEnum('tier', ['starter', 'hobbyist', 'creator', 'pro']);

export const providerEnum = pgEnum('provider', [
  'anthropic',
  'meshy',
  'hyper3d',
  'elevenlabs',
  'suno',
  'openai',
  'replicate',
  'removebg',
]);

export const tokenSourceEnum = pgEnum('token_source', ['monthly', 'addon', 'mixed']);

export const tokenPackageEnum = pgEnum('token_package', ['spark', 'blaze', 'inferno']);

export const feedbackTypeEnum = pgEnum('feedback_type', ['bug', 'feature', 'general']);

export const transactionTypeEnum = pgEnum('transaction_type', [
  'monthly_grant', 'purchase', 'deduction', 'refund', 'rollover', 'earned', 'adjustment',
]);

// --- Tables ---

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  clerkId: text('clerk_id').notNull().unique(),
  email: text('email').notNull().unique(),
  displayName: text('display_name'),
  tier: tierEnum('tier').notNull().default('starter'),

  // Token balance
  monthlyTokens: integer('monthly_tokens').notNull().default(0),
  monthlyTokensUsed: integer('monthly_tokens_used').notNull().default(0),
  addonTokens: integer('addon_tokens').notNull().default(0),
  earnedCredits: integer('earned_credits').notNull().default(0),

  // Billing
  stripeCustomerId: text('stripe_customer_id'),
  stripeSubscriptionId: text('stripe_subscription_id'),
  billingCycleStart: timestamp('billing_cycle_start', { withTimezone: true }),

  // Stripe Entitlements (PF-911 / #8821). The active feature lookup_keys synced
  // from the Stripe Entitlements API via the
  // entitlements.active_entitlement_summary.updated webhook. NULL means "no
  // entitlement summary has been received yet" — capability gating then falls
  // back to the tier-derived defaults, so this column is purely additive and a
  // missing/empty value never removes access a tiered user already had.
  activeFeatures: jsonb('active_features').$type<string[]>(),

  banned: integer('banned').notNull().default(0),

  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const apiKeys = pgTable(
  'api_keys',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    name: text('name').notNull(),
    keyHash: text('key_hash').notNull(),
    keyPrefix: text('key_prefix').notNull(),
    scopes: text('scopes')
      .array()
      .notNull()
      .default([...DEFAULT_API_KEY_SCOPES]),
    lastUsed: timestamp('last_used', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('idx_api_keys_user').on(table.userId)]
);

export const providerKeys = pgTable(
  'provider_keys',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    provider: providerEnum('provider').notNull(),
    encryptedKey: text('encrypted_key').notNull(),
    iv: text('iv').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('uq_provider_keys_user_provider').on(table.userId, table.provider)]
);

export const tokenUsage = pgTable(
  'token_usage',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    operation: text('operation').notNull(),
    tokens: integer('tokens').notNull(),
    source: tokenSourceEnum('source').notNull(),
    provider: text('provider'),
    metadata: jsonb('metadata'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    // Stripe billing-meters claim-before-emit protocol (PF-978 / #8970, see
    // specs/stripe-billing-meters.md section 4). Both nullable/additive:
    // meterAttemptedAt = claim timestamp (set before the meterEvents.create
    // call), meteredAt = confirmed-success timestamp (set after). NULL/NULL
    // means "never attempted" — the default state for every existing row and
    // for all rows until BILLING_METERS_ENABLED=true.
    meterAttemptedAt: timestamp('meter_attempted_at', { withTimezone: true }),
    meteredAt: timestamp('metered_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_token_usage_user_date').on(table.userId, table.createdAt),
    // NOTE: The real DB constraint is a UNIQUE partial index over
    // (user_id, operation, (metadata->>'refundedUsageId')) created CONCURRENTLY in
    // migration 0005_token_usage_refund_idempotent_index_concurrent.sql (enforced
    // only when operation IN ('refund','partial_refund')). It makes refundTokens /
    // refundTokenAmount idempotent under concurrency via ON CONFLICT DO NOTHING.
    // Drizzle can't model WHERE predicates or jsonb-expression columns on an index,
    // so this schema-only placeholder uses a distinct name to avoid db:push diffs.
    index('idx_token_usage_refund_idempotent_schema').on(table.userId, table.operation),
  ]
);

export const tokenPurchases = pgTable(
  'token_purchases',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    stripePaymentIntent: text('stripe_payment_intent').notNull(),
    package: tokenPackageEnum('package').notNull(),
    tokens: integer('tokens').notNull(),
    amountCents: integer('amount_cents').notNull(),
    // PF-526: Track cumulative refunded amount to prevent double-deduction
    // when multiple partial refunds are issued for the same charge.
    refundedCents: integer('refunded_cents').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  // Audit 2026-05-30 (F02): UNIQUE on stripe_payment_intent makes creditAddonTokens
  // idempotent across Stripe webhook redelivery (ON CONFLICT DO NOTHING).
  (table) => [uniqueIndex('uq_token_purchases_payment_intent').on(table.stripePaymentIntent)]
);

export const projects = pgTable(
  'projects',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    name: text('name').notNull().default('Untitled Project'),
    sceneData: jsonb('scene_data').notNull(),
    thumbnail: text('thumbnail'),
    entityCount: integer('entity_count').notNull().default(0),
    formatVersion: integer('format_version').notNull().default(1),
    theme: text('theme'),
    // Every save of scenes adds one, so that a save which would replace a newer one is noticed (#10600).
    saveRevision: integer('save_revision').notNull().default(0),
    // All scenes in order (`ProjectSceneList`). `null` until the project is saved by an editor
    // that knows it. `sceneData` holds the open scene, `project_scenes` the content of the others.
    scenes: jsonb('scenes'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_projects_user').on(table.userId),
    index('idx_projects_updated').on(table.userId, table.updatedAt),
  ]
);

/**
 * Content of a project's scenes, one row for each version (#10600). `version` is the SHA-256
 * of the content, and a row never changes. All writes are in lib/projects/scenes.ts.
 */
export const projectScenes = pgTable(
  'project_scenes',
  {
    projectId: uuid('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
    version: text('version').notNull(),
    data: jsonb('data').notNull(),
    // Of the content as JSON text, for the limits.
    byteSize: integer('byte_size').notNull(),
    storedAt: timestamp('stored_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.projectId, table.version] })]
);

export const tokenConfig = pgTable('token_config', {
  id: uuid('id').primaryKey().defaultRandom(),
  actionType: text('action_type').notNull().unique(),
  tokenCost: integer('token_cost').notNull(),
  provider: text('provider'),
  estimatedCostCents: integer('estimated_cost_cents'),
  active: integer('active').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const tierConfig = pgTable('tier_config', {
  id: uuid('id').primaryKey().defaultRandom(),
  tierId: text('tier_id').notNull().unique(),
  monthlyTokens: integer('monthly_tokens').notNull(),
  rolloverMonths: integer('rollover_months').notNull().default(1),
  maxRolloverCap: integer('max_rollover_cap').notNull().default(0),
  maxProjects: integer('max_projects').notNull().default(3),
  maxPublished: integer('max_published').notNull().default(0),
  priceCentsMonthly: integer('price_cents_monthly').notNull().default(0),
  featuresJson: jsonb('features_json'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const costLog = pgTable(
  'cost_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    actionType: text('action_type').notNull(),
    provider: text('provider'),
    actualCostCents: integer('actual_cost_cents'),
    tokensCharged: integer('tokens_charged').notNull(),
    requestMetadata: jsonb('request_metadata'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_cost_log_user_date').on(table.userId, table.createdAt),
    index('idx_cost_log_action').on(table.actionType),
  ]
);

export const creditTransactions = pgTable(
  'credit_transactions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    transactionType: transactionTypeEnum('transaction_type').notNull(),
    amount: integer('amount').notNull(),
    balanceAfter: integer('balance_after').notNull(),
    source: text('source'),
    referenceId: text('reference_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_credit_txn_user_date').on(table.userId, table.createdAt),
    // NOTE: The real DB constraint is a partial unique index created in
    // migration 0002_credit_txn_idempotent_index.sql (enforced only when
    // reference_id IS NOT NULL). Drizzle can't model WHERE predicates, so
    // this schema-only index uses a distinct name to avoid conflicts.
    index('idx_credit_txn_idempotent_schema').on(table.userId, table.source, table.referenceId),
  ]
);

// 'flagged' = hidden pending moderation review after viewer reports crossed
// REPORT_AUTOHIDE_THRESHOLD. Distinct from 'unpublished' (creator-initiated or
// admin takedown) so an appeal can restore the game to 'published' (#8354).
//
// APPEND ONLY, AND 'flagged' MUST STAY LAST. Production DDL is applied by
// `npx drizzle-kit push --verbose --force` from THIS FILE on merge to main
// (.github/workflows/cd.yml), not by replaying web/drizzle/*.sql — those files
// only build the PGlite test harness. See
// docs/decisions/2026-08-29-drizzle-push-vs-migrate.md. Push diffs the enum and
// emits `ALTER TYPE ... ADD VALUE`, which can only append; reordering or
// inserting a value mid-list makes the diff unrepresentable and the deploy
// either fails or (worse, with --force) drops and recreates the type, taking
// published_games.status with it.
export const publishStatusEnum = pgEnum('publish_status', ['published', 'unpublished', 'processing', 'flagged']);

export const publishedGames = pgTable(
  'published_games',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => users.id),
    projectId: uuid('project_id').notNull().references(() => projects.id),
    slug: text('slug').notNull(),
    title: text('title').notNull(),
    description: text('description'),
    status: publishStatusEnum('status').notNull().default('processing'),
    version: integer('version').notNull().default(1),
    // The game's PLAY-PAGE path (`/play/{clerkId}/{slug}`), despite the name.
    // Every consumer (publish/list `url`, the community routes' `cdnUrl`,
    // GameDetailModal's `href`) treats it as the link to the player. Published
    // games are served through the gated play API, not from a CDN; the object
    // that IS in storage is `cdnBundleKey` below. Kept under this name because
    // it is a public API field. docs/decisions/2026-09-23-published-game-hosting.md
    cdnUrl: text('cdn_url'),
    // Private immutable R2 snapshot; NULL when optional storage is unavailable.
    cdnBundleKey: text('cdn_bundle_key'),
    // Publication-time fallback, independent of later editor saves.
    publishedSceneData: jsonb('published_scene_data'),
    thumbnail: text('thumbnail'),
    playCount: integer('play_count').notNull().default(0),
    // Distinct reporters SINCE THE LAST MODERATOR REVIEW (one row per reporter
    // in game_reports, which keeps the full history). Reset to 0 by an admin
    // approve and by a won appeal, so REPORT_AUTOHIDE_THRESHOLD means the same
    // thing at every point in a game's life; a monotonic counter would leave a
    // reviewed game parked one report below the threshold forever (#8354).
    reportCount: integer('report_count').notNull().default(0),
    // THE MODERATION HOLD. Set when status flips to 'flagged'; cleared ONLY by
    // an admin approve or a won appeal. POST /api/publish refuses to republish
    // any row of the creator's whose flagged_at is non-null, which is why it —
    // not `status` — is the field every recovery path must clear: an admin
    // takedown leaves the row 'unpublished' with the hold still on.
    flaggedAt: timestamp('flagged_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_published_games_slug').on(table.userId, table.slug),
    index('idx_published_games_user').on(table.userId),
    index('idx_published_games_slug').on(table.slug),
  ]
);

/**
 * Reason taxonomy for viewer-initiated game reports (#8354).
 * Mirrors the `reason` union accepted by POST /api/community/games/[id]/report
 * and the labels rendered by ReportGameDialog.
 */
export const gameReportReasonEnum = pgEnum('game_report_reason', [
  'sexual_content',
  'violence',
  'hate_speech',
  'copyright',
  'spam',
  'other',
]);

/**
 * One row per (game, reporter). The unique index is the ON CONFLICT arbiter
 * that makes a repeat report from the same account a no-op — it is the only
 * thing stopping a single user from inflating `publishedGames.reportCount`
 * past REPORT_AUTOHIDE_THRESHOLD by resubmitting.
 */
export const gameReports = pgTable(
  'game_reports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    gameId: uuid('game_id').notNull().references(() => publishedGames.id),
    reporterId: uuid('reporter_id').notNull().references(() => users.id),
    reason: gameReportReasonEnum('reason').notNull(),
    details: text('details'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_game_reports_reporter_game').on(table.gameId, table.reporterId),
    index('idx_game_reports_game').on(table.gameId),
  ]
);

export type GameReport = typeof gameReports.$inferSelect;
export type NewGameReport = typeof gameReports.$inferInsert;

// --- Community Gallery Tables ---

export const gameRatings = pgTable(
  'game_ratings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    gameId: uuid('game_id').notNull().references(() => publishedGames.id),
    userId: uuid('user_id').notNull().references(() => users.id),
    rating: integer('rating').notNull(), // 1-5 stars
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_game_ratings_user_game').on(table.gameId, table.userId),
    index('idx_game_ratings_game').on(table.gameId),
  ]
);

export const gameComments = pgTable(
  'game_comments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    gameId: uuid('game_id').notNull().references(() => publishedGames.id),
    userId: uuid('user_id').notNull().references(() => users.id),
    content: text('content').notNull(),
    parentId: uuid('parent_id'), // For replies
    flagged: integer('flagged').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_game_comments_game').on(table.gameId),
    index('idx_game_comments_user').on(table.userId),
  ]
);

export const gameLikes = pgTable(
  'game_likes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    gameId: uuid('game_id').notNull().references(() => publishedGames.id),
    userId: uuid('user_id').notNull().references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_game_likes_user_game').on(table.gameId, table.userId),
    index('idx_game_likes_game').on(table.gameId),
  ]
);

export const userFollows = pgTable(
  'user_follows',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    followerId: uuid('follower_id').notNull().references(() => users.id),
    followingId: uuid('following_id').notNull().references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_user_follows').on(table.followerId, table.followingId),
    index('idx_user_follows_following').on(table.followingId),
  ]
);

export const gameTags = pgTable(
  'game_tags',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    gameId: uuid('game_id').notNull().references(() => publishedGames.id),
    tag: text('tag').notNull(),
  },
  (table) => [
    index('idx_game_tags_game').on(table.gameId),
    index('idx_game_tags_tag').on(table.tag),
  ]
);

export const gameForks = pgTable(
  'game_forks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    originalGameId: uuid('original_game_id').notNull().references(() => publishedGames.id),
    forkedProjectId: uuid('forked_project_id').notNull().references(() => projects.id),
    userId: uuid('user_id').notNull().references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_game_forks_original').on(table.originalGameId),
    // Attribution lookup: "was THIS project created by a fork?" (#7858).
    // Each fork creates a fresh project row, so the match is effectively unique.
    index('idx_game_forks_forked_project').on(table.forkedProjectId),
  ]
);

export const featuredGames = pgTable(
  'featured_games',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    gameId: uuid('game_id').notNull().references(() => publishedGames.id),
    position: integer('position').notNull().default(0),
    featuredAt: timestamp('featured_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_featured_games_position').on(table.position),
  ]
);

// --- Asset Marketplace Tables ---

export const assetCategoryEnum = pgEnum('asset_category', [
  'model_3d', 'sprite', 'texture', 'audio', 'script', 'prefab', 'template', 'shader', 'animation',
]);

export const assetStatusEnum = pgEnum('asset_status', [
  'draft', 'pending_review', 'published', 'rejected', 'removed',
]);

export const assetLicenseEnum = pgEnum('asset_license', ['standard', 'extended']);

export const marketplaceAssets = pgTable(
  'marketplace_assets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sellerId: uuid('seller_id').notNull().references(() => users.id),
    name: text('name').notNull(),
    description: text('description').notNull(),
    category: assetCategoryEnum('category').notNull(),
    status: assetStatusEnum('status').notNull().default('draft'),
    license: assetLicenseEnum('license').notNull().default('standard'),

    // Pricing (in platform tokens, 0 = free)
    priceTokens: integer('price_tokens').notNull().default(0),

    // Files
    previewUrl: text('preview_url'),
    assetFileUrl: text('asset_file_url'),
    assetFileSize: integer('asset_file_size'),

    // Metadata
    tags: text('tags').array().notNull().default([]),
    metadataJson: jsonb('metadata_json'),
    aiGenerated: integer('ai_generated').notNull().default(0),
    aiProvider: text('ai_provider'),

    // Stats
    downloadCount: integer('download_count').notNull().default(0),
    avgRating: integer('avg_rating'),
    ratingCount: integer('rating_count').notNull().default(0),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    publishedAt: timestamp('published_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_marketplace_assets_seller').on(table.sellerId),
    index('idx_marketplace_assets_category').on(table.category),
    index('idx_marketplace_assets_status').on(table.status),
  ]
);

export const assetPurchases = pgTable(
  'asset_purchases',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    buyerId: uuid('buyer_id').notNull().references(() => users.id),
    assetId: uuid('asset_id').notNull().references(() => marketplaceAssets.id),
    priceTokens: integer('price_tokens').notNull(),
    license: assetLicenseEnum('license').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_asset_purchases_buyer_asset').on(table.buyerId, table.assetId),
    index('idx_asset_purchases_buyer').on(table.buyerId),
    index('idx_asset_purchases_asset').on(table.assetId),
  ]
);

export const assetReviews = pgTable(
  'asset_reviews',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    assetId: uuid('asset_id').notNull().references(() => marketplaceAssets.id),
    userId: uuid('user_id').notNull().references(() => users.id),
    rating: integer('rating').notNull(),
    content: text('content'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_asset_reviews_user_asset').on(table.assetId, table.userId),
    index('idx_asset_reviews_asset').on(table.assetId),
  ]
);

export const sellerProfiles = pgTable(
  'seller_profiles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => users.id).unique(),
    displayName: text('display_name').notNull(),
    bio: text('bio'),
    portfolioUrl: text('portfolio_url'),
    totalEarnings: integer('total_earnings').notNull().default(0),
    totalSales: integer('total_sales').notNull().default(0),
    approved: integer('approved').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_seller_profiles_user').on(table.userId),
  ]
);

export const feedback = pgTable(
  'feedback',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').references(() => users.id),
    type: feedbackTypeEnum('type').notNull(),
    description: text('description').notNull(),
    metadata: jsonb('metadata'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_feedback_user').on(table.userId),
    index('idx_feedback_type').on(table.type),
  ]
);

// --- Generation Jobs ---

export const jobStatusEnum = pgEnum('job_status', [
  'pending', 'processing', 'downloading', 'completed', 'failed', 'cancelled',
]);

export const generationTypeEnum = pgEnum('generation_type', [
  'model', 'texture', 'sfx', 'voice', 'skybox', 'music', 'sprite', 'sprite_sheet', 'tileset',
]);

export const generationJobs = pgTable(
  'generation_jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => users.id),
    projectId: uuid('project_id').references(() => projects.id),
    provider: text('provider').notNull(),
    providerJobId: text('provider_job_id').notNull(),
    type: generationTypeEnum('type').notNull(),
    prompt: text('prompt').notNull(),
    parameters: jsonb('parameters').notNull().default({}),
    status: jobStatusEnum('status').notNull().default('pending'),
    progress: integer('progress').notNull().default(0),
    errorMessage: text('error_message'),
    resultUrl: text('result_url'),
    resultMeta: jsonb('result_meta'),
    imported: integer('imported').notNull().default(0),
    tokenCost: integer('token_cost').notNull().default(0),
    tokenUsageId: text('token_usage_id'),
    refunded: integer('refunded').notNull().default(0),
    entityId: text('entity_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_generation_jobs_user_status').on(table.userId, table.status),
    index('idx_generation_jobs_user_created').on(table.userId, table.createdAt),
  ]
);

// --- Provider Job Ownership (#10262) ---
//
// Binds a provider job id to the user whose request produced it. Written by
// `createGenerationHandler` right after the provider returns the job id and
// BEFORE the response reaches the client (see `lib/generate/jobOwnership.ts`).
// Every `/api/generate/<type>/status` route that resolves a provider key (all
// but `music/status`, which resolves none) gets the PLATFORM key by default,
// so without this table any signed-in caller could poll ANY job id and read
// back another user's result. `generation_jobs` cannot serve
// this purpose on its own: its rows are created by the CLIENT, fire-and-forget,
// with a client-supplied `providerJobId` — a caller can claim someone else's
// id, and the row can be missing or late relative to the first poll.
export const providerJobOwners = pgTable(
  'provider_job_owners',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    provider: text('provider').notNull(),
    providerJobId: text('provider_job_id').notNull(),
    userId: uuid('user_id').notNull().references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // First writer wins: a status route's ownership check keys off this pair,
    // never off `generation_jobs`, so it cannot be spoofed via that client-owned
    // table.
    uniqueIndex('uq_provider_job_owners_provider_job').on(table.provider, table.providerJobId),
  ]
);

// --- Files stored with a project (#10565) ---
// Spec: specs/2026-12-22-project-assets.md. All writes are in lib/projectAssets/store.ts.

/** One row for each distinct content. Projects that hold the same file share it. */
export const assetBlobs = pgTable(
  'asset_blobs',
  {
    id: uuid('id').primaryKey(),
    sha256: text('sha256').notNull(),
    byteSize: bigint('byte_size', { mode: 'number' }).notNull(),
    contentType: text('content_type').notNull(),
    objectKey: text('object_key').notNull(),
    // Set while the object is being written or deleted. Such a row is never used, and
    // whatever is left of it can be deleted.
    deletingAt: timestamp('deleting_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_asset_blobs_live_sha256').on(table.sha256).where(sql`deleting_at IS NULL`),
    index('idx_asset_blobs_deleting').on(table.deletingAt).where(sql`deleting_at IS NOT NULL`),
  ]
);

/** The files of a project, under the ids that its scene uses. */
export const projectAssets = pgTable(
  'project_assets',
  {
    projectId: uuid('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
    assetId: uuid('asset_id').notNull(),
    blobId: uuid('blob_id').notNull().references(() => assetBlobs.id),
    kind: text('kind').notNull(),
    name: text('name').notNull(),
    // 'upload' | 'remix'. Remixed files do not count towards a quota.
    origin: text('origin').notNull().default('upload'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.assetId] }),
    index('idx_project_assets_blob').on(table.blobId),
  ]
);

/**
 * The files that a published game gives to its visitors. Publishing writes them, so a
 * later change in the project does not reach the game. Without names, on purpose.
 */
export const publishedGameAssets = pgTable(
  'published_game_assets',
  {
    gameId: uuid('game_id').notNull().references(() => publishedGames.id, { onDelete: 'cascade' }),
    assetId: uuid('asset_id').notNull(),
    blobId: uuid('blob_id').notNull().references(() => assetBlobs.id),
    kind: text('kind').notNull(),
    // As in `project_assets`.
    origin: text('origin').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.gameId, table.assetId] }),
    index('idx_published_game_assets_blob').on(table.blobId),
  ]
);

/** Uploads in progress. They count towards the quota until their objects are gone. */
export const assetUploads = pgTable(
  'asset_uploads',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
    assetId: uuid('asset_id').notNull(),
    kind: text('kind').notNull(),
    name: text('name').notNull(),
    sha256: text('sha256').notNull(),
    byteSize: bigint('byte_size', { mode: 'number' }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    // Set while the server reads and checks the file.
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    // It is over, but its object could not be emptied yet.
    closed: boolean('closed').notNull().default(false),
  },
  (table) => [index('idx_asset_uploads_user').on(table.userId)]
);

// --- Webhook Idempotency ---

export const webhookEvents = pgTable('webhook_events', {
  // PK is eventId only (not composite with source). Stripe and Clerk both
  // generate globally unique IDs (evt_* / evt_*), so cross-source collisions
  // are not a practical concern. The source column is for filtering/auditing.
  eventId: text('event_id').primaryKey(),
  source: text('source').notNull(), // 'stripe' | 'clerk'
  claimedAt: timestamp('claimed_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
});

// --- Leaderboard Tables ---

export const leaderboardSortOrderEnum = pgEnum('leaderboard_sort_order', ['desc', 'asc']);

export const leaderboards = pgTable(
  'leaderboards',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    gameId: uuid('game_id').notNull().references(() => publishedGames.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    sortOrder: leaderboardSortOrderEnum('sort_order').notNull().default('desc'),
    maxEntries: integer('max_entries').notNull().default(100),
    minScore: integer('min_score'),
    maxScore: integer('max_score'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_leaderboards_game_name').on(table.gameId, table.name),
    index('idx_leaderboards_game').on(table.gameId),
  ]
);

export const leaderboardEntries = pgTable(
  'leaderboard_entries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    leaderboardId: uuid('leaderboard_id').notNull().references(() => leaderboards.id, { onDelete: 'cascade' }),
    playerName: text('player_name').notNull(),
    score: integer('score').notNull(),
    metadata: jsonb('metadata'),
    // Hashed IP for deduplication window checks — never stored in plain text
    ipHash: text('ip_hash').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_leaderboard_entries_leaderboard_score').on(table.leaderboardId, table.score),
    index('idx_leaderboard_entries_leaderboard_created').on(table.leaderboardId, table.createdAt),
  ]
);

// --- Content Moderation Appeals ---

export const appealStatusEnum = pgEnum('appeal_status', ['pending', 'approved', 'rejected']);

export const moderationAppeals = pgTable(
  'moderation_appeals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => users.id),
    contentId: text('content_id').notNull(),
    contentType: text('content_type').notNull(), // 'comment' | 'asset' | 'game'
    reason: text('reason').notNull(),
    status: appealStatusEnum('status').notNull().default('pending'),
    reviewedBy: text('reviewed_by'), // admin clerk ID
    reviewNote: text('review_note'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_moderation_appeals_user').on(table.userId),
    index('idx_moderation_appeals_status').on(table.status),
  ]
);

// --- Waitlist Signups ---

export const waitlistSignups = pgTable(
  'waitlist_signups',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // POST /api/waitlist normalizes (trim + toLowerCase) BEFORE insert, so a
    // plain unique index on the raw column is the ON CONFLICT arbiter — no
    // lower(email) expression index needed (Drizzle's DSL cannot model those).
    email: text('email').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('uq_waitlist_signups_email').on(table.email)]
);

// --- Graph Retrieval (PF-985 / #8977) ---
//
// Schema-only phase of specs/graph-rag-retrieval.md. Extraction/ingest,
// query-time retrieval, and backfill land in follow-up tickets — this file
// only defines the storage shape.

export const graphNodeKindEnum = pgEnum('graph_node_kind', [
  'project',
  'scene',
  'entity',
  'asset',
  'script',
  'generation',
]);

export const graphEdgeTypeEnum = pgEnum('graph_edge_type', [
  'contains',
  'references',
  'script_bound_to',
  'spawned_from_prompt',
  'derived_from',
]);

export const graphNodes = pgTable(
  'graph_nodes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    kind: graphNodeKindEnum('kind').notNull(),
    // Polymorphic reference (entity_id / asset_id / generationJobs.id / …)
    // whose meaning depends on `kind`. Not a FK — the referenced table varies.
    refId: text('ref_id').notNull(),
    // sha256 of the normalized embeddable text — lets re-ingest skip
    // unchanged content instead of re-embedding it.
    contentHash: text('content_hash').notNull(),
    // PROVISIONAL dimensionality (1536, Matryoshka-truncated). Confirm the
    // live embedding model's actual output size before the first production
    // embed run — see specs/graph-rag-retrieval.md "Embeddings". Null until
    // the node has been embedded (cost-controlled, not every node is
    // embedded eagerly).
    embedding: vector('embedding', { dimensions: 1536 }),
    // The embeddable text itself, kept for re-embed / debugging.
    text: text('text'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_graph_nodes_user_project_kind_ref').on(
      table.userId,
      table.projectId,
      table.kind,
      table.refId
    ),
    index('idx_graph_nodes_user_project_kind').on(table.userId, table.projectId, table.kind),
    // pgvector HNSW, cosine distance (`<=>`) — matches vector_cosine_ops
    // requested in the spec. Requires `CREATE EXTENSION vector` (see the
    // generated migration's hand-added extension statement). Partial index
    // (WHERE embedding IS NOT NULL): embedding is nullable (not every node is
    // embedded eagerly — see the column comment above), and HNSW indexes
    // built over NULL entries waste index space/build time for rows that can
    // never match a similarity search.
    index('idx_graph_nodes_embedding_hnsw')
      .using('hnsw', table.embedding.op('vector_cosine_ops'))
      .where(sql`"embedding" is not null`),
  ]
);

export const graphEdges = pgTable(
  'graph_edges',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    type: graphEdgeTypeEnum('type').notNull(),
    srcNodeId: uuid('src_node_id')
      .notNull()
      .references(() => graphNodes.id, { onDelete: 'cascade' }),
    dstNodeId: uuid('dst_node_id')
      .notNull()
      .references(() => graphNodes.id, { onDelete: 'cascade' }),
  },
  (table) => [
    uniqueIndex('uq_graph_edges_user_type_src_dst').on(
      table.userId,
      table.type,
      table.srcNodeId,
      table.dstNodeId
    ),
    index('idx_graph_edges_user_src').on(table.userId, table.srcNodeId),
    index('idx_graph_edges_user_dst').on(table.userId, table.dstNodeId),
  ]
);

// --- Types ---

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type ApiKey = typeof apiKeys.$inferSelect;
export type ProviderKey = typeof providerKeys.$inferSelect;
export type TokenUsageRecord = typeof tokenUsage.$inferSelect;
export type TokenPurchase = typeof tokenPurchases.$inferSelect;
export type Project = typeof projects.$inferSelect;
export type NewProject = typeof projects.$inferInsert;

export type TokenConfig = typeof tokenConfig.$inferSelect;
export type TierConfig = typeof tierConfig.$inferSelect;
export type CostLogRecord = typeof costLog.$inferSelect;
export type CreditTransaction = typeof creditTransactions.$inferSelect;
export type PublishedGame = typeof publishedGames.$inferSelect;
export type NewPublishedGame = typeof publishedGames.$inferInsert;
export type TransactionType = 'monthly_grant' | 'purchase' | 'deduction' | 'refund' | 'rollover' | 'earned' | 'adjustment';

export type GameRating = typeof gameRatings.$inferSelect;
export type GameComment = typeof gameComments.$inferSelect;
export type GameLike = typeof gameLikes.$inferSelect;
export type UserFollow = typeof userFollows.$inferSelect;
export type GameTag = typeof gameTags.$inferSelect;
export type GameFork = typeof gameForks.$inferSelect;
export type FeaturedGame = typeof featuredGames.$inferSelect;

export type MarketplaceAsset = typeof marketplaceAssets.$inferSelect;
export type NewMarketplaceAsset = typeof marketplaceAssets.$inferInsert;
export type AssetPurchase = typeof assetPurchases.$inferSelect;
export type AssetReview = typeof assetReviews.$inferSelect;
export type SellerProfile = typeof sellerProfiles.$inferSelect;

export type GenerationJob = typeof generationJobs.$inferSelect;
export type NewGenerationJob = typeof generationJobs.$inferInsert;

export type ProviderJobOwner = typeof providerJobOwners.$inferSelect;
export type NewProviderJobOwner = typeof providerJobOwners.$inferInsert;

export type Tier = 'starter' | 'hobbyist' | 'creator' | 'pro';
// The runtime list `Provider` is derived from, so a query that must cover every
// provider a row can carry (`findOtherProviderJobOwnerId`, #10262) reads the
// same set the type admits rather than a second copy of it.
export const PROVIDERS = ['anthropic', 'meshy', 'hyper3d', 'elevenlabs', 'suno', 'openai', 'replicate', 'removebg'] as const;
export type Provider = (typeof PROVIDERS)[number];
export type { ApiKeyScope } from '@/lib/config/scopes';
export type AssetCategory = 'model_3d' | 'sprite' | 'texture' | 'audio' | 'script' | 'prefab' | 'template' | 'shader' | 'animation';
export type AssetStatus = 'draft' | 'pending_review' | 'published' | 'rejected' | 'removed';
export type AssetLicense = 'standard' | 'extended';

export type Feedback = typeof feedback.$inferSelect;
export type NewFeedback = typeof feedback.$inferInsert;
export type FeedbackType = 'bug' | 'feature' | 'general';
export type ModerationAppeal = typeof moderationAppeals.$inferSelect;
export type NewModerationAppeal = typeof moderationAppeals.$inferInsert;
export type AppealStatus = 'pending' | 'approved' | 'rejected';

export type Leaderboard = typeof leaderboards.$inferSelect;
export type NewLeaderboard = typeof leaderboards.$inferInsert;
export type LeaderboardEntry = typeof leaderboardEntries.$inferSelect;
export type NewLeaderboardEntry = typeof leaderboardEntries.$inferInsert;
export type LeaderboardSortOrder = 'desc' | 'asc';

export type GraphNode = typeof graphNodes.$inferSelect;
export type NewGraphNode = typeof graphNodes.$inferInsert;
export type GraphEdge = typeof graphEdges.$inferSelect;
export type NewGraphEdge = typeof graphEdges.$inferInsert;
export type GraphNodeKind = 'project' | 'scene' | 'entity' | 'asset' | 'script' | 'generation';
export type GraphEdgeType = 'contains' | 'references' | 'script_bound_to' | 'spawned_from_prompt' | 'derived_from';
