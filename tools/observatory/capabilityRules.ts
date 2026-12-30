/**
 * How the tracked files of this repository map to capabilities (#9752).
 *
 * - {@link CAPABILITY_RULES}: capabilities that were looked at one by one.
 * - {@link EXCLUSION_RULES}: files that are no part of a capability, each with a reason.
 * - {@link AREA_RULES}: areas that are one capability.
 * - {@link FOLDER_RULES}: everything else. Each folder is a capability of its own, and this
 *   file only says to which domain it belongs.
 *
 * The rules cover the whole repository, so a file that none of them knows is a gap.
 *
 * Confidence semantics:
 *   - `reviewed`  a declared mapping-confidence label, not runtime evidence.
 *   - `extracted` a candidate from the folders, that still needs a review to split it into
 *                 specific capabilities.
 */

import type { AreaRule, CapabilityRule, ExclusionRule, FolderRule, MetricName, PlannedCapability, CoverageScope } from './scan.ts';

/** The whole repository. */
export const COVERED_SCOPES: string[] = [''];

/**
 * Ordered mapping rules. Order is precedence: the FIRST rule whose `own`
 * patterns match a file becomes that file's single owner. Specific capabilities
 * precede the domain catch-alls so a well-understood store is attributed to its
 * reviewed capability, and only the remainder falls to the extracted sweep.
 */
export const CAPABILITY_RULES: CapabilityRule[] = [
  {
    capabilityId: 'shell-stores.chat',
    domain: 'shell-stores',
    confidence: 'reviewed',
    primaryOwner: 'web/src/stores/chatStore.ts',
    own: ['web/src/stores/chatStore.ts', 'web/src/stores/__tests__/chatStore*.test.ts'],
  },
  {
    capabilityId: 'shell-stores.editor',
    domain: 'shell-stores',
    confidence: 'reviewed',
    primaryOwner: 'web/src/stores/editorStore.ts',
    own: [
      'web/src/stores/editorStore.ts',
      'web/src/stores/editorStore.test.ts',
      'web/src/stores/__tests__/editorStore*.test.ts',
    ],
  },
  {
    capabilityId: 'shell-stores.generation',
    domain: 'shell-stores',
    confidence: 'reviewed',
    primaryOwner: 'web/src/stores/generationStore.ts',
    own: [
      'web/src/stores/generationStore.ts',
      'web/src/stores/generationHistoryStore.ts',
      'web/src/stores/__tests__/generationStore.test.ts',
      'web/src/stores/__tests__/generationHistoryStore.test.ts',
    ],
  },
  {
    capabilityId: 'shell-stores.scripting',
    domain: 'shell-stores',
    confidence: 'reviewed',
    primaryOwner: 'web/src/stores/scriptLibraryStore.ts',
    own: [
      'web/src/stores/scriptDebugStore.ts',
      'web/src/stores/scriptLibraryStore.ts',
      'web/src/stores/scriptLibraryStore.test.ts',
      'web/src/stores/__tests__/scriptDebugStore.test.ts',
    ],
  },
  {
    capabilityId: 'shell-stores.user',
    domain: 'shell-stores',
    confidence: 'reviewed',
    primaryOwner: 'web/src/stores/userStore.ts',
    own: ['web/src/stores/userStore.ts', 'web/src/stores/__tests__/userStore*.test.ts'],
  },
  {
    capabilityId: 'shell-stores.scene-slices',
    domain: 'shell-stores',
    confidence: 'reviewed',
    primaryOwner: 'web/src/stores/slices/index.ts',
    own: ['web/src/stores/slices/**'],
  },
  {
    capabilityId: 'shell-stores.workspace',
    domain: 'shell-stores',
    confidence: 'reviewed',
    primaryOwner: 'web/src/lib/workspace/panelRegistry.ts',
    own: ['web/src/lib/workspace/**'],
  },
  {
    // Catch-all for the remaining top-level stores + their colocated tests.
    // Extracted: honest that these are not yet split into reviewed capabilities,
    // but still accounted for (and listed in the unmapped-report as candidates).
    capabilityId: 'shell-stores.uncategorized',
    domain: 'shell-stores',
    confidence: 'extracted',
    own: ['web/src/stores/**'],
  },
  {
    capabilityId: 'mcp.command-manifest',
    domain: 'mcp',
    confidence: 'reviewed',
    primaryOwner: 'mcp-server/manifest/commands.json',
    own: ['mcp-server/manifest/**'],
  },
];

/** Areas that are one capability. They take what is neither reviewed nor excluded. */
export const AREA_RULES: AreaRule[] = [
  { capabilityId: 'shell.assets', domain: 'web-shell', own: ['web/public/**', 'web/src/assets/**', 'web/src/data/**', 'web/src/i18n/**'] },
  { capabilityId: 'shell.entry', domain: 'web-shell', own: ['web/src/*', 'web/src/app/*', 'web/src/types/**'] },
  { capabilityId: 'data.migrations', domain: 'api-data-storage', own: ['web/drizzle/**', 'web/drizzle.config.ts'] },
  { capabilityId: 'play.published-player', domain: 'play-runtime', own: ['web/src/player/**'] },
  { capabilityId: 'engine.shaders', domain: 'rendering-2d-3d', own: ['engine/src/shaders/**'] },
  { capabilityId: 'engine.crate', domain: 'engine-core', own: ['engine/*', 'engine/.cargo/**', 'engine/src/*'] },
  { capabilityId: 'quality.web-tests', domain: 'quality-telemetry', own: ['web/src/test/**', 'web/src/__tests__/**', 'web/src/__integration__/**', 'web/load-tests/**', 'web/src/app/__tests__/**', 'web/src/app/api/__tests__/**', 'web/src/lib/__tests__/**'] },
  { capabilityId: 'quality.benchmarks', domain: 'quality-telemetry', own: ['benchmarks/**'] },
  { capabilityId: 'tooling.web-build', domain: 'ci-build-tooling', own: ['web/*', 'web/eslint-rules/**', 'web/scripts/**'] },
  { capabilityId: 'tooling.agents', domain: 'ci-build-tooling', own: ['**/AGENTS.md', '**/CLAUDE.md', '.agent/**', '.agents/**', '.claude/**', '.claude-plugin/**', '.codex/**', '.gemini/**', '.windsurf/**', 'autoforge/**', 'web/.claude/**', '.github/agents/**', '.github/aw/**', '.github/hooks/**', '.github/instructions/**', '.github/skills/**'] },
  { capabilityId: 'tooling.ci', domain: 'ci-build-tooling', own: ['.github/*', '.github/workflows/**'] },
  { capabilityId: 'tooling.changesets', domain: 'ci-build-tooling', own: ['.changeset/**'] },
  { capabilityId: 'tooling.repository', domain: 'ci-build-tooling', own: ['*', '.wrangler/**', 'issues/**'] },
];

/** The first rule whose root holds the file decides, so a folder goes before the one it is in. */
export const FOLDER_RULES: FolderRule[] = [
  {
    // No default domain: a new folder here is a decision. Some names are of folders that open
    // pull requests bring.
    root: 'web/src/lib/',
    id: 'lib',
    domains: {
      'ai-chat-generation': ['ai', 'chat', 'game-creation', 'generate', 'generation', 'mcp', 'providers'],
      'api-data-storage': ['api', 'apiValidation', 'async', 'db', 'moderation', 'qstash', 'rateLimit', 'security', 'throttle', 'upstash', 'validation'],
      'auth-billing': ['auth', 'billing', 'costs', 'credits', 'keys', 'tokens'],
      'play-runtime': ['audio', 'cutscene', 'dialogue', 'engine', 'game', 'gameParts', 'gameSession', 'gameUi', 'music', 'physics', 'play', 'playMode', 'playtest', 'wasm'],
      'quality-telemetry': ['analysis', 'analytics', 'e2e', 'errors', 'flags', 'initLog', 'logging', 'monitoring', 'observatory', 'perf', 'status', 'testing'],
      'rendering-2d-3d': ['environment', 'materialPresets', 'shaders', 'skeleton2d', 'sprite', 'sprites', 'tilemap'],
      'save-load-assets': ['assets', 'bridges', 'export', 'importers', 'prefabs', 'projectAssets', 'projects', 'publishing', 'sceneFile', 'scenes', 'storage', 'templates', 'thumbnail'],
      'scripting-workers': ['scripting'],
      'web-shell': ['blog', 'celebrations', 'changelog', 'colorUtils', 'config', 'constants', 'dndUtils', 'docs', 'dom', 'email', 'hierarchyFilter', 'i18n', 'navigation', 'og', 'onboarding', 'responsive', 'text', 'toast', 'transformClipboard', 'types', 'ui', 'utils'],
    },
  },
  {
    // The same: a new group of routes is a decision.
    root: 'web/src/app/api/',
    id: 'api',
    domains: {
      'ai-chat-generation': ['capabilities', 'chat', 'game', 'generate', 'jobs'],
      'auth-billing': ['auth', 'billing', 'keys', 'stripe', 'tokens', 'user', 'webhooks'],
      'save-load-assets': ['bridges', 'play', 'projects', 'publish'],
      'quality-telemetry': ['cron', 'health', 'sentry', 'status', 'test', 'vitals'],
      'web-shell': ['admin', 'community', 'creator', 'docs', 'feedback', 'marketplace', 'moderation', 'openapi', 'waitlist'],
    },
  },
  { root: 'web/src/app/', id: 'page', domain: 'web-shell' },
  { root: 'web/src/components/', id: 'ui', domain: 'web-shell' },
  { root: 'web/src/hooks/', id: 'hook', domain: 'web-shell' },
  { root: 'web/e2e/', id: 'e2e', domain: 'quality-telemetry' },
  // The commands and the pending queue of a module are part of it.
  ...['commands/', 'pending/', ''].map((folder) => ({
    root: `engine/src/core/${folder}`,
    id: 'engine',
    domain: 'engine-core',
    domains: {
      'rendering-2d-3d': ['animation*', 'blend_tree2d', 'camera*', 'csg', 'custom_wgsl', 'environment', 'game_camera', 'lighting', 'lod', 'material', 'mesh_*', 'particles', 'physics_2d*', 'post_processing', 'procedural_mesh', 'quality', 'render_errors', 'shader_effects', 'skeletal_animation2d', 'skeleton2d', 'sprite', 'terrain', 'tilemap', 'tileset'],
    },
  })),
  { root: 'engine/src/bridge/', id: 'bridge', domain: 'engine-bridge' },
  { root: 'mcp-server/', id: 'mcp', domain: 'mcp' },
  { root: 'infra/', id: 'infra', domain: 'cdn-infrastructure' },
  { root: 'packages/', id: 'package', domain: 'packages' },
  { root: 'apps/', id: 'app', domain: 'apps' },
  { root: 'docs/', id: 'docs', domain: 'documentation' },
  { root: 'specs/', id: 'spec', domain: 'documentation' },
  { root: 'scripts/', id: 'script', domain: 'ci-build-tooling' },
  { root: 'tools/', id: 'tool', domain: 'ci-build-tooling' },
];

/**
 * Reasoned exclusions applied repo-wide. Each requires a category and a reason.
 * Exclusions never override an explicit mapping rule (OWN > EXCLUDE), so they
 * only ever explain files no capability owns.
 */
export const EXCLUSION_RULES: ExclusionRule[] = [
  {
    category: 'generated',
    reason: 'Generated per-deploy mirror of mcp-server/manifest/commands.json (kept byte-identical by CI).',
    patterns: ['web/src/data/commands.json', 'apps/docs/data/commands.json'],
  },
  {
    category: 'generated',
    reason: 'Generated OpenAPI document; regenerated from route definitions.',
    patterns: ['docs/api/openapi.json'],
  },
  {
    category: 'generated',
    reason: 'Single-root npm lockfile; regenerated by npm, never hand-authored.',
    patterns: ['package-lock.json'],
  },
  {
    category: 'generated',
    reason: 'Compiled gh-aw agentic-workflow lock; regenerated from its workflow source.',
    patterns: ['.github/workflows/*.lock.yml'],
  },
  {
    category: 'vendored',
    reason: 'Vendored transform-gizmo fork; upstream code maintained out of tree.',
    patterns: ['.transform-gizmo-fork/**'],
  },
  {
    category: 'binary',
    reason: 'Binary asset (image/audio/video/font/wasm/pdf); not source, not text-diffable.',
    patterns: [
      '**/*.png',
      '**/*.jpg',
      '**/*.jpeg',
      '**/*.gif',
      '**/*.webp',
      '**/*.ico',
      '**/*.wasm',
      '**/*.ttf',
      '**/*.woff',
      '**/*.woff2',
      '**/*.mp3',
      '**/*.wav',
      '**/*.ogg',
      '**/*.mp4',
      '**/*.pdf',
    ],
  },
];

/**
 * Planned capabilities that no requirement of the product (`operations.json`) names. They own
 * no files, and have no `capability-without-artifact` gap.
 */
export const PLANNED_CAPABILITIES: PlannedCapability[] = [];

/**
 * To which domains a metric applies, beside completeness, which applies to all. People can
 * struggle with what they see and use; time passes where something runs; and only what is
 * served can be up or down. A document or a test has none of these.
 */
export const METRIC_DOMAINS: Partial<Record<MetricName, string[]>> = {
  friction: ['ai-chat-generation', 'auth-billing', 'play-runtime', 'save-load-assets', 'scripting-workers', 'shell-stores', 'web-shell'],
  latency: ['ai-chat-generation', 'api-data-storage', 'auth-billing', 'cdn-infrastructure', 'engine-bridge', 'engine-core', 'mcp', 'play-runtime', 'rendering-2d-3d', 'save-load-assets', 'scripting-workers', 'shell-stores', 'web-shell'],
  uptime: ['ai-chat-generation', 'api-data-storage', 'auth-billing', 'cdn-infrastructure', 'save-load-assets', 'web-shell'],
};

/**
 * Names without a counterpart that are right as they are, with the reason. For a new one that
 * the gate in CI (`drift.ts`) should let through; the names that are on main need no entry.
 */
export const LINK_EXCEPTIONS: Record<string, string> = {};

/** Human-facing coverage summary embedded in unmapped-report.md. */
export const COVERAGE_SCOPE: CoverageScope = {
  covered: [...new Set([
    ...[...CAPABILITY_RULES, ...AREA_RULES].map(({ domain }) => domain),
    ...FOLDER_RULES.flatMap(({ domain, domains = {} }) => [...(domain ? [domain] : []), ...Object.keys(domains)]),
  ])],
  notYetCovered: [],
};
