---
description: Where everything lives — engine module map (bridge/core), web stores/hooks/lib, packages/ui, apps/docs, apps/design, and the JS<->Rust communication pattern
paths:
  - "engine/**"
  - "web/**"
  - "packages/**"
  - "apps/**"
  - "mcp-server/**"
---

# Project File Map

## Engine Structure (`engine/src/`)

### `bridge/` — JS Interop (ONLY module that touches `web_sys`/`js_sys`/`wasm_bindgen`)
- `mod.rs` — `#[wasm_bindgen]` exports + `SelectionPlugin::build()` orchestrator (~450 lines). References domain module systems via module paths
- `events.rs` — `emit_event()` + ~20 typed emit functions. Thread-local `RefCell` storage
- `core_systems.rs` — Selection, picking, mode changes, transforms, rename, snap, quality presets, scene graph/history emit
- `material.rs` — Material/light emit, environment, skybox, post-processing, shader apply/sync
- `physics.rs` — 3D + 2D physics, collisions, raycasts, joints, forces, debug toggle
- `audio.rs` — Audio updates/removals/playback, bus CRUD, reverb zones
- `query.rs` — Query request processing (main, terrain, quality, reverb zone, 3D joints, 2D joints). `process_query_requests` is the DEFAULT drain: a `QueryRequest` variant missing from its `remaining` list is dropped before the dedicated system for it can run (PF-1194 — see `rules/gotchas-engine.md` → Engine & Game Loop)
- `animation.rs` — GLTF animation registration, playback, state polling
- `particles.rs` — Particle apply/toggle/removal/preset, Hanabi GPU sync (webgpu)
- `scene_io.rs` — Scene export/load, new scene, GLTF import, texture load, asset placement
- `procedural.rs` — CSG boolean ops, extrude, lathe
- `mesh_ops.rs` — Array entity, combine meshes, prefab instantiation. Array and combine build a new entity from a LIVE source, so both go through `core/component_carry.rs` rather than hand-enumerating what to copy; prefab instantiation deserializes an `EntitySnapshot` and hands it to `entity_factory::spawn_from_snapshot`, so it inherits that path's coverage instead (PF-1193)
- `scripts.rs` — Script updates/removals, input bindings, play tick
- `game.rs` — Game component CRUD, game camera, camera shake, character ground contact (`CHARACTER_GROUNDED_CHANGED`, emitted as transitions only) and character-controller diagnostics. Both emitters are thin wrappers over state machines in `core::character_controller` (`GroundedMirror`, `DiagnosticsMirror`) so they can be tested natively
- `skeleton2d.rs` — 2D skeletal animation: bones, skins, IK, keyframes, auto-weight

### `core/` — Pure Rust, Platform-Agnostic (NO browser deps)

#### `core/commands/` — Command dispatch (split into domain modules)
| File | Purpose |
|------|---------|
| `mod.rs` | `dispatch()` chain, `CommandResponse`, `CommandResult`, shared helpers, and `fn route_domain` — the routing table consulted BEFORE any domain module, so a name it omits is unreachable however correct its arm (`_ => 255` → `Err("Unknown command")`). Its `#[cfg(test)] mod route_domain_parity` compares the router's index against each domain's own `pub fn dispatch` arms, which is the only way to catch a name routed to the WRONG domain (PF-1178 — see `rules/gotchas-engine.md` → Engine & Game Loop) |
| `transform.rs` | Spawn, delete, duplicate, rename, reparent, camera, gizmo, snap, input |
| `material.rs` | Material, light, ambient, environment, post-processing, skybox, shaders |
| `physics.rs` | Physics 3D, joints, physics 2D, forces, raycasts |
| `audio.rs` | Audio, buses, reverb zones |
| `animation.rs` | Animation playback, speed, loop, blend |
| `particles.rs` | Particle system, presets, playback |
| `procedural.rs` | CSG, terrain, extrude, lathe, array, combine, prefab, quality |
| `scene.rs` | Scene export/load, GLTF import, textures, assets, scripts |
| `game.rs` | Game components, game camera |
| `sprites.rs` | Project type, sprites, camera 2D, skeleton 2D |

#### `core/pending/` — Thread-local command queue (split into domain modules)
| File | Purpose |
|------|---------|
| `mod.rs` | `PendingCommands` struct (fields only), `EntityType`, `with_pending` helper, re-exports |
| `transform.rs` | Transform, rename, spawn, delete, duplicate, selection, camera, snap requests |
| `material.rs` | Material, lighting, environment, post-processing, shader, skybox requests |
| `physics.rs` | Physics 3D, 2D, joints, forces, raycasts requests |
| `audio.rs` | Script, audio, bus, reverb zone requests |
| `animation.rs` | Animation, animation clips, skeleton 2D requests |
| `particles.rs` | Particle system requests |
| `procedural.rs` | CSG, terrain, extrude, lathe, array, combine requests |
| `game.rs` | Game component, game camera, input binding requests |
| `sprites.rs` | Sprite, 2D camera, project type requests |
| `scene.rs` | Scene, assets, prefab, quality requests |
| `query.rs` | `QueryRequest` enum |

#### Other core files
| File | Purpose |
|------|---------|
| `csg.rs` | CSG booleans via `csgrs`. `CsgMeshData`, `CsgOperation` enum |
| `terrain.rs` | Procedural terrain. `TerrainData`/`TerrainMeshData`/`TerrainEnabled` |
| `procedural_mesh.rs` | Extrude, lathe, combine. `ProceduralMeshData`/`ProceduralOp` |
| `entity_factory.rs` | Spawn/delete/duplicate with undo. `EntitySnapshot`, `spawn_from_snapshot` |
| `component_carry.rs` | The ONE list of components that travel when an entity is rebuilt from another entity — `AuxComponentData`, `build_aux_index`, `snapshot_entity`, `insert_aux_components`, `insert_base_components`, the `AuxQueries` SystemParam, and `COMBINE_RESULT_EXEMPT` (what a combine RESULT deliberately does not inherit, with a reason each). Three of the four rebuild paths call it: duplicate, array, combine. The fourth (`spawn_from_snapshot`, which serves undo/redo and prefab instantiation) reads the snapshot directly and is pinned by its own `entity_factory_parity_tests.rs` gate instead. Lives in `core/` because `bridge/` is wasm32-only and cannot be unit-tested natively; `component_carry_tests.rs` holds the behavioural tests plus `component_carry_parity`, which fails if a field is added without wiring it into every path — including a cross-check against `EntitySnapshot`, the independent list (PF-1193 — see `rules/gotchas-engine.md` → Engine & Game Loop) |
| `component_carry_tests.rs` | Test modules for `component_carry.rs`. Split out both to keep that file under the 800-line ceiling and because the parity module slices the source by marker strings — a marker written as a literal inside the file it scans is a second occurrence of itself. `include_str!` still resolves against this directory, so it pins the real production source |
| `entity_factory_parity_tests.rs` | `mod snapshot_restore_parity` — the sibling gate for `spawn_from_snapshot`, the one rebuild path that does not go through `component_carry.rs`. Asserts every `EntitySnapshot` field is read back, minus `parent_id` (re-established by the caller's reparent pass). Same marker-collision reason for being a sibling file |
| `json_guard.rs` | Depth + container-count bounds on every `Value` reaching the parser, checked iteratively. Counts containers only, so bulk scalar data (a full-size tilemap) passes. Applied at `commands::dispatch`, `dispatch_batch`, `build_game_component`. Mirrored in TS by `lib/engine/commandPayloadGuard.ts` (PF-1149) |
| `object_state.rs` | `object_state(world, id)`: everything one entity has, for the `get_object_state` query (#10661) |
| `partial_change.rs` | `PartialChange`: merges the fields that a command names into a component; a tagged `{type}` value is replaced whole (#10661) |
| `history.rs` | `UndoableAction` (29 variants), `HistoryStack`, `EntitySnapshot` |
| `entity_id.rs` | `EntityId`, `EntityName`, `EntityVisible` |
| `gizmo.rs` | Transform gizmo. `GizmoTarget` + `group_targets=true` |
| `camera.rs` | `bevy_panorbit_camera`. `yaw`/`pitch`/`radius` |
| `material.rs` | `MaterialData` synced to `StandardMaterial` via `MeshMaterial3d` |
| `lighting.rs` | `LightData` (Point/Directional/Spot) |
| `environment.rs` | `EnvironmentSettings` (ClearColor + `DistanceFog`) |
| `engine_mode.rs` | `EngineMode` (Edit/Play/Paused), `EditorSystemSet`, `PlaySystemSet`, snapshot/restore (3D + 2D physics) |
| `input.rs` | `InputMap`/`InputState`, `InputPreset`, `capture_input` |
| `physics.rs` | `PhysicsData`/`PhysicsEnabled`, `manage_physics_lifecycle` |
| `character_controller.rs` | The player's movement model (PF-1214). `step_character` is a pure function (gravity, terminal velocity, jump gating on the grounded flag, double-jump budget) so it is natively testable; `manage_character_controller_lifecycle` attaches Rapier's `KinematicCharacterController` + `CharacterMotionState` on Edit->Play. It MUST be `.chain()`ed AFTER `manage_physics_lifecycle` — it queries `With<Collider>`, which only the deferred flush at that ordering edge makes visible, and it must insert its kinematic `RigidBody`/`LockedAxes` second. Also owns `diff_grounded`, the changes-only projection the bridge emits as `CHARACTER_GROUNDED_CHANGED`; `vertical_motion_blocked`, the only reader of Rapier's `desired_translation`/`effective_translation` pair, which is what cancels a jump clamped by a ceiling; and `CharacterControllerDiagnostics`, which records the characters skipped for having no collider so that fallback stops being silent. A 2D project, or a 3D character with no collider, keeps `game_components.rs`'s legacy direct-translation path |
| `audio.rs` | `AudioData`/`AudioEnabled` (metadata — playback is JS-side) |
| `scripting.rs` | `ScriptData` (metadata — execution is JS-side Web Worker) |
| `post_processing.rs` | `PostProcessingSettings` (Bloom, ChromAb, ColorGrade, Sharpen) |
| `particles.rs` | `ParticleData`/`ParticleEnabled`, 9 presets |
| `sprite_animation.rs` | Sprite sheet slicing, frame playback, animation state machines. Playback is kept apart from the authored components |
| `finite.rs` | Replaces numbers too large for `f32` when a scene loads, so that the next save does not write `null` |
| `asset_manager.rs` | `AssetRef`, `AssetRegistry`, `TextureHandleMap`, `GltfMemoryDir` (the bytes of models), and `load_model`, the only place that loads a model |
| `asset_import_guard.rs` | What a texture or model payload must be before it is queued: formats, then `gltf_inspect` |
| `gltf_inspect.rs` | Refuses models that would stop Bevy's glTF loader or what runs after it, by a panic, the 4 GB of memory or the 1 MB stack of the web build. Reasons, limits and broken models are in `gltf_cases.json` |
| `gltf_file.rs` | What happens to a model file before that: the size of its JSON, and `image/jpg` corrected to `image/jpeg` |
| `image_inspect.rs` | The size of an image, read from its header before it is decoded |
| `asset_restore.rs` | `restore_asset`: puts the bytes of a stored file back under its id. `decode_texture`, the only place that decodes an image which is not in a model |
| `scene_file.rs` | `SceneName`, `.forge` format serialization |

## Web Structure (`web/src/`)

### Stores
- `editorStore.ts` — Composition root: creates store from domain slices (~134 lines)
- `stores/slices/` — Domain state slices (20 domain slices: selection, sceneGraph, transform, material, lighting, sceneLight, physics, audio, animation, particle, script, game, sprite, history, scene, asset, bridge, editMode, localization, orchestrator + types/index)
- `chatStore.ts` — `rightPanelTab`, chat messages, token balance
- `userStore.ts` — Tier, token balance, permissions (`canUseAI`, `canUseMCP`, `canPublish`)
- `onboardingAttemptStore.ts` — the first-run AI attempt `OnboardingGate` waits on (pending / run seen / dialog seen). A module store, NOT persisted and NOT component state: the gate remounts on a layout breakpoint change or a navigation, and the attempt must survive both, while a reload (which drops the orchestrator run) ends it (#6831)

### Editor Components (`components/editor/`)
One file per panel/inspector — `ls web/src/components/editor/` for the current set.
- `ApprovalGateDialog.tsx` — the inline approval prompt for one pipeline gate, one markup in two layouts (PF-1215, #6831). `ApprovalGateDialog` (the `OrchestratorPanel`): one card with the summary in its own `max-h-[50vh]` keyboard-reachable scroll region (`data-testid="approval-gate-scroll"`), then optional `children` (generic extras; no caller passes any: the panel shows its cost in its own `TokenCostBar` above the gate), then the buttons. For a container that already scrolls (`QuickStartDialog`, inside the `Dialog` body, PR #10294) the gate is split: `ApprovalGateSummary` (the card, unbounded, no buttons) goes in the body, and `ApprovalGateActions` (a `role="group"` named by the gate heading, `data-testid="approval-gate-actions"`: an optional one-line `summary`, then the approve and cancel buttons) goes in the `Dialog`'s `actions` footer, outside the body's scroll. A mid-build gate there is labelled Approve / "Stop build" (rejecting it ends the build) and is the footer's only stop control: `QuickStartDialog` hides its own Stop while any gate is up. Nothing is `sticky` and no scroll padding is involved: an earlier iteration of PR #10294 pinned the row inside the body, which covered content, scrolled the body on every focus, and failed in Firefox. Props: `approveLabel` / `approveVariant` / `cancelLabel` / `cancelVariant` / `cancelRef` / `approveDisabled` / `autoFocus`; a re-enabled Approve takes focus back if the browser dropped it to `<body>` while disabled, unless it is re-enabled as a destructive button (the armed review's "Discard it"); `autoFocus` focuses Approve once per gate (not again when the same gate's variant changes), and Cancel instead when Approve is destructive, so focus is never handed to a destructive answer; while Approve is disabled the focus waits, and is taken when it is enabled unless the user has focused a control of their own meanwhile. Real-browser pin: `e2e/tests/quick-start-plan-review-layout.spec.ts`
- `OrchestratorNotices.tsx` — what both plan surfaces (`OrchestratorPanel`, `QuickStartDialog`) show for an `orchestratorError`: `OrchestratorErrorNotice` (role=alert + the follow-up link from `orchestratorErrorAction`), `errorReportsShortBalance` (only a 402 refusal hides `TokenCostBar`'s balance warning), `DISCARD_CONFIRM_QUESTION` (the armed-Discard question, shown by the quick-start review in its action row) and `DiscardConfirmPrompt` (the panel's armed-Discard line with "Keep plan"). One module so the two surfaces cannot drift (#6831)
- `TokenCostBar.tsx` — a plan's estimated token cost with its breakdown and balance warnings; shared by `OrchestratorPanel` and the quick-start plan review so both show the same numbers. Kept in the app, not `@spawnforge/ui`, because it renders the orchestrator's `TokenEstimate` type (#6831). Also `TokenCostTotal`: the total (and the held upper bound, and a linkless "May exceed your balance") as one short line, which the quick-start plan review shows beside "Build it" through `ApprovalGateActions`' `summary`, in the `Dialog` footer, so the total is in view whenever that button is (PR #10294)
- `quickStartGateOwner.ts` — module-level `useSyncExternalStore` arbiter deciding which of `OrchestratorPanel` / `QuickStartDialog` renders the pending gate (from the shared `ApprovalGateDialog.tsx`) when both are mounted at once. A counted (not boolean) claim/release so two overlapping claimants can't clobber each other — a boolean would flip to "unclaimed" the instant either one released, even while the other still held the gate. Deliberately not a Zustand slice (pure view arbitration) or React context (the panel is mounted by the Dockview panel registry, outside the dialog's tree); deliberately not under `lib/game-creation/` because that subtree is reachable from `app/api/game/decompose/route.ts` and `useSyncExternalStore` there fails `next build` (PF-1215 — see `rules/gotchas.md` → the RSC-boundary entry)

### Onboarding Components (`components/onboarding/`)
- `QuickStartDialog.tsx` — the "Make me a game" modal entry point into the game-creation pipeline (desktop CTA + `MobileToolbar`'s `Sparkles` icon-only trigger on compact widths). Opens `OrchestratorPanel` before starting a run and claims `quickStartGateOwner` so the two don't both render the same gate (the panel's `ApprovalGateDialog`, the dialog's `ApprovalGateSummary` + `ApprovalGateActions`, all from `ApprovalGateDialog.tsx`) (PF-1215). "Plan my game" only designs (`startQuickStart` stops at `awaiting_approval`); a plan review then shows the plan and its cost, and only its "Build it" calls `runPipelineFromPlan`, which is where the build's tokens are reserved (the reserve POST carries no abort signal: an aborted fetch discards the reply while the server still deducts). "Close" keeps the plan (reopening returns to the review); "Discard plan" arms, and the action row in the `Dialog` footer then asks "Discard this plan?" with "Discard it" where Build it was and "Keep plan" where Discard plan was (that button keeps focus, put there explicitly on arming, so a second press backs out; "Discard it" stays live while a Build it is in flight, and cancels it) (`hooks/useDiscardConfirm.ts`, shared with `OrchestratorPanel`; the arm is keyed on the plan and cleared on leaving the review, on closing the dialog (`awaiting` is `open && planGate !== null`), and on Build); a build refused before any step ran (reservation declined, or no engine) returns the plan to `awaiting_approval` with the reason in `orchestratorError`, which the review shows through `OrchestratorNotices.tsx` (scrolled into view once the refusal settles, and again on reopen; a Build it still in flight survives a reopen for that same plan only, so it stays disabled, says the build is starting and has focus on the status line; a different plan is never held by it) (the one error-to-link mapping both surfaces render: "Buy tokens" for a short balance, "Check balance" for an unconfirmed reservation) and which survives closing the dialog and in-app navigation but not a full page load such as Stripe checkout (#10270); only the route's documented pre-deduction refusals (400/401/402/403/422/429, each mapped to a readable sentence in `refusalMessage`) count as 'nothing spent'; a reservation whose outcome is unknown (no reply, any 5xx including 503 `SERVICE_DEGRADED`, any other status, unreadable 2xx) is reported to Sentry and goes to 'failed' with `RESERVATION_UNCONFIRMED_MESSAGE` instead, because the hold may already have been taken; every run clears `orchestratorError` when it starts (#6831)
- `OnboardingGate.tsx` — decides which first-run surface a user sees (wizard / welcome modal / nothing), rendered by `EditorLayout` at both layout sites with the dialog's `quickStartOpen`. It is the ONLY writer of the onboarding-completed flag: `OnboardingWizard` must never call `completeOnboarding()` itself. The wizard's AI path completes onboarding only when the run it started reaches `completed`; a failed, cancelled or abandoned attempt brings the wizard back. The attempt is tracked in `stores/onboardingAttemptStore.ts` (#6831)

### Layout Components (`components/layout/`)
- `ViewportLock.tsx` — `h-dvh overflow-hidden` wrapper applied by `app/editor/layout.tsx` and `app/dev/layout.tsx`. The editor's full-viewport scroll lock lives here, scoped to those route segments; it must NEVER move back to a global `html`/`body` rule (PF-1017 — see `rules/gotchas-web.md` → UI & Frontend)

### Marketing Components (`components/marketing/`)
- `LandingPage.tsx` — the `/` landing page body (`'use cache'` + `cacheLife('days')`), rendered by `app/page.tsx`

### Key Hooks
- `useEngine.ts` — WASM loading singleton (WebGPU detect, fallback)
- `useEngineEvents.ts` — Event delegation hub (~85 lines), delegates to `hooks/events/` domain handlers
- `hooks/events/` — Domain event handlers (10 files: transform, material, physics, audio, animation, game, sprite, particle, editMode, performance + index/types)
- `useResponsiveLayout.ts` — Layout mode from viewport breakpoints (compact/condensed/full)
- `useViewport.ts` — Canvas dimensions, DPR, breakpoint detection
- `useVirtualList.ts` — Lightweight virtual scrolling hook

### Libraries (`lib/`)
- `chat/executor.ts` — Handler registry dispatcher, delegates to `chat/handlers/` (all handlers fully migrated)
- `chat/handlers/` — 29 domain tool handler files (transform, material, entity, physics, audio, audioEntity, animation, sprite, shader, scene, script, query, export, asset, compound, generation, gameplay, economy, dialogue, cutscene, localization, idea, world, uiBuilder, pixelArt, editMode, performance, security, leaderboard + types/helpers)
- `chat/context.ts` — Scene context for AI
- `cutscene/` — rAF playback. `player.ts` builds one command per keyframe and dispatches it; `dispatch.ts` is the routing seam that sends browser-only commands (`start_dialogue` → `dialogueStore`) to their real handler instead of the engine, injected at the `play_cutscene` call site. `__tests__/dispatch.test.ts` pins that every command a track can emit is routed by something (PF-1140 — see `rules/gotchas-engine.md` → Engine & Game Loop)
- `game/gameCameraPayload.ts` — The ONLY place the authoring camera vocabulary (`followDistance`, `followHeight`, …) and the engine's flat wire vocabulary (`offset`, `damping`, `eyeHeight`, …) meet. Owns both directions (`buildSetGameCameraPayload` / `parseGameCameraWire`) plus `ENGINE_CAMERA_DEFAULTS`, the mirror of `GameCameraMode::from_flat`'s per-variant defaults (pinned against the Rust source by its test — PF-1126). Imports from `@/stores/slices/types` must stay `import type`: this module is reachable from an API route, and a value-import of `@/stores/` breaks `next build` (see `rules/gotchas-build-ci.md` → the RSC-boundary entry)
- `game-creation/` — The idea→GDD→playable-scene pipeline. `pipelineRunner.ts` walks a plan; `executors/` holds one module per step (`sceneCreateExecutor`, `cameraSetupExecutor`, `autoPolishExecutor`, `verifyExecutor`, …) reached through a barrel that an API route imports, so NOTHING here may take a value import on `@/stores` or `@/hooks/useEngine` (`__tests__/serverSafeImports.test.ts` scans for it — see `rules/gotchas-build-ci.md` → the RSC-boundary entry). Six shared modules exist because the same logic was written more than once and the copies drifted; the seventh bullet below is not one of them but the `physics_enable` step itself, listed alongside them because it is the consumer that forced `entityShape.ts` and `physicsRoles.ts` out of executor-local scope:
  - `cameraResolution.ts` — `normalizeCameraMode` (GDD spellings → engine modes, project-type-aware fallback), `cameraModeNeedsTarget` (the five modes that are INERT without a target entity — the engine wraps their arms in `if let Some(target_t)`), `looksLikeCameraName` (the one heuristic `camera_setup`, `auto_polish` and `verify_all_scenes` all use, so verification cannot disagree with discovery), `filterCameraNumerics` + `classifyCameraConfigKeys` (GDD config → engine params, reporting rather than silently dropping what has no mapping — an unrecognized key, a value the engine cannot take, a field the camera mode makes no use of, and a duplicate spelling each get their own reason, so a translator bug and a typo are distinguishable). Both take the resolved mode: a `smoothing`/`followSmoothing` on a mode `MODE_READS_DAMPING` marks `false` (First Person, Orbital, Fixed) is dropped and reported under `unusedByMode`, judged before the value. `GDD_CONFIG_KEY_ALIASES` carries a per-entry `convert` and GDD-unit `domain`: `smoothing` -> `followSmoothing` is converted at a 60fps reference frame (`convertGddSmoothingToDamping`, `damping = smoothing * 60`; the per-frame-fraction unit is inferred from the fixtures, not pinned by the producer), and a `smoothing` of 0 or above 1 is refused before conversion so the engine default stands (PF-1134). Range policy lives in `CAMERA_VALUE_POLICIES` and is applied through the narrowing `isSendableCameraValue`, never a post-check `as number` — PF-1166, whose sign policy the engine now HARD-REJECTS, so a refused value would otherwise take the whole full-replace `set_game_camera` command with it
  - `stepWarnings.ts` — `collectStepWarnings`, which is why a partially-applied step is visible at all: an executor's `warning`/`warnings` output used to be computed and then discarded by `onStepComplete`, so a step that half-worked still got a green tick and nothing else (PF-1125)
  - `entityShape.ts` — `resolveEntityShape` (role + `primitive:<shape>` appearance + project type → the `spawn_entity` entityType), `SPAWNABLE_SHAPES`, `ROLE_TO_ENTITY_TYPE`, and `COLLIDER_FOR_SHAPE`, the mesh→collider pairing. It is shared rather than private to `entitySetupExecutor` because `physics_enable` has to derive a collider from the SAME answer the spawn used — two copies drift into a capsule player floating inside a cuboid collider (PF-1213)
  - `physicsRoles.ts` — `physicsProfileForRole`, the table deciding what physical body each spawned role gets. Two engine facts are encoded there and neither is visible from the field names: Rapier's default `ActiveCollisionTypes` omits KINEMATIC↔FIXED and FIXED↔FIXED, so **every pair must have a dynamic side and the player is `dynamic`**; and a pickup must be a `Sensor` or contact punts the collectible across the level. `undefined` for an unknown role is deliberate — the caller skips it loudly rather than granting a silent cuboid (PF-1213)
  - `worldGeometry.ts` — `buildWorldGeometry` (GDD world type + config → the ground, platform and wall descriptors `world_build` spawns, with `MAX_PLATFORMS` / `MAX_WORLD_DESCRIPTORS` bounding what one plan can ask for) and `buildDefaultGroundDescriptor(projectType)`, the floor `auto_polish`'s repair drops into a scene that has none. The repair used to size its own slab, which left a visible seam against an authored floor; sharing one descriptor landed with the helper and its `autoPolishExecutor` call site in PF-1224 (#9353). PF-1226 added only the pin — its test compares `buildDefaultGroundDescriptor` against `buildWorldGeometry`'s first descriptor for a default-size world of each project type, so the two can no longer drift apart in silence
  - `briefSchema.ts` — the ONE versioned brief contract for manual and AI briefs (#10174): `zBriefContent` (the provider-facing structured-output shape, moved out of `decomposer.ts` field for field — `__tests__/decomposerProviderSchema.test.ts` snapshots the JSON schema the provider derives from it, so a change here is a deliberate change to what the model is told), `zGameBrief` (the editable brief: `id`/`description`/`projectType`, `briefVersion`, optional brief-local item ids that #9806 consumes as requirement ids, `openDecisions`, and `BRIEF_LIMITS` caps that admit a 100-system design), `checkBriefInvariants` (the cross-field checks JSON Schema cannot express, run by BOTH `validateBrief` and the decomposer's `zBriefOutput` refinement so the two paths cannot disagree about what a rule IS — but the AI path retries only on the build-blocking subset, `BUILD_BLOCKING_BRIEF_ISSUE_CODES`: movement without a player, a `dependsOn` cycle, a duplicate scene name; a dangling transition, an `entityRef` naming no entity and a progression system in a goal-free mode are reported to the editor and accepted by the decomposer; a duplicate item id, `DUPLICATE_ITEM_ID`, is brief-only — the provider shape carries no ids, so `checkItemIds` runs in `validateBrief` alone), and `validateBrief` (`{ brief | null, issues }`, never throws; `brief` stays non-null when only cross-field checks failed, because an editor has to hold a brief while the person fixes it). Issue codes are a closed runtime list (`BRIEF_ISSUE_CODES`), never renamed. Every object in `zGameBrief` is STRICT (root, systems, scenes, entities, transitions, asset needs, feel directive, open decisions): an unknown key is a `SCHEMA` issue on the key's own path, never a silent drop — applied on the brief's `.extend().strict()` copies and strict copies of the leaves it reuses whole, so the shared leaves (and the provider snapshot) are untouched and the AI path still strips provider noise instead of retrying on it. `COMPLETION_MODE_CONFLICT` fires only when `progressionPlansWinCondition` (below) says progression would plan the goal
  - `systems/progressionPrecondition.ts` — `progressionPlansWinCondition(entities)`, the ONE precondition under which `systems/progression.ts` plans a win condition (a non-empty world), called by that planner and by `briefSchema.ts` before it reports a goal-free brief's progression system as `COMPLETION_MODE_CONFLICT`, so the editor's warning cannot fire for a brief the build would never give a goal. Its own side-effect-free module rather than an export of `progression.ts`: that file registers itself on load and `__tests__/systemRegistry.test.ts` pins the registration order, so the validator importing it would register progression first
  - `systemDependencies.ts` — `findSystemDependencyCycle`, the one `dependsOn` cycle detector (#10174). `buildPlan`'s `topoSortSystems` throws on what it reports and `validateBrief` reports it as `DEPENDENCY_CYCLE` on the closing `dependsOn` entry; it was factored out of the plan builder's inline walk rather than copied, so the two verdicts are the same function. Category nodes, every system's edges, undeclared categories ignored
  - `executors/engineDispatch.ts` — `engineEntityId` (mirrors the engine's `is_valid_override_id`; a rejected id is silently replaced by a random UUID, so every later step bound to the planned id resolves to nothing), `waitForEngineFrame`, and `sendCommands`. `waitForEngineFrame` is load-bearing, not defensive: Bevy flushes `Commands` only at an EXPLICIT ordering edge, and the 3D `apply_physics_updates` / `apply_physics_toggles` pair is registered updates-first and unchained — a `toggle_physics` and its `update_physics` patch in the same frame lose the patch with nothing but a `tracing::warn!`
  - `executors/physicsEnableExecutor.ts` — the `physics_enable` step (PF-1213). Nothing in the pipeline had ever dispatched `toggle_physics`, so no spawned entity carried `PhysicsEnabled`, no Rapier collider existed, `runtime.active_collisions` stayed empty and collectible pickup / score / `game_win` were unreachable in every generated game. Planned twice — `planBuilder` Phase 2.5 over the blueprint cast, and a second step from `systems/world.ts` for geometry ids that exist only there — and always BEFORE `physics_profile`, `character_setup`, `game_component`, `verify_all_scenes` and Play
- `physics/physics2dPayload.ts` — The ONLY place the browser and engine 2D physics vocabularies meet, in both directions (`buildSetPhysics2dPayload` / `buildUpdatePhysics2dPayload` / `parsePhysics2dWire`). Payloads are built key-by-key from an allowlist rather than spread-and-annotated — `{ ...input } satisfies T` is inert, because excess-property checking never applies to spread properties. The allowlist itself IS annotated, and load-bearingly so: it is an object carrying `satisfies Record<keyof Physics2dData, true>`, which is the only thing proving the TS field list complete (exported as `PHYSICS2D_PATCH_KEYS`; the object behind it is module-private). Also owns `defaultPhysics2dData()` and both enum variant tables, pinned against `engine/src/core/physics_2d.rs` textually by its test (PF-1167). `physics/updatePhysicsPayload.ts` is the 3D counterpart
- `engine/commandPayloadGuard.ts` — Depth + container-count bounds enforced at all three dispatch chokepoints (`editorStore`'s dispatcher wrappers, `useEngine.sendCommand`/`sendCommandBatch`, and `useScriptRunner.dispatchCommand`, the one that carries user-script payloads), the last points where a payload is still a JS object. The engine's own guard cannot cover the wasm path: `serde_wasm_bindgen` builds the `Value` recursively before any Rust runs. Numbers are pinned against `engine/src/core/json_guard.rs` by its test, and `__tests__/dispatchChokepoints.test.ts` fails if a fourth path into `handle_command` appears unaccounted for (PF-1149). Must stay free of `@/stores` / `@/hooks` value-imports
- `scripting/` — Web Worker sandbox, forge.* API types, templates. `groundedRegistry.ts` mirrors kinematic ground contact from `CHARACTER_GROUNDED_CHANGED` (a `Map`, because the entity id comes off the engine wire) and backs the synchronous `forge.physics.isGrounded`; `useScriptRunner` ships the snapshot on `init` and every `tick`. NB `forgeTypes.ts` is ONE template literal — a backtick in a doc comment terminates it (PF-1214)
- `audio/` — Web Audio API manager (spatial, per-entity nodes)
- `export/` — Export pipeline (scriptBundler, assetPackager, gameTemplate)
- `projects/` — Cloud project CRUD, tier-based limits. `deleteProject` also deletes the project's files and published games
- `projectAssets/` — Server side of the files stored with a project (#10565): `store.ts` (upload, list, release; the rules that keep rows and objects in step) and `inspect.ts` (checks on the bytes). Limits: `config/projectAssets.ts`; on/off switch: `config/projectAssetStorage.ts`
- `assets/projectAssets.ts` — Editor side: `importProjectFile` makes the asset id, imports, and stores the file; also restores files on open and says what is not stored. `ProjectFilesStatus.tsx` shows it
- `auth/` — Clerk helpers, user DB sync
- `tokens/` — Token balance/deduction
- `keys/` — BYOK key resolution, AES-256-GCM encryption
- `db/` — Drizzle + Neon client, DB schema
- `monitoring/` — Sentry wiring shared by all three runtime configs. `sentryConfig.ts` owns the scrubbers (`scrubSentryEvent` / `scrubSentryLog` / `scrubSentryMetric` / `scrubSentrySpan` — four independent pipelines, all four must stay wired) plus fingerprinting; `sentry-server.ts` owns `sentryLogger`; `generationMetrics.ts` owns the `/api/generate/*` business metrics and the `GENERATION_OUTCOMES` vocabulary (PF-1053 — values must dodge Sentry's server-side value scrubber)

### MCP Server (`mcp-server/`)
- `manifest/commands.json` — 383 commands across 41 categories (measured: `bash .claude/tools/validate-mcp.sh sync`)
- `src/manifest.test.ts` — Schema validation (update `EXPECTED_CATEGORIES` in this file when adding/removing a category)
- `src/docs/` — Doc loader, BM25 search, MCP resource/tool registration

## Design System (`packages/ui/`)

Published as `@spawnforge/ui`. The one allowed cross-package import in `next.config.ts` (`transpilePackages`).

### `packages/ui/src/tokens/` — Design tokens (single source of truth)
One file per axis (`colors`, `spacing`, `radius`, `typography`, `z-index`, `themes`), re-exported by `index.ts`.
Themes are `ember`, `ice`, `leaf`, `rust`, `mech`, `light`, `dark`. `theme.css` publishes every token as a CSS
custom property and is `@import`ed by `web/src/app/globals.css` — so an `html`/`body` rule added there is global
(PF-1017). Never hardcode a value these files own.

### `packages/ui/src/primitives/` — Unstyled base components
Headless building blocks, one directory each with co-located `__tests__/`. Check here before writing any bespoke
control — a new one-off that duplicates a primitive is a UX review failure.

### `packages/ui/src/effects/` — Theme ambient visual effects
- `ThemeAmbient.tsx` — Effect router: reads `data-sf-theme` + `data-sf-effects` from `document.documentElement` via `MutationObserver`, lazily renders the matching effect component. Dark theme → no effect. Must be imported with `next/dynamic({ ssr: false })`.
- One component per theme (`EmberGlow`, `IceFrost`, …), sharing keyframes in `effects.css`

### `packages/ui/src/hooks/`, `utils/`, `composites/`
`useTheme` (reads/writes `data-sf-theme` on `documentElement`), `useDialogA11y` (focus trap + aria; initial focus
skips elements marked `data-sf-scroll-region` (`SCROLL_REGION_ATTR`, e.g. `Dialog`'s overflowing body) in favour of
the first real control, falling back to the region only when nothing else is focusable; in a real browser the region
usually becomes focusable only after that first frame, so `Dialog` itself moves focus from its container into the
region when the region appears, and scrolls a keyboard-focused (`:focus-visible`) descendant of its body into view
(`block: "nearest"`), which WebKit did not reliably do for a Tab-focused link), `useScrollLock(locked)`
(public; a ref-counted page-scroll lock on `documentElement`, never `body`, that pads the root by the scrollbar width
so in-flow content does not shift; right-anchored `position: fixed` chrome is not compensated), `cn()`
(`clsx` + `tailwind-merge`). `composites/index.ts` is the package's public surface; `internal.ts` is not exported.

## Documentation Site (`apps/docs/`)

Fumadocs-based docs site for the SpawnForge platform API and MCP command reference. Clerk-gated (auth required). Deployed to `docs.spawnforge.ai` via CD pipeline (`deploy-docs` job). Vercel project: `spawnforge-docs`, `rootDirectory: apps/docs`.

### `apps/docs/` — Root files
- `proxy.ts` — Clerk auth gate. Wraps `clerkMiddleware` defensively — if Clerk throws, requests pass through. Without `CLERK_SECRET_KEY`, all access is allowed (dev/CI).
- `app/layout.tsx` — Root layout with `ClerkProvider`, `force-dynamic` export. Stamps the deployed commit into every page as `<meta name="spawnforge-docs-commit">` via `metadata.other` (from `lib/commit.ts`) so the post-deploy gate can prove the alias serves THIS build
- `app/sign-in/[[...sign-in]]/page.tsx` — Clerk `<SignIn>` component. MUST have `'use client'` directive.

### `apps/docs/components/` — Docs-site React components
- `CommandFilter.tsx` — Accessible faceted filter for the MCP command index. Accepts `categories`, `scopes`, `totalCommands`, optional `visibleCount` + `onFilterChange`. Uses `role="group"`, native checkboxes, and `aria-live="polite"` status region.
- `CapabilityMatrixDocument.tsx` — Server-renderable renderer for the capability matrix (#9720): the document's `#` is the page h1, `##` sections are h2 (no skipped level), status cells become `data-status` badges, `<th scope="col">` on every data table. Styled inline like `app/mcp/[category]/page.tsx`; no markdown dependency.

### `apps/docs/lib/` — Shared docs-site utilities
- `commands.ts` — The MCP manifest loader. **Imports `../data/commands.json` statically** (`import manifest from '../data/commands.json'`) so Next.js output file tracing ships the file into the serverless function (#9718). There is no `MANIFEST_PATH` here and no runtime `fs` read: two earlier loaders built a path at runtime — one above the deploy root (PF-1019), one at the in-root copy (#9065) — and both 500'd on Vercel because tracing only follows module edges, while every local test passed. **Never replace the import with a path built at runtime.** A missing file is a `next build` failure, not a request-time throw. Exports the pure `summarizeManifest(manifest)` → `{ categories, scopes, publicCount }` (public commands only; scope prefixes via `/^([a-z_]+)_/`) and `commandsInCategory(manifest, category)` (sorted by name), the page-facing wrappers `readCommandsManifest()` / `readCommandsByCategory(category)` over the shipped file, and `toParameterList(cmd)` (JSON Schema `parameters` → display rows, required first). Pinned by `lib/__tests__/commandsManifestArtifact.test.ts` (real file, no mocked `fs`, asserts the import shape and that the wrappers equal the pure functions on it); logic on fixtures in `lib/__tests__/commands.test.ts`. The deployed page is verified by `scripts/post-deploy-docs-check.sh` in `cd.yml` (`deploy-docs`), which also asserts the page's commit stamp.
- `commit.ts` — `DOCS_COMMIT_META_NAME` (`spawnforge-docs-commit`) and `commitStampOf(env)`: `VERCEL_GIT_COMMIT_SHA` when it is a git SHA, `'unknown'` otherwise (never echoes a non-SHA into the page). `scripts/__tests__/post-deploy-docs-check.test.sh` parses the `export const` line and fails if the gate script greps a different name.
- `capabilityMatrix.ts` — Parser for the markdown subset `docs/capability-matrix.md` is written in (headings, quotes, lists, pipe tables; inline code/bold/links/`#1234`) plus `readCapabilityMatrix()`, which parses the **statically imported** `data/capability-matrix.json`. A static import is the ONLY loader shape that survives Next.js output file tracing under the `force-dynamic` layout — a runtime `readFileSync` of an in-root file is what 500'd `/mcp` (#9718). `lib/__tests__/capabilityMatrixArtifact.test.ts` pins the import shape and exercises the real copy.

### `apps/docs/data/` — In-root copies of repo-root artifacts (the deploy root cannot see above `apps/docs/`)
- `commands.json` — copy of `mcp-server/manifest/commands.json` (guarded by `check-manifest-sync.ts`)
- `capability-matrix.json` — `{ source, lines[] }` generated from `docs/capability-matrix.md` by `scripts/sync-capability-matrix.ts` (`npm run sync:capability-matrix` at the repo root). Never hand-edit; the web gate (`web/src/lib/config/__tests__/capabilityMatrix.test.ts`) and the docs gate both fail on a stale copy.

### `apps/docs/scripts/` — Build-time Node scripts
- `check-manifest-sync.ts` — Asserts the canonical `mcp-server/manifest/commands.json` matches BOTH copies: `web/src/data/commands.json` and `apps/docs/data/commands.json`. THREE manifest copies exist; adding a fourth without registering it here is how the docs copy silently drifted (PF-1019). Its CLI also runs `checkMatrixCopyOnDisk()` so a stale `data/capability-matrix.json` is red in the docs gate.
- `sync-capability-matrix.ts` — Writes (or with `--check`, verifies) `data/capability-matrix.json` from `docs/capability-matrix.md`; pure `toMatrixCopy` / `checkMatrixCopy` are what the gate and the test share
- `ci-gate-check.ts` — CI gate: fails if public command count drops below threshold
- `generate-mcp-docs.ts` — Generates MDX pages from the MCP command manifest, read by PATH (`MANIFEST_PATH`, set to `./data/commands.json` in `apps/docs/vercel.json`'s `buildCommand`). A script, not traced code, so a path read is correct HERE and wrong in `lib/commands.ts`. An unreadable manifest is `fatal` and exits 1 so the build cannot go green with zero pages
- `__tests__/` — Vitest unit tests for each script (environment: node)

### `apps/docs/app/__tests__/` — Root-layout tests
- `layout-commit-stamp.test.ts` — Pins that `app/layout.tsx` renders `VERCEL_GIT_COMMIT_SHA` under `DOCS_COMMIT_META_NAME` (and `'unknown'` when it is absent), by re-importing the layout under a stubbed env. The deploy gate greps that tag on the live site, so a layout that stopped reading the variable would fail only at CD.

**vitest config:** `apps/docs/vitest.config.ts` — ONE broad include glob, `**/*.{test,spec}.{ts,tsx}` (excluding `.next/` and Playwright's `e2e/`), not a per-directory enumeration: a directory-scoped list silently never collects a test at a path it does not name, and the author gets a green run for a test that never executed (PF-9453). `lib/__tests__/testCollection.test.ts` fails if the glob stops matching every test file in the tree. Default `environment: 'node'`; `environmentMatchGlobs` was removed in vitest 4, so DOM tests declare `// @vitest-environment jsdom` inline. `coverage.enabled: true` is set in the config because ci.yml's Docs Internal Gate runs a bare `npx vitest run` — a threshold only checked behind a `--coverage` flag nobody passes is not a gate.

## Design Workbench (`apps/design/`)

Storybook-based catalogue for `@spawnforge/ui` components and effects. Uses Vite (not Next.js) — bundled with `@vitejs/plugin-react`.

### `apps/design/` — Root files
- `vite.config.ts` — Vite config for the design workbench (added `@vitejs/plugin-react`)
- `scripts/sync-vendored-ui.sh` — Copies built `@spawnforge/ui` output into `apps/design/vendored/` for Storybook consumption without a monorepo build step

### `apps/design/stories/` — one story per effect and per primitive

## Communication Pattern

**JS -> Rust:** `editorStore` slice action -> `dispatchCommand()` -> `handle_command()` -> `commands::dispatch()` chain -> domain `dispatch()` -> `pending/` queue -> Bevy drains next frame

**Rust -> JS:** Bevy system -> `emit_event()` -> JS callback -> `useEngineEvents` -> domain event handler -> Zustand `set()` -> React re-render

**Audio/Scripts:** Rust stores metadata (`AudioData`, `ScriptData`) as ECS components. JS handles execution (Web Worker for scripts, Web Audio API for audio)

**Particles:** `ParticleData`/`ParticleEnabled` always compiled. WebGPU: `bevy_hanabi` GPU rendering. WebGL2: data stored, not rendered
