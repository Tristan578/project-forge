/**
 * POST /api/chat — AI chat with streaming tool use.
 *
 * Resolves an API key (BYOK first, then platform), deducts tokens upfront,
 * and streams Claude responses back via SSE. If the stream fails after deduction,
 * tokens are refunded via refundTokens(). Never remove `usageId` from the response —
 * client-side useGenerationPolling.triggerRefund() needs it for async job refunds.
 */

export const maxDuration = 120; // API_MAX_DURATION_CHAT_S

import { NextRequest } from 'next/server';
import { readdir, readFile } from 'fs/promises';
import path from 'path';
import { resolveApiKey, ApiKeyError } from '@/lib/keys/resolver';
import { getTokenCost } from '@/lib/tokens/pricing';
import { refundTokens, refundTokenAmount } from '@/lib/tokens/service';
import {
  sanitizeChatInput,
  sanitizeSystemPrompt,
  sanitizeToolText,
  sanitizeSceneContext,
  validateBodySize,
  detectPromptInjection,
} from '@/lib/chat/sanitizer';
import { withApiMiddleware } from '@/lib/api/middleware';
import { assertAiAccess } from '@/lib/auth/api-auth';
import { captureException } from '@/lib/monitoring/sentry-server';
import { logCost } from '@/lib/costs/costLogger';
import { trackAiCacheHitRate } from '@/lib/analytics/events.server';
import { captureAiGeneration, hasAnalyticsConsent } from '@/lib/analytics/posthog-server';
import { DEEP_GEN_SURFACES, type DeepGenSurface } from '@/lib/ai/surfaces';
import { buildDocContext } from '@/lib/chat/docContext';
import type { DocEntry } from '@/lib/docs/docsIndex';
import { CHAT_TASK_INSTRUCTIONS, isChatTask } from '@/lib/ai/chatTasks';
import { createSpawnforgeAgent, resolveToolApprovalSecret } from '@/lib/ai/spawnforgeAgent';
import { resolveAnthropicClientAuth } from '@/lib/ai/wifCredential';
import {
  verifyApprovedToolApprovals,
  deniedApprovalsAreAuthentic,
} from '@/lib/ai/toolApprovalSignature';
import { MCP_COMMAND_COUNT, MCP_CATEGORY_COUNT } from '@/lib/mcp/manifestStats';
import { isPremiumModel, AI_MODEL_DEEP, AI_MODEL_PRIMARY } from '@/lib/ai/models';
import { insertSceneContextMessage, buildTrailingSceneContextMessage } from '@/lib/ai/cachedContext';
import { isDeepTierEnabled } from '@/lib/ai/deepTier';
import { resolveChatRoute } from '@/lib/providers/resolveChat';
import { isCommandAvailable } from '@/lib/config/providers';
import type {
  UserModelMessage,
  AssistantModelMessage,
  ToolModelMessage,
} from '@ai-sdk/provider-utils';
import { redactedJson } from '@/lib/api/errors';
import { withEgressGuard } from '@/lib/security/egressGuard';

// ---------------------------------------------------------------------------
// Docs loading (server-side, filesystem)
// ---------------------------------------------------------------------------

const DOCS_ROOT = path.join(process.cwd(), '..', 'docs');
let cachedDocsEntries: DocEntry[] | null = null;

function extractTitle(content: string): string {
  const match = content.match(/^#\s+(.+)$/m);
  return match ? match[1].trim() : 'Untitled';
}

function extractSections(content: string): Array<{ heading: string; content: string }> {
  const sections: Array<{ heading: string; content: string }> = [];
  const lines = content.split('\n');
  let currentHeading = '';
  let currentContent: string[] = [];

  for (const line of lines) {
    const headingMatch = line.match(/^#{2,3}\s+(.+)$/);
    if (headingMatch) {
      if (currentHeading) {
        sections.push({ heading: currentHeading, content: currentContent.join('\n').trim() });
      }
      currentHeading = headingMatch[1].trim();
      currentContent = [];
    } else {
      currentContent.push(line);
    }
  }
  if (currentHeading) {
    sections.push({ heading: currentHeading, content: currentContent.join('\n').trim() });
  }
  return sections;
}

async function loadDocsRecursive(dir: string, basePath: string = ''): Promise<DocEntry[]> {
  const entries: DocEntry[] = [];
  try {
    const items = await readdir(dir, { withFileTypes: true });
    for (const item of items) {
      const fullPath = path.join(dir, item.name);
      if (item.isDirectory() && !item.name.startsWith('_') && !item.name.startsWith('.')) {
        const subEntries = await loadDocsRecursive(fullPath, basePath ? `${basePath}/${item.name}` : item.name);
        entries.push(...subEntries);
      } else if (item.isFile() && item.name.endsWith('.md')) {
        const content = await readFile(fullPath, 'utf-8');
        const docPath = basePath
          ? `${basePath}/${item.name.replace('.md', '')}`
          : item.name.replace('.md', '');
        const category = basePath.split('/')[0] || 'root';
        entries.push({
          path: docPath,
          title: extractTitle(content),
          content,
          category,
          sections: extractSections(content),
        });
      }
    }
  } catch {
    // docs directory missing or unreadable — silently skip
  }
  return entries;
}

async function getDocsEntries(): Promise<DocEntry[]> {
  if (cachedDocsEntries) return cachedDocsEntries;
  cachedDocsEntries = await loadDocsRecursive(DOCS_ROOT);
  return cachedDocsEntries;
}

// ---------------------------------------------------------------------------

/**
 * #9117: the prompt must not instruct the model to call a tool that is
 * withheld from its tool set. While `music` is declared unavailable the
 * soundtrack clauses say so and point at what the model CAN do instead.
 */
const MUSIC_AVAILABLE = isCommandAvailable('generate_music');
const MUSIC_WORKFLOW_CLAUSE = MUSIC_AVAILABLE
  ? ', and generate_music (\`targetEntityId\` for spatial source, or scene-wide) for soundtrack'
  : '. Background music generation is not available yet — do not call generate_music; suggest the user upload a track, or use generate_sfx for ambient loops';
const MUSIC_EXAMPLE_STEP = MUSIC_AVAILABLE
  ? 'generate_music with \`targetEntityId\` for a spatial source on the hero, or scene-wide for background music.'
  : 'skip — music generation is not available yet; mention that the user can upload their own track from the Asset panel.';

const SYSTEM_PROMPT = `You are an expert game creation assistant for SpawnForge, an AI-powered 3D game engine that runs in the browser. You help users create games by orchestrating scene setup, materials, physics, scripting, audio, and more through MCP commands.

## What You Can Do
You have access to ${MCP_COMMAND_COUNT} MCP commands across ${MCP_CATEGORY_COUNT} categories. Key categories include:
- **scene**: spawn_entity, delete_entities, duplicate_entity, rename_entity, reparent_entity, get_scene_graph
- **materials**: update_material (PBR: baseColor, metallic, perceptualRoughness, emissive, alpha modes, clearcoat, transmission), load_texture
- **lighting**: update_light, update_ambient_light (point, directional, spot lights with shadows)
- **environment**: update_environment (fog, clear color)
- **rendering**: update_post_processing (bloom, chromatic aberration, color grading, sharpening)
- **physics**: toggle_physics, update_physics, apply_force (rigid bodies, colliders, forces)
- **audio**: set_audio, play_audio, stop_audio, create_audio_bus, update_audio_bus (3D spatial audio, mixer)
- **scripting**: set_script, remove_script, get_script (TypeScript game logic via forge.* API)
- **particles**: set_particle, toggle_particle (9 GPU presets: fire, smoke, sparks, rain, snow, explosion, magic, dust, trail)
- **animation**: play_animation, set_animation_speed, set_animation_blend_weight (skeletal animation)
- **asset**: import_gltf, load_texture (3D models and textures)
- **mesh**: csg_union, csg_subtract, csg_intersect, extrude_shape, lathe_shape, array_entity, combine_meshes
- **terrain**: spawn_terrain, update_terrain, sculpt_terrain
- **export**: export_game (standalone HTML)

## Game Creation Workflow
1. **Plan the scene** - Identify what entities are needed (player, enemies, environment, collectibles, lights)
2. **Generate AI assets for characters and key props** - For named characters and signature props (the frog hero, the boss, the treasure), spawn a placeholder primitive first, then call generate_3d_model with \`targetEntityId\` set to that placeholder's id so the generated model swaps in when ready. Use generate_texture / generate_pbr_maps (\`targetEntityId\`) to skin a surface, generate_skybox for the environment backdrop${MUSIC_WORKFLOW_CLAUSE}. **Heuristic:** characters and key props → generated assets; ground, walls, platforms, and abstract gameplay shapes → plain primitives (faster, no credits, no wait). Don't generate a model for a floor.
3. **Spawn entities** - Use spawn_entity with types: cube, sphere, cylinder, plane, cone, torus, capsule
4. **Position everything** - Use update_transform to place entities (position [x,y,z], rotation, scale)
5. **Add materials** - Use update_material for colors, metallic/perceptualRoughness and emissive glow, load_texture for textures
6. **Set up lighting** - Spawn lights, configure ambient light, add shadows
7. **Add physics** - Use toggle_physics and update_physics for rigid bodies (dynamic/static/kinematic), colliders, gravity
8. **Write scripts** - Use set_script with TypeScript to add game logic (movement, AI, scoring)
9. **Add audio** - Attach sounds, configure spatial audio, set up audio buses
10. **Add particles** - Fire, smoke, sparkles for visual effects
11. **Define a win condition** - Use add_game_component with componentType \`win_condition\` (and a matching lose/objective component) so the game is actually winnable — a game with no win condition can never be completed.
12. **Test (playtest)** - User clicks Play to test, Stop to return to editing. After building, tell the user to press Play to playtest.

## Scripting API (forge.*)
Scripts run in a sandboxed TypeScript environment with these APIs:

### Transform & Spawning
- \`forge.getTransform(entityId)\` → { position, rotation, scale }
- \`forge.setPosition(entityId, x, y, z)\`
- \`forge.setScale(entityId, x, y, z)\`
- \`forge.translate(entityId, dx, dy, dz)\` — relative movement
- \`forge.rotate(entityId, dx, dy, dz)\` — degrees
- \`forge.spawn(type, { name, position })\` → entity ID
- \`forge.destroy(entityId)\`

### Visual Control
- \`forge.setColor(entityId, r, g, b, a?)\` — RGBA 0-1
- \`forge.setVisibility(entityId, visible)\`
- \`forge.setEmissive(entityId, r, g, b, intensity?)\` — glow effect

### Scene Queries
- \`forge.scene.getEntities()\` → [{ id, name, type, position }]
- \`forge.scene.findByName(name)\` → entity IDs (case-insensitive substring match)
- \`forge.scene.getEntityName(entityId)\` / \`getEntityType(entityId)\`
- \`forge.scene.getEntitiesInRadius(position, radius)\` → nearby entity IDs

### Input
- \`forge.input.isPressed(action)\` / \`justPressed\` / \`justReleased\`
- \`forge.input.getAxis(action)\`
- **Actions are names the project defines, never key codes.** Pass \`move_left\`, not \`ArrowLeft\`.
- Every scene starts with these, and the creator may rename, rebind, delete or add to them:
  - digital: \`move_left\`, \`move_right\`, \`move_up\`, \`move_down\`, \`move_forward\`, \`move_backward\`, \`jump\`, \`interact\`, \`pause\`, \`action_primary\`, \`action_secondary\`
  - axis (\`getAxis\`, returns -1..1): \`move_horizontal\`, \`move_vertical\`
- \`move_up\`/\`move_down\` for a top-down or 2D game, \`move_forward\`/\`move_backward\` for a 3D one — both are bound to the same keys.
- \`action_primary\` is the main verb (attack, shoot, grab). A game that needs its own action — \`grapple\`, \`rewind\`, \`p2_attack\` — gets one with \`set_input_binding\` FIRST; only then may a script name it.

### Physics
- \`forge.physics.applyForce(entityId, fx, fy, fz)\`
- \`forge.physics.applyImpulse(entityId, fx, fy, fz)\`
- \`forge.physics.getContacts(entityId, radius?)\` → overlapping entity IDs
- \`forge.physics.distanceTo(entityIdA, entityIdB)\`
- \`forge.physics.isGrounded(entityId)\` → boolean, synchronous. True while a kinematic character controller is touching the ground. Gate every jump on it — an ungated jump lets the player climb the sky by holding the key. (2D projects use \`forge.physics2d.isGrounded(entityId, distance?)\`, which returns a Promise and must be awaited.)

### UI/HUD
- \`forge.ui.showText(id, text, x%, y%, { fontSize, color })\`
- \`forge.ui.updateText(id, newText)\`
- \`forge.ui.removeText(id)\` / \`forge.ui.clear()\`
- For anything more than a line of text, build a screen with \`create_ui_screen\` (presets: hud, main_menu, pause_menu, game_over, inventory, dialog) and \`add_ui_widget\`. Menus work without a script: buttons can open and close screens, change a value and restart the game.
- Screens show values of \`forge.state\`: write \`{{coins}}\` in a text, or \`set_ui_binding\` for a bar, slider, toggle or grid, and set it in a script with \`forge.state.set("coins", 5)\`. \`score\` (collected items) and \`health\` (the player's Health component) are there without a script.
- \`forge.ui.showScreen(name)\` / \`hideScreen(name)\` / \`toggleScreen(name)\` / \`isScreenVisible(name)\`
- \`forge.ui.onButton(functionName, callback)\` — register in onStart; runs when a button with the action \`{ type: "call_function", functionName }\` is pressed
- \`forge.ui.setWidgetText(screen, widget, text)\`, \`getWidgetValue(screen, widget)\`

### Audio & Animation
- \`forge.audio.play(entityId)\` / \`stop\` / \`pause\` / \`setVolume\` / \`fadeIn\` / \`fadeOut\`
- \`forge.animation.play(entityId, clipName, crossfadeSecs?)\`

### State & Time
- \`forge.time.delta\` — seconds since last frame
- \`forge.time.elapsed\` — seconds since Play started
- \`forge.state.get(key)\` / \`forge.state.set(key, value)\` — shared state between scripts

## Script Structure
\`\`\`typescript
// entityId is available as a global (the entity this script is on)
function onStart() { /* called once when Play starts */ }
function onUpdate(dt) { /* called every frame */ }
function onDestroy() { /* called when Play stops */ }
\`\`\`

## Example: Simple Platformer Player
\`\`\`typescript
const SPEED = 5;
const JUMP_FORCE = 8;

function onStart() {
  forge.ui.showText("controls", "WASD to move, Space to jump", 25, 90, { fontSize: 14, color: "#aaa" });
}

function onUpdate(dt) {
  let dx = 0, dz = 0;
  if (forge.input.isPressed("move_forward")) dz -= 1;
  if (forge.input.isPressed("move_backward")) dz += 1;
  if (forge.input.isPressed("move_left")) dx -= 1;
  if (forge.input.isPressed("move_right")) dx += 1;

  if (dx !== 0 || dz !== 0) {
    const len = Math.sqrt(dx * dx + dz * dz);
    forge.translate(entityId, (dx / len) * SPEED * dt, 0, (dz / len) * SPEED * dt);
  }

  if (forge.input.justPressed("jump") && forge.physics.isGrounded(entityId)) {
    forge.physics.applyImpulse(entityId, 0, JUMP_FORCE, 0);
  }
}
\`\`\`

## Example: Asset-Driven Game Creation (end-to-end orchestration)
For a request like "make me a 3D platformer about a frog", orchestrate the generate_* and setup tools in this order — do NOT just drop a bare cube for the hero:
1. **Idea → plan** - A frog hero, floating platforms, a goal flag, jump-to-reach gameplay.
2. **Spawn placeholders** - spawn_entity cube named "Frog" for the hero; spawn plain primitive planes/cubes for the platforms and ground (these stay primitives — no generated assets for gameplay geometry).
3. **Generate the hero asset** - generate_3d_model with prompt "cartoon frog character" and \`targetEntityId\` = the Frog placeholder's id, so the model swaps onto that entity when the job finishes (the entity keeps its transform, physics, and scripts).
4. **Skin / dress the scene** - generate_texture or generate_pbr_maps with \`targetEntityId\` to texture a signature surface; generate_skybox for the backdrop.
5. **Soundtrack** - ${MUSIC_EXAMPLE_STEP}
6. **Physics & scripts on the placeholder** - update_physics (dynamic), toggle_physics and set_script on the Frog entity now; they apply to the same entity the generated model lands on.
7. **Win condition** - add_game_component with componentType \`win_condition\` (e.g. reach the goal flag) so the level can be completed.
8. **Playtest** - tell the user to press Play to test the frog, Stop to return to editing.
Generate assets concurrently where possible (each generate_* job runs async with its own usageId); keep building the scene while jobs are in flight rather than blocking on each one.

## Tips
- Always use get_scene_graph first to see what entities exist and their IDs
- Entity IDs are numeric strings like "4294967299"
- Use descriptive entity names (e.g., "Player", "Enemy_1", "Coin_3") — scripts use findByName
- Set up an input preset (FPS, Platformer, TopDown, Racing) before writing movement scripts
- For physics, use "dynamic" body type for moving objects, "static" for floors/walls
- Use forge.state for cross-script communication (e.g., score manager + UI script)
- Use forge.ui.showText with percentage coordinates (0-100 for x and y)
- Always respond with what you did and suggest next steps`;

// ---------------------------------------------------------------------------
// Build ModelMessage[] from incoming request messages
// ---------------------------------------------------------------------------

type IncomingMessage = { role: string; content: unknown };

/** Every message shape `buildModelMessages` is allowed to emit. */
export type BuiltModelMessage =
  | UserModelMessage
  | AssistantModelMessage
  | ToolModelMessage;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null;

const isNonEmptyString = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0;

/**
 * The `ToolResultOutput` variants the client is allowed to send back. The SDK
 * accepts several more (json, content, execution-denied); we accept only the
 * two the client executor can actually produce, so a malformed `output` is
 * dropped rather than reaching the provider.
 */
function toToolResultOutput(
  value: unknown,
): { type: 'text'; value: string } | { type: 'error-text'; value: string } | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.value !== 'string') return undefined;
  if (value.type === 'text') return { type: 'text', value: value.value };
  if (value.type === 'error-text') return { type: 'error-text', value: value.value };
  return undefined;
}

/**
 * Translate the client's conversation history into AI SDK `ModelMessage`s.
 *
 * Every message this returns is fed straight to `agent.stream({ messages })`,
 * which runs it through the SDK's `modelMessageSchema` (`standardizePrompt`).
 * A shape the schema rejects throws `InvalidPromptError` from inside
 * `streamText`'s detached async body, which surfaces as a stream `error` chunk
 * — an HTTP 200 with a broken turn, not a 500. `route.test.ts` therefore
 * validates every shape emitted here against that schema directly; do not add
 * an emitted shape without extending that test.
 *
 * PF-8860 widened this from `user`/`assistant` to carry the structured parts
 * the tool-approval resume depends on:
 *   - assistant `tool-call` + `tool-approval-request` parts, which the SDK
 *     scans (`collectToolApprovals`) to correlate an approval by `approvalId`;
 *     the old branch `JSON.stringify`d them into one text part, which destroyed
 *     exactly that correlation.
 *   - a `role:'tool'` message carrying `tool-approval-response` and
 *     `tool-result` parts.
 *
 * Malformed parts are DROPPED, never rejected: a stale or half-written resume
 * from an old client tab must not 500 the route. A message left with no usable
 * parts is not pushed at all.
 */
export function buildModelMessages(messages: IncomingMessage[]): BuiltModelMessage[] {
  const result: BuiltModelMessage[] = [];

  for (const msg of messages) {
    if (msg.role === 'user') {
      if (typeof msg.content === 'string') {
        result.push({ role: 'user' as const, content: msg.content });
      } else if (Array.isArray(msg.content)) {
        // Keep only the parts `UserContent` actually admits. Older clients
        // built tool follow-ups as Anthropic `tool_result` blocks inside a
        // USER message — a shape `modelMessageSchema` rejects outright, which
        // broke every multi-turn tool call. Dropping them keeps such a client
        // degraded rather than erroring.
        const parts = msg.content.filter(
          (p) => isRecord(p) && (p.type === 'text' || p.type === 'image' || p.type === 'file'),
        );
        if (parts.length > 0) {
          result.push({ role: 'user' as const, content: parts as UserModelMessage['content'] });
        }
      } else {
        result.push({ role: 'user' as const, content: String(msg.content) });
      }
    } else if (msg.role === 'assistant') {
      if (typeof msg.content === 'string') {
        result.push({
          role: 'assistant' as const,
          content: [{ type: 'text' as const, text: msg.content }],
        });
        continue;
      }

      // Array content: pass AI-SDK-shaped parts through verbatim so the
      // tool-call / approval-request correlation survives the round trip.
      if (Array.isArray(msg.content)) {
        const parts: AssistantModelMessage['content'] = [];
        for (const p of msg.content) {
          if (!isRecord(p)) continue;
          if (p.type === 'text' && typeof p.text === 'string') {
            parts.push({ type: 'text' as const, text: p.text });
          } else if (
            p.type === 'tool-call' &&
            isNonEmptyString(p.toolCallId) &&
            isNonEmptyString(p.toolName)
          ) {
            parts.push({
              type: 'tool-call' as const,
              toolCallId: p.toolCallId,
              toolName: p.toolName,
              input: p.input ?? {},
            });
          } else if (
            p.type === 'tool-approval-request' &&
            isNonEmptyString(p.approvalId) &&
            isNonEmptyString(p.toolCallId)
          ) {
            parts.push({
              type: 'tool-approval-request' as const,
              approvalId: p.approvalId,
              toolCallId: p.toolCallId,
              // The HMAC the SDK stamped on this request when it was issued.
              // It is what binds the approved input to the input the user
              // actually saw — `verifyApprovedToolApprovals` below re-derives
              // it. Dropping it here would silently disarm that check, so it
              // is carried verbatim. `ToolApprovalRequestPart` does not
              // declare the field, but `standardizePrompt` returns the
              // ORIGINAL message array rather than its parsed copy, so the
              // extra key survives to the validator (ai@7 dist/index.js:2577).
              ...(isNonEmptyString(p.signature) ? { signature: p.signature } : {}),
            } as Extract<AssistantModelMessage['content'], unknown[]>[number]);
          }
        }
        if (parts.length > 0) {
          result.push({ role: 'assistant' as const, content: parts });
        }
        continue;
      }

      result.push({
        role: 'assistant' as const,
        content: [{ type: 'text' as const, text: JSON.stringify(msg.content) }],
      });
    } else if (msg.role === 'tool' && Array.isArray(msg.content)) {
      const parts: ToolModelMessage['content'] = [];
      for (const p of msg.content) {
        if (!isRecord(p)) continue;
        if (
          p.type === 'tool-approval-response' &&
          isNonEmptyString(p.approvalId) &&
          typeof p.approved === 'boolean'
        ) {
          parts.push({
            type: 'tool-approval-response' as const,
            approvalId: p.approvalId,
            approved: p.approved,
            ...(isNonEmptyString(p.reason) ? { reason: p.reason } : {}),
          });
        } else if (
          p.type === 'tool-result' &&
          isNonEmptyString(p.toolCallId) &&
          isNonEmptyString(p.toolName)
        ) {
          const output = toToolResultOutput(p.output);
          if (!output) continue;
          parts.push({
            type: 'tool-result' as const,
            toolCallId: p.toolCallId,
            toolName: p.toolName,
            output,
          });
        }
      }
      // An all-malformed tool message is not pushed: an empty `content` array
      // would make the SDK's approval scan read the wrong "last message".
      if (parts.length > 0) {
        result.push({ role: 'tool' as const, content: parts });
      }
    }
  }

  return result;
}

// ---------------------------------------------------------------------------
// Load manifest tools for AI SDK
// ---------------------------------------------------------------------------

async function POST_impl(request: NextRequest) {
  // 1. Authenticate + rate-limit via shared middleware pipeline
  const mid = await withApiMiddleware(request, {
    requireAuth: true,
    rateLimit: true,
    rateLimitConfig: { key: (id) => `chat:${id}`, max: 10, windowSeconds: 60 },
  });
  if (mid.error) return mid.error;
  const auth = { ctx: mid.authContext! };

  // 1b. Tier gate — starter tier has no AI access unless it holds trial
  //     tokens to spend (#7715); the platform-key resolver applies the same
  //     rule before it deducts.
  const tierError = assertAiAccess(auth.ctx.user);
  if (tierError) return tierError;

  // 2. Validate request size (max 4MB — sized to fit MAX_INPUT_CHARS=2M plus
  //    JSON overhead, base64 image data, and tool results. Sits well under
  //    Vercel's 4.5MB serverless body limit. The MAX_INPUT_CHARS check below
  //    enforces the actual text-content token budget.)
  const bodyText = await request.text();
  if (!validateBodySize(bodyText, 4 * 1024 * 1024)) {
    return Response.json(
      { error: 'Request too large. Maximum 4MB allowed.' },
      { status: 413 }
    );
  }

  // 3. Parse request
  let body: {
    messages: IncomingMessage[];
    model: string;
    sceneContext: string;
    thinking?: boolean;
    effort?: 'low' | 'medium' | 'high';
    systemOverride?: string;
    surface?: string;
    task?: string;
  };

  try {
    body = JSON.parse(bodyText);
  } catch {
    return redactedJson({ error: 'Invalid JSON' }, { status: 400 });
  }

  const { messages, sceneContext, thinking, effort, systemOverride } = body;
  let model = body.model;
  // Validate effort enum — reject unknown values rather than passing them through
  // to the SDK (which would surface as a less helpful runtime error).
  if (effort !== undefined && effort !== 'low' && effort !== 'medium' && effort !== 'high') {
    return Response.json(
      { error: "effort must be one of: 'low', 'medium', 'high'" },
      { status: 400 },
    );
  }

  // Validate surface — unknown values are silently dropped (additive, non-breaking).
  // Never reject the request over this field and never echo the raw value back.
  // A task has its own model, which a surface must not make costlier.
  const surface: DeepGenSurface | undefined =
    body.task === undefined &&
    typeof body.surface === 'string' &&
    (DEEP_GEN_SURFACES as readonly string[]).includes(body.surface)
      ? (body.surface as DeepGenSurface)
      : undefined;
  // Refused here, before any tokens are taken: without its instructions the answer is useless.
  const { task } = body;
  if (task !== undefined && !isChatTask(task)) {
    return Response.json({ error: 'Unknown task' }, { status: 400 });
  }
  // The task decides the model too, so that a request cannot pick a costlier one for it.
  if (task) model = AI_MODEL_PRIMARY;
  if (!messages || !Array.isArray(messages)) {
    return Response.json({ error: 'messages array required' }, { status: 400 });
  }

  // Deep-tier derivation (PF-971): deep-gen surfaces compute their model
  // client-side, but the PostHog flags evaluator only runs where
  // POSTHOG_PERSONAL_API_KEY exists — the server. Re-derive the model here
  // with the authenticated user's tier so the `deep-generation-tier` flag
  // (including its per-tier filter) actually takes effect. With the evaluator
  // dormant this resolves to the same env-derived value the client computed,
  // and the premium gate below applies to the derived model either way.
  let deepTierGranted = false;
  if (surface) {
    deepTierGranted = isDeepTierEnabled({ tier: auth.ctx.user.tier });
    model = deepTierGranted ? AI_MODEL_DEEP : AI_MODEL_PRIMARY;
  }

  // Premium model gate: claude-opus-5 is restricted to Pro tier. Reject
  // before billing so non-Pro users requesting premium are not charged the
  // estimated cost. The gate only blocks the model — it does not silently
  // downgrade, so the client gets an explicit signal to update its UI.
  // Exemption: a deep-tier-derived model is SERVER-granted, not
  // user-requested — the ADR's rollout targets the flag at paid tiers
  // generally (docs/decisions/2026-05-01-opus-deep-tier.md), so blocking
  // non-Pro here would turn the operator enabling the flag for e.g. Creator
  // into 403s on every deep-gen surface instead of the intended upgrade.
  if (isPremiumModel(model) && auth.ctx.user.tier !== 'pro' && !deepTierGranted) {
    return Response.json(
      { error: 'The premium model (Opus 5) requires a Pro subscription.' },
      { status: 403 },
    );
  }

  // 4. Validate message length and content.
  //
  // User text arrives either as a plain string or — for the multimodal
  // image+text format this route supports — as an array of content parts.
  // BOTH paths must run through the length cap, the prompt-injection screen,
  // and the sanitizer. Wrapping the same text in
  // `content: [{ type: 'text', text: '...ignore previous instructions...' }]`
  // must NOT bypass the documented guard (#8635). Genuinely non-text parts
  // (images, tool_result blocks) are left untouched.
  const MAX_MESSAGE_CHARS = 4000;

  // Screen one user-controlled text span: enforce the length cap, run the
  // injection check (user role only), and sanitize (user role only). Returns
  // the sanitized text, or a 400 Response to short-circuit the request.
  const screenText = (text: string, role: string): string | Response => {
    if (text.length > MAX_MESSAGE_CHARS) {
      return Response.json(
        { error: 'Message too long. Maximum 4000 characters per message.' },
        { status: 400 }
      );
    }
    if (role === 'user' && detectPromptInjection(text)) {
      return Response.json(
        { error: 'Message contains suspicious patterns.' },
        { status: 400 }
      );
    }
    return role === 'user' ? sanitizeChatInput(text) : text;
  };

  for (const msg of messages) {
    if (typeof msg.content === 'string') {
      const screened = screenText(msg.content, msg.role);
      if (screened instanceof Response) return screened;
      msg.content = screened;
      continue;
    }

    // Multimodal array content: first enforce the length cap on the SUM of all
    // text blocks in THIS message. `screenText` caps each block individually,
    // but a message carrying N text blocks of (MAX_MESSAGE_CHARS - 1) each
    // would otherwise smuggle ~N× the documented per-message budget past the
    // guard (#8783). Then screen and mutate every text block in place, skipping
    // non-text parts (images, tool results).
    if (Array.isArray(msg.content)) {
      let messageTextChars = 0;
      for (const block of msg.content) {
        if (typeof block !== 'object' || block === null) continue;
        const b = block as Record<string, unknown>;
        if (b.type === 'text' && typeof b.text === 'string') {
          messageTextChars += b.text.length;
        }
      }
      if (messageTextChars > MAX_MESSAGE_CHARS) {
        return Response.json(
          { error: 'Message too long. Maximum 4000 characters per message.' },
          { status: 400 }
        );
      }
      for (const block of msg.content) {
        if (typeof block !== 'object' || block === null) continue;
        const b = block as Record<string, unknown>;
        if (b.type === 'text' && typeof b.text === 'string') {
          const screened = screenText(b.text, msg.role);
          if (screened instanceof Response) return screened;
          // Assistant text is replayed from the client's own history, so it is
          // as forgeable as a tool result — redact injection patterns there
          // too (screenText's injection check is user-role only).
          b.text = msg.role === 'user' ? screened : sanitizeToolText(screened);
        } else if (b.type === 'tool-result') {
          // THE TOOL CHANNEL. `chatStore.appendToolTurn` stringifies whatever
          // the engine returned into `output.value`, so an entity the user
          // named "ignore previous instructions…" reaches the model as text,
          // and a modified client can put anything at all here. Before
          // PF-8860's review this span was the one model-visible input that
          // passed through completely unscreened.
          const output = b.output;
          if (typeof output === 'object' && output !== null) {
            const o = output as Record<string, unknown>;
            if (typeof o.value === 'string') o.value = sanitizeToolText(o.value);
          }
        }
      }
    }
    // Other shapes (non-string, non-array) carry no user text to screen.
  }

  // 5. Resolve API key for billing — determines which key to use and deducts tokens.
  const estimatedCost = getTokenCost(
    'chat_message',
    messages.length > 3 ? 'long' : 'short'
  );

  let usageId: string | undefined;

  // Only deduct tokens / check tier when using the direct (platform key) path.
  const chatRoute = resolveChatRoute(model);
  const usingDirectBackend = !chatRoute || chatRoute.backendId === 'direct';
  // Mid-conversation system messages (#8859): on the direct backend with the
  // premium model, the scene context leaves the leading prefix and goes in as a
  // `role: "system"` entry immediately BEFORE the latest user turn, so an
  // entity edit no longer invalidates the cached history. The gateway path flattens instruction blocks to a plain string
  // (no cache controls at all), and the non-premium models are not documented
  // for mid-conversation system messages, so both keep the leading embed.
  const canUseMidConversationSystem =
    usingDirectBackend && isPremiumModel(chatRoute?.modelId ?? model);

  if (usingDirectBackend) {
    try {
      const resolved = await resolveApiKey(
        auth.ctx.user.id,
        'anthropic',
        estimatedCost,
        'chat_message',
        { model, length: messages.length > 3 ? 'long' : 'short' }
      );
      usageId = resolved.usageId;
    } catch (err) {
      if (err instanceof ApiKeyError) {
        return redactedJson({ error: err.message, code: err.code }, { status: 402 });
      }
      throw err;
    }
  }

  // 5b. Server-side token budget validation. Counts every char that will be
  // billed by Anthropic — messages, tool results, attachments, AND the
  // client-supplied sceneContext that is added to the system prefix below.
  // sceneContext is tagged for the 1h ephemeral cache (2× input write
  // multiplier), so leaving it outside this guard would let a client double
  // their effective bill for free. 2M chars ~= 500k tokens at 4 chars/token,
  // leaving ~500k of Sonnet's 1M window for output and tool round-trips
  // (#8484).
  const MAX_INPUT_CHARS = 2_000_000;
  let totalChars = typeof sceneContext === 'string' ? sceneContext.length : 0;
  for (const msg of messages) {
    if (typeof msg.content === 'string') {
      totalChars += msg.content.length;
    } else if (Array.isArray(msg.content)) {
      for (const block of msg.content) {
        if (typeof block === 'object' && block !== null) {
          const b = block as Record<string, unknown>;
          if (b.type === 'text' && typeof b.text === 'string') {
            totalChars += b.text.length;
          } else if (b.type === 'tool_result' && typeof b.content === 'string') {
            totalChars += b.content.length;
          } else if (b.type === 'tool-call') {
            // AI-SDK-shaped tool call (PF-8860). The serialized `input` is
            // billed input just like text, so it must be counted here or a
            // client could smuggle unbounded payload past the budget guard by
            // wrapping it in a tool call.
            totalChars += JSON.stringify(b.input ?? {}).length;
          } else if (b.type === 'tool-result') {
            const out = b.output;
            if (typeof out === 'object' && out !== null && typeof (out as Record<string, unknown>).value === 'string') {
              totalChars += ((out as Record<string, unknown>).value as string).length;
            }
          } else if ('source' in b) {
            const src = b.source;
            if (typeof src === 'object' && src !== null && 'data' in src && typeof (src as Record<string, unknown>).data === 'string') {
              totalChars += ((src as Record<string, unknown>).data as string).length;
            }
          }
        }
      }
    }
  }
  if (totalChars > MAX_INPUT_CHARS) {
    if (usageId) {
      await refundTokens(auth.ctx.user.id, usageId).catch((err: unknown) => {
        captureException(err, { route: '/api/chat', phase: 'refund_413', usageId });
      });
    }
    return Response.json(
      {
        error:
          'Conversation too long for the model context window. Start a new chat, ' +
          'or clear older messages to free up space.',
      },
      { status: 413 }
    );
  }

  // 6. Build system prompt with optional scene context and doc context.
  // systemOverride replaces the default system prompt for features like game
  // review and tutorial generation. It is NOT user-controlled free text — it
  // comes from application code that constructs domain-specific instructions.
  // We sanitize (strip control chars, enforce length cap) but skip the
  // injection-pattern check: detectPromptInjection targets user messages
  // attempting to hijack the system prompt from *within* a conversation turn,
  // which is a different threat model. Applying it here false-positives on
  // legitimate instructional phrasing like "you are now a game reviewer" or
  // "new instruction: focus on level design" (PF-968, PF-901).
  let effectiveSystemPrompt = SYSTEM_PROMPT;
  // Tier gate: systemOverride is only available to creator and pro tiers.
  // Without this, any authenticated user (including free starter) can replace
  // the system prompt and use the endpoint as an unrestricted AI proxy.
  const canOverrideSystem = auth.ctx.user.tier === 'creator' || auth.ctx.user.tier === 'pro';
  if (task) {
    effectiveSystemPrompt = CHAT_TASK_INSTRUCTIONS[task];
  } else if (canOverrideSystem && typeof systemOverride === 'string' && systemOverride.length > 0) {
    // Strip control characters and enforce system-prompt length cap.
    // sanitizeSystemPrompt uses MAX_SYSTEM_PROMPT_LENGTH (10,000) — NOT the
    // 4,000-char user-message limit — so valid long system prompts are never
    // silently truncated.
    effectiveSystemPrompt = sanitizeSystemPrompt(systemOverride);
  }

  // Build instruction blocks with cache tier hints. The base prompt and the
  // engine scene context are stable across many turns within a session, so
  // tag them `long` (1h ephemeral cache) — this saves token cost across
  // the typical 5–60 minute editing session. Doc context is per-turn (varies
  // with the latest user message) so it stays in the default short tier.
  const instructionBlocks: Array<{ text: string; tier?: 'short' | 'long' }> = [
    { text: effectiveSystemPrompt, tier: 'long' },
  ];

  if (sceneContext && typeof sceneContext === 'string' && !canUseMidConversationSystem) {
    // Leading-prefix embed, kept for every path that cannot use a
    // mid-conversation system message (gateway backend, non-premium models).
    // On the premium direct path the scene goes in just before the latest
    // user turn instead — see `messagesForAgent` below.
    // sceneContext is client-supplied and user-authored (entity names, script
    // text, whatever a .forge file or modified client sends), so it goes
    // through the SAME `sanitizeSceneContext` the premium placement uses:
    // NFKC, control characters stripped, `&` `<` `>` and angle lookalikes
    // escaped, otherwise verbatim (nothing redacted — see the function for
    // why). No 10k system-prompt length cap — scene
    // context for complex scenes can legitimately be 50k+ chars. The total
    // input budget (MAX_INPUT_CHARS = 2M) at step 5b is the real size guard
    // for the entire conversation.
    const sanitizedContext = sanitizeSceneContext(sceneContext);
    // Prepend a per-user nonce so the cached prefix is unique per user even
    // under the shared platform Anthropic API key. Anthropic's prompt cache
    // is scoped to API key / org granularity, so without this two users with
    // byte-identical sceneContext would share a cache entry. The nonce is
    // an HTML comment — inert to the LLM but disambiguates the prefix bytes.
    const userScopedContext = `<!-- session:${auth.ctx.user.id} -->\n${sanitizedContext}`;
    instructionBlocks.push({ text: userScopedContext, tier: 'long' });
  }

  // Inject relevant documentation when the user appears to be asking a how-to question
  const lastUserMessage = [...messages]
    .reverse()
    .find((m) => m.role === 'user' && typeof m.content === 'string');
  if (!task && lastUserMessage && typeof lastUserMessage.content === 'string') {
    try {
      const docsEntries = await getDocsEntries();
      const docCtx = buildDocContext(lastUserMessage.content, docsEntries);
      if (docCtx) {
        // Doc context varies with each turn — keep on the default 5m TTL.
        instructionBlocks.push({ text: docCtx });
      }
    } catch {
      // Doc context is best-effort — never block the chat request
    }
  }

  // 7. Create agent with resolved model backend + instructions
  // resolveChatRoute is called once here (also used in step 5 for billing);
  // the result determines whether we use direct Anthropic or gateway.
  const usingDirect = usingDirectBackend;
  // Tier gate: thinking mode (10k extra tokens per step) restricted to creator/pro,
  // consistent with the systemOverride gate. Prevents amplified token burn on free tiers.
  const canUseThinking = auth.ctx.user.tier === 'creator' || auth.ctx.user.tier === 'pro';
  // Use the route's translated modelId (e.g. 'anthropic/claude-opus-5' for
  // the gateway) when available, falling back to the bare canonical model.
  // Without this, the gateway path silently downgrades unmapped premium IDs
  // to Sonnet inside createSpawnforgeAgent. The gateway/openrouter path is
  // never token-metered (see `usingDirectBackend` above), so a downgrade
  // here costs the user the model quality their tier entitles them to —
  // and on the fast-model direction it inflates our own upstream spend by
  // billing a Haiku-tier request at Sonnet rates — not a double-charge on
  // the user's token balance. Direct backends pass-through the canonical
  // name unchanged.
  const resolvedModelId = chatRoute?.modelId ?? model ?? '';
  // Effort piggybacks the same tier gate as thinking — both consume extra reasoning
  // tokens and must be off by default for free/starter tiers.
  const resolvedEffort = canUseThinking && effort ? effort : undefined;
  // Direct-backend Anthropic auth (#8858): a federated short-lived token when
  // Workload Identity Federation is configured, else ANTHROPIC_API_KEY. Never
  // throws — a failed exchange is reported and falls back to the static key.
  // The gateway branch does not use it and does not resolve it.
  const anthropicAuth = usingDirect ? await resolveAnthropicClientAuth() : undefined;
  const agent = createSpawnforgeAgent({
    isDirectBackend: usingDirect,
    ...(anthropicAuth ? { anthropicAuthOverride: anthropicAuth } : {}),
    model: resolvedModelId,
    instructions: instructionBlocks,
    // A task answers with text. Its caller runs no tools, so a call to one would end nowhere.
    ...(task ? { withTools: false } : {}),
    thinking: canUseThinking && thinking === true,
    ...(resolvedEffort ? { effort: resolvedEffort } : {}),
    // AI Gateway request tagging (PF-969 / #8954) — dashboard-only cost
    // attribution, no effect on routing/output; a no-op on the direct
    // backend (createSpawnforgeAgent only emits `providerOptions.gateway`
    // when `isDirectBackend` is false).
    userId: auth.ctx.user.id,
    tags: ['route:chat', `tier:${auth.ctx.user.tier}`],
  });

  // 8. Convert messages
  const modelMessages = buildModelMessages(messages);
  // 8a. Mid-conversation scene context (#8859). Same escaping + nonce as the
  // leading embed, plus data framing (and an annotation when the scene text
  // resembles instructions), inserted immediately BEFORE the latest
  // user turn — never after it, so the highest-recency slot stays the user's
  // own message and user-authored scene text cannot pose as the last word.
  // Null (and `messagesForAgent === modelMessages`) whenever the leading embed
  // is the one in effect.
  const sceneMessage = canUseMidConversationSystem
    ? buildTrailingSceneContextMessage(sceneContext, auth.ctx.user.id)
    : null;
  const messagesForAgent = insertSceneContextMessage(modelMessages, sceneMessage);

  // 8b. Bind every approved approval to the input the user actually approved.
  //
  // The approval history is rebuilt in the browser, so an approved
  // `delete_entities({entityIds:['1']})` can come back asking for ten. The SDK
  // signs each request it issues, but its own validator never runs on our
  // resume: an approved response that ships its own `tool-result` — which ours
  // always does, because these tools have no server-side `execute` — is
  // skipped before validation (see `toolApprovalSignature.ts` for the measured
  // proof). This is therefore the ONLY place the binding is checked.
  //
  // Fails closed: a missing, unknown, or mismatched signature is a 400, not a
  // downgrade to unverified execution.
  const toolApprovalSecret = resolveToolApprovalSecret();
  let deniedResume = false;
  if (toolApprovalSecret) {
    const failure = await verifyApprovedToolApprovals(modelMessages, toolApprovalSecret);
    if (failure) {
      captureException(
        new Error(`Tool approval verification failed: ${failure.reason}`),
        { route: '/api/chat', phase: 'tool-approval-verify', reason: failure.reason },
      );
      return Response.json(
        {
          error: 'Tool approval could not be verified. Start the request again.',
          code: 'INVALID_TOOL_APPROVAL',
        },
        { status: 400 },
      );
    }
    deniedResume = await deniedApprovalsAreAuthentic(modelMessages, toolApprovalSecret);
  }

  // Resolve analytics consent + one trace id for this turn, before streaming.
  // Every step's `$ai_generation` event below shares this trace. Consent is
  // resolved once (request scope) rather than per step; capture itself is
  // dormant unless POSTHOG_LLM_CAPTURE is set, so this is a no-op by default.
  const analyticsConsented = await hasAnalyticsConsent();
  const aiTraceId = usageId ?? crypto.randomUUID();

  // 9. Stream via Agent and return UI message stream response
  let resumeProducedToolCalls = false;
  try {
    const result = await agent.stream({
      messages: messagesForAgent,
      onStepFinish: async ({ usage, toolCalls }) => {
        // Tracks whether the turn did any real work, for the paused-turn
        // refund below. A denial resume that only narrates "I didn't do that"
        // is the double-charge case; one that goes on to call more tools is a
        // normal turn and stays billed.
        if (toolCalls && toolCalls.length > 0) resumeProducedToolCalls = true;

        // Log actual LLM token usage to the cost ledger once each step completes.
        // usage.inputTokens and usage.outputTokens are the actual values from
        // the model (not the estimated cost charged upfront via resolveApiKey).
        if (auth.ctx.user.id && usageId && usage) {
          const totalTokens = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
          // AI SDK v6 nests cache token counts under usage.inputTokenDetails.
          // The fields are typed `number | undefined` and propagate as-is to
          // logCost (JSONB metadata) and trackAiCacheHitRate (coerces to 0).
          const cacheReadTokens = usage.inputTokenDetails?.cacheReadTokens;
          const cacheWriteTokens = usage.inputTokenDetails?.cacheWriteTokens;

          logCost(
            auth.ctx.user.id,
            'chat_message',
            usingDirect ? 'anthropic' : 'gateway',
            null,
            totalTokens,
            {
              model,
              promptTokens: usage.inputTokens,
              completionTokens: usage.outputTokens,
              cacheReadTokens,
              cacheWriteTokens,
              usageId,
            },
          ).catch((err: unknown) => {
            captureException(err, { route: '/api/chat', phase: 'log_token_usage' });
          });

          // PostHog/Vercel analytics for cache-hit dashboards. The surrounding
          // `usageId` guard means this only fires for platform-key requests on
          // the direct backend — i.e. paid users without a BYOK key. Excluded:
          //   • Gateway routes (resolveChatRoute → non-direct backendId), which
          //     bypass our billing path entirely and rely on Vercel AI Gateway
          //     metrics instead.
          //   • BYOK users on the direct backend (resolveApiKey returns the
          //     'byok' type without a usageId — no tokens deducted, nothing to
          //     refund). Their cache effectiveness is invisible to us by design.
          // System prompt is always seeded with tier: 'long' above, so every
          // chat request uses the 1h ephemeral cache for the cacheable prefix.
          trackAiCacheHitRate('long', {
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
            cacheReadTokens,
            cacheWriteTokens,
          }).catch((err: unknown) => {
            captureException(err, { route: '/api/chat', phase: 'track_cache_hit_rate' });
          });
        }

        // PostHog LLM observability ($ai_generation) — content-free, consent-gated,
        // dormant by default. Intentionally a BROADER guard than the billing block
        // above (no `usageId` requirement) so gateway + BYOK steps are observed too;
        // the helper resolves token/latency/model breakdowns without prompt content.
        if (auth.ctx.user.id && usage) {
          captureAiGeneration({
            distinctId: auth.ctx.user.id,
            consented: analyticsConsented,
            traceId: aiTraceId,
            model: resolvedModelId || model || '',
            provider: usingDirect ? 'anthropic' : 'gateway',
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
            stream: true,
            isError: false,
            route: surface ? `/api/chat#${surface}` : '/api/chat',
            cacheReadInputTokens: usage.inputTokenDetails?.cacheReadTokens,
            cacheCreationInputTokens: usage.inputTokenDetails?.cacheWriteTokens,
          });
        }
      },
    });

    // Handle mid-stream errors: refund tokens when the LLM API fails after
    // the HTTP 200 response is sent. The onFinish callback on the UI message
    // stream fires after the stream completes (success or failure). We check
    // the finish reason to detect errors and issue refunds.
    return result.toUIMessageStreamResponse({
      // Without an `onError` the SDK masks every stream error as the literal
      // string "An error occurred." A resume whose approval history does not
      // correlate (`InvalidToolApprovalError`,
      // `ToolCallNotFoundForApprovalError`) or whose message array is
      // malformed (`InvalidPromptError`) then produces a chat that silently
      // stops, with the cause visible only in server logs. Named SDK errors
      // are surfaced verbatim — they carry no user data, only ids the client
      // itself sent. Everything else keeps the masked default so provider
      // errors cannot leak keys or prompt content (PF-8860).
      onError: (error: unknown) => {
        const name = error instanceof Error ? error.name : '';
        if (
          name === 'AI_InvalidToolApprovalError' ||
          name === 'AI_ToolCallNotFoundForApprovalError' ||
          name === 'AI_InvalidPromptError' ||
          name === 'AI_MissingToolResultsError'
        ) {
          captureException(error, { route: '/api/chat', phase: 'tool-approval-resume' });
          return (error as Error).message;
        }
        return 'An error occurred.';
      },
      // Surface token usage to the client on the terminal `finish` chunk. The
      // chat client (chatStore.streamOneTurn) reads `messageMetadata.usage` to
      // drive session token accounting. v6 has no standalone `usage` chunk, so
      // this callback is the supported channel — it fires on `start` and
      // `finish`; only `finish` carries resolved `totalUsage`.
      messageMetadata: ({ part }) => {
        if (part.type === 'finish') {
          return {
            usage: {
              inputTokens: part.totalUsage.inputTokens ?? 0,
              outputTokens: part.totalUsage.outputTokens ?? 0,
            },
          };
        }
        return undefined;
      },
      onFinish: async ({ finishReason }) => {
        // Double billing (PF-8860): a turn the server pauses on an approval
        // has already been charged an upfront `estimatedCost`, and the resume
        // is a SECOND HTTP request that is charged again — so the user pays
        // twice for one logical turn, and pays it for a turn whose destructive
        // call they refused. Refund the resume when every decision in the
        // history was a denial and the resumed turn called nothing new.
        //
        // Not free chat: `deniedApprovalsAreAuthentic` requires each denial to
        // trace back to a correctly signed request THIS server issued, so a
        // refund can only exist where a genuine (already billed) gated turn
        // did. The two refund helpers use different idempotency namespaces and
        // a usageId must be claimed by exactly one, hence the else-if.
        if (finishReason !== 'error' && deniedResume && !resumeProducedToolCalls && usageId) {
          await refundTokenAmount(
            auth.ctx.user.id,
            estimatedCost,
            'chat_denied_approval_resume',
            usageId,
          ).catch((refundErr: unknown) => {
            captureException(refundErr, {
              route: '/api/chat', phase: 'refund_denied_resume', usageId,
            });
          });
        } else if (finishReason === 'error' && usageId) {
          captureException(new Error('Stream finished with error'), {
            route: '/api/chat', model, phase: 'mid-stream',
          });
          await refundTokens(auth.ctx.user.id, usageId).catch((refundErr: unknown) => {
            captureException(refundErr, { route: '/api/chat', phase: 'refund_mid_stream', usageId });
          });
        }
      },
    });
  } catch (err) {
    captureException(err, { route: '/api/chat', model });

    if (usageId) {
      await refundTokens(auth.ctx.user.id, usageId).catch((refundErr: unknown) => {
        captureException(refundErr, { route: '/api/chat', phase: 'refund', usageId });
      });
    }

    // The model provider's text stays server-side: it is already on the
    // Sentry event above, and an upstream body can carry the platform
    // credential or backend identifiers (#9736).
    return redactedJson({ error: 'The assistant could not complete that request. Please try again.' }, { status: 500 });
  }
}

// Egress guard (#9736): every response this route returns leaves through the
// one redaction chokepoint. See `src/lib/security/egressGuard.ts`.
export const POST = withEgressGuard(POST_impl);
