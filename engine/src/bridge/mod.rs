//! Bridge layer - all JavaScript interop lives here.
//!
//! This module is the ONLY place where web_sys, js_sys, and wasm_bindgen
//! should be used. It translates between JS and the pure Rust core.
//!
//! # Tests in here never RUN in CI — they are only type-checked
//!
//! `lib.rs` declares this module `#[cfg(target_arch = "wasm32")]`, and
//! wasm32-unknown-unknown has no test harness, so the native
//! `cargo test --lib` job cannot see a single `#[cfg(test)]` block below this
//! line. Quality Gates' "Type-check WASM-only test code" step
//! (`cargo check --target wasm32-unknown-unknown --all-targets`) is the only
//! thing that compiles them; without it a stale bridge test lands green and
//! breaks `cargo check` for everyone locally. Assertions here are documentation
//! that the compiler keeps honest, not a suite that gates a merge — put a claim
//! you need CI to actually execute in `core/`, which the native job does run.

pub mod events;
/// Drain for the cross-domain component re-report queue the history arms
/// fill. Always-active: undo and redo are editor actions, but the drain itself
/// is a plain queue-to-event mapping and registering it inside the editor-only
/// block would make its ordering constraint disappear in `runtime` builds.
mod component_resync;
mod core_systems;
mod material;
mod performance;
mod observability_bridge;
mod physics;
mod audio;
mod query;
mod animation;
mod particles;
mod scene_io;
mod render_errors;
// Editor-only modules. Every item in each of these three files is reachable
// only from the `#[cfg(not(feature = "runtime"))]` block in
// `SelectionPlugin::build()` below, so the whole module is gated rather than
// each item: `procedural` and `mesh_ops` each hold a `#[wasm_bindgen] extern`
// console-log shim that only their (editor-only) systems call, and gating
// item-by-item would leave that shim behind as a fresh dead-code warning.
#[cfg(not(feature = "runtime"))]
mod procedural;
#[cfg(not(feature = "runtime"))]
mod mesh_ops;
mod scripts;
mod game;
mod skeleton2d;
mod sprite;
#[cfg(not(feature = "runtime"))]
mod edit_mode;

use bevy::prelude::*;
use bevy::window::{PresentMode, Window, WindowPlugin};
use serde::Serialize;
use std::cell::RefCell;
use wasm_bindgen::prelude::*;
use crate::core::{
    self,
    animation::AnimationPlugin,
    asset_manager::{AssetRegistry, TextureHandleMap},
    audio::AudioBusConfig,
    camera::CameraControlPlugin,
    commands::CommandResponse,
    engine_mode::{EngineMode, PlaySystemSet, SceneSnapshot},
    entity_factory,
    environment::{EnvironmentPlugin, SkyboxHandles},
    history::HistoryStack,
    input::InputPlugin,
    lighting::LightingPlugin,
    material::MaterialPlugin,
    observability::ObservabilityPlugin,
    pending_commands::PendingCommands,
    physics::PhysicsPlugin,
    physics_2d_sim::Physics2dPlugin,
    simulation_clock::SimulationClockPlugin,
    animation_clip::AnimationClipPlugin,
    post_processing::PostProcessingPlugin,
    quality::QualitySettings,
    render_errors::RenderErrorReportingPlugin,
    scene,
    scene_file::SceneName,
    scene_graph::{self, SceneGraphCache},
    selection::{Selection, SelectionChangedEvent},
    shader_effects::ShaderEffectsPlugin,
    custom_wgsl::CustomWgslPlugin,
};

// NOT editor-only: `apply_reverb_zone_commands` is registered in the
// always-active block, so this import cannot ride the `runtime`-gated group
// below. The set carries ordering only, never a run condition.
use crate::core::engine_mode::{AnimationStepSet, ComponentResyncSet, ModeFollowSet, ModeRestoreSet, Physics2dWriteSet, PlayCommandSet, ResyncDrainSet, in_play_mode};

// Editor-only imports
#[cfg(not(feature = "runtime"))]
use crate::core::{
    engine_mode::{EditorSystemSet, EditorApplySet, EditorEmitSet, in_edit_mode},
    gizmo::ForgeGizmoPlugin,
    snap::SnapPlugin,
};

#[cfg(not(feature = "runtime"))]
use core_systems::PickBuffer;

// Thread-local callback storage for init events (WASM is single-threaded)
thread_local! {
    static INIT_CALLBACK: RefCell<Option<js_sys::Function>> = const { RefCell::new(None) };
}

/// Set the callback function for initialization events.
/// Call this before init_engine to receive lifecycle events.
#[wasm_bindgen]
pub fn set_init_callback(callback: js_sys::Function) {
    INIT_CALLBACK.with(|cb| {
        *cb.borrow_mut() = Some(callback);
    });
    log("Init callback registered");
}

/// Emit an initialization event to JavaScript.
/// This is called internally during engine startup.
pub fn emit_init_event(phase: &str, message: Option<&str>, error: Option<&str>) {
    // Log to console
    if let Some(err) = error {
        log(&format!("[Init] {} - ERROR: {}", phase, err));
    } else if let Some(msg) = message {
        log(&format!("[Init] {} - {}", phase, msg));
    } else {
        log(&format!("[Init] {}", phase));
    }

    // Call JS callback if registered
    INIT_CALLBACK.with(|cb| {
        if let Some(callback) = cb.borrow().as_ref() {
            let this = JsValue::NULL;
            let phase_js = JsValue::from_str(phase);
            let message_js = message.map(JsValue::from_str).unwrap_or(JsValue::UNDEFINED);
            let error_js = error.map(JsValue::from_str).unwrap_or(JsValue::UNDEFINED);

            let _ = callback.call3(&this, &phase_js, &message_js, &error_js);
        }
    });
}

/// Validate that a canvas ID contains only safe characters for use in a CSS selector.
/// Allowed: ASCII alphanumeric, hyphen, underscore.
fn validate_canvas_id(canvas_id: &str) -> bool {
    !canvas_id.is_empty()
        && canvas_id.len() <= 128
        && canvas_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Initialize the Forge engine and attach to a canvas element.
/// This function is idempotent - subsequent calls are no-ops.
#[wasm_bindgen]
pub fn init_engine(canvas_id: &str) -> Result<(), JsValue> {
    // Set panic hook for better error messages in browser console
    console_error_panic_hook::set_once();

    // Validate canvas_id before embedding in a CSS selector to prevent injection.
    if !validate_canvas_id(canvas_id) {
        return Err(JsValue::from_str(&format!(
            "Invalid canvas_id '{}': must contain only alphanumeric characters, hyphens, or underscores",
            canvas_id
        )));
    }

    // Singleton check - only initialize once
    if core::Engine::is_initialized() {
        log("Forge Engine already initialized, skipping.");
        return Ok(());
    }

    emit_init_event("engine_starting", Some(&format!("Initializing on canvas: {}", canvas_id)), None);

    // Mark as initialized before starting Bevy (run() doesn't return on WASM)
    core::Engine::mark_initialized();

    let canvas_selector = format!("#{}", canvas_id);

    emit_init_event("bevy_plugins", Some("Registering DefaultPlugins..."), None);

    // Create shared in-memory directory for glTF assets.
    // This Dir is Arc-based internally, so cloning is cheap.
    let gltf_memory_dir = bevy::asset::io::memory::Dir::default();
    let reader_dir = gltf_memory_dir.clone();

    let mut app = App::new();
    // A debug build keeps Bevy's default, which ends the engine and so shows the fault.
    #[cfg(not(debug_assertions))]
    app.set_error_handler(core::command_errors::keep_running_without_the_object);

    // Register "memory" asset source BEFORE DefaultPlugins (which includes AssetPlugin).
    // This allows loading glTF assets from decoded in-memory bytes via "memory://path.glb".
    app.register_asset_source(
        "memory",
        bevy::asset::io::AssetSourceBuilder::new(move || {
                Box::new(bevy::asset::io::memory::MemoryAssetReader {
                    root: reader_dir.clone(),
                })
            }),
    );

    app.add_plugins(
            DefaultPlugins
                .set(WindowPlugin {
                    primary_window: Some(Window {
                        canvas: Some(canvas_selector.into()),
                        fit_canvas_to_parent: true,
                        prevent_default_event_handling: false,
                        present_mode: PresentMode::AutoNoVsync,
                        ..default()
                    }),
                    ..default()
                })
                .set(bevy::log::LogPlugin {
                    level: bevy::log::Level::WARN,
                    filter: "wgpu=error,naga=error,bevy_render=warn,bevy_ecs=warn".to_string(),
                    ..default()
                }),
        );

    // Replace Bevy 0.19's default RenderErrorHandler, which quits the app on
    // ANY wgpu error and leaves the editor frozen with no explanation. Ours
    // never quits; it skips a one-off error or stops rendering, and reports
    // either to the editor (`RENDER_ERROR`). Policy: `core/render_errors.rs`.
    app.add_plugins(RenderErrorReportingPlugin);

    // Insert the glTF memory directory resource (shared with the "memory" asset source reader)
    app.insert_resource(core::asset_manager::GltfMemoryDir(gltf_memory_dir));

    // Picking and other plugins
    app.add_plugins(MeshPickingPlugin)
        .add_plugins(ObservabilityPlugin)
        .add_plugins(core::engine_mode::ModeOrderPlugin)
        .add_plugins(SelectionPlugin)
        .add_plugins(MaterialPlugin)
        .add_plugins(LightingPlugin)
        .add_plugins(EnvironmentPlugin)
        .add_plugins(PostProcessingPlugin)
        .add_plugins(InputPlugin)
        .add_plugins(PhysicsPlugin)
        .add_plugins(Physics2dPlugin)
        // Pinned simulation clock for deterministic replay (#10007). Registered
        // in both builds: an exported game is replayed the way Play mode is.
        .add_plugins(SimulationClockPlugin)
        .add_plugins(AnimationClipPlugin)
        .add_plugins(ShaderEffectsPlugin)
        .add_plugins(CustomWgslPlugin)
        .add_plugins(CameraControlPlugin)
        .add_plugins(core::game_camera::GameCameraPlugin)
        .add_plugins(core::game_components::GameComponentsPlugin);

    // Editor-only plugins
    #[cfg(not(feature = "runtime"))]
    app.add_plugins(ForgeGizmoPlugin)
        .add_plugins(SnapPlugin);

    app.add_systems(PreStartup, || {
            emit_init_event("renderer_init", Some("Acquiring GPU adapter..."), None);
        })
        .add_systems(Startup, scene::setup_scene)
        .add_systems(Startup, || {
            emit_init_event("scene_setup", Some("Setting up scene..."), None);
        })
        .run();

    // Note: On WASM, run() enters an async event loop and doesn't return.
    // The code below won't execute, but is kept for native builds.
    log("Forge Engine initialized successfully.");

    Ok(())
}

/// Handle a command from JavaScript.
/// Accepts a command string and a JsValue payload, parses them,
/// and dispatches to the appropriate handler in core.
#[wasm_bindgen]
pub fn handle_command(command: &str, payload: JsValue) -> Result<JsValue, JsValue> {
    // Reject an oversized command name before the payload is converted. The
    // bound belongs to `core::json_guard`, not to this file — a second copy of
    // the number here could drift silently, because `bridge/` is wasm32-only
    // and no `cargo test` can reach it.
    if let Err(e) = core::json_guard::check_identifier("Command name", command) {
        let response = CommandResponse::err(e);
        return response.serialize(&serde_wasm_bindgen::Serializer::json_compatible())
            .map_err(|e| JsValue::from_str(&e.to_string()));
    }

    // Parse the payload from JsValue to serde_json::Value
    let payload_value: serde_json::Value = serde_wasm_bindgen::from_value(payload)
        .unwrap_or(serde_json::Value::Null);

    #[cfg(debug_assertions)]
    log(&format!("Received command: {} with payload: {:?}", command, payload_value));

    // Dispatch to core command handler
    let result = core::commands::dispatch(command, payload_value);

    // Convert result to JsValue response
    let response = match result {
        Ok(()) => CommandResponse::ok(),
        Err(e) => CommandResponse::err(e),
    };

    response.serialize(&serde_wasm_bindgen::Serializer::json_compatible())
        .map_err(|e| JsValue::from_str(&e.to_string()))
}

/// Handle a batch of commands from JavaScript.
///
/// Accepts a JsValue that deserialises to a JSON array of `{ command, payload? }` objects.
/// Returns a JsValue array of `CommandResponse` objects in the same order.
///
/// This avoids the per-call JS↔WASM boundary overhead when dispatching many commands
/// in a single frame (e.g., during AI compound actions or scene import).
#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub fn handle_command_batch(batch: JsValue) -> Result<JsValue, JsValue> {
    use serde::Serialize as _;

    let batch_value: serde_json::Value = serde_wasm_bindgen::from_value(batch)
        .unwrap_or(serde_json::Value::Null);

    let responses = core::commands::dispatch_batch(batch_value);

    responses.serialize(&serde_wasm_bindgen::Serializer::json_compatible())
        .map_err(|e| JsValue::from_str(&e.to_string()))
}

/// Update engine state from JSON scene graph (legacy API).
///
/// No text-length bound here on purpose. A scene legitimately carries embedded
/// asset data and can run to tens of megabytes, and the two costs a bound would
/// buy are already covered: `from_str` caps its own recursion at 128 levels
/// (unlike `from_value`, which is what `json_guard` exists for), and the parsed
/// value then goes through `dispatch`, which bounds its depth and structure.
#[wasm_bindgen]
pub fn update_scene(scene_json: &str) -> Result<(), JsValue> {
    let payload: serde_json::Value = serde_json::from_str(scene_json)
        .map_err(|e| JsValue::from_str(&e.to_string()))?;

    core::commands::dispatch("update_scene", payload)
        .map_err(|e| JsValue::from_str(&e))
}

/// Helper to log to browser console
fn log(message: &str) {
    web_sys::console::log_1(&message.into());
}

/// Send an event to the JavaScript frontend.
/// This is how the engine communicates back to React.
#[wasm_bindgen]
pub fn set_event_callback(callback: js_sys::Function) {
    events::set_event_callback_impl(callback);
}

/// Picking plugin for entity selection via raycast.
pub struct SelectionPlugin;

impl Plugin for SelectionPlugin {
    fn build(&self, app: &mut App) {
        app.add_plugins(AnimationPlugin);

        #[cfg(feature = "webgpu")]
        app.add_plugins(bevy_hanabi::HanabiPlugin);

        app.init_resource::<Selection>()
            .init_resource::<SceneGraphCache>()
            .init_resource::<PendingCommands>()
            .init_resource::<HistoryStack>()
            .init_resource::<EngineMode>()
            .init_resource::<SceneSnapshot>()
            .init_resource::<SceneName>()
            .init_resource::<AssetRegistry>()
            .init_resource::<TextureHandleMap>()
            .init_resource::<AudioBusConfig>()
            .init_resource::<QualitySettings>()
            .init_resource::<SkyboxHandles>()
            .init_resource::<core::project_type::ProjectType>()
            .init_resource::<core::tilemap::Grid2dConfig>()
            .init_resource::<core::tileset::TilesetRegistry>()
            .init_resource::<core::lod::PerformanceMetrics>()
            .init_resource::<core::lod::SimplificationBackend>()
            .init_resource::<core::custom_wgsl::CustomShaderRegistry>()
            .init_resource::<core::sprite::SortingLayerConfig>()
            .init_resource::<core::terrain::TerrainChangeEvents>()
            .init_resource::<scripts::PlayTickCache>()
            .add_message::<SelectionChangedEvent>();

        #[cfg(not(feature = "runtime"))]
        app.init_resource::<PickBuffer>();

        app
            .add_systems(Startup, (core_systems::register_pending_commands_resource, core_systems::register_history_stack_resource))
            // Always-active systems: run in both editor and runtime
            .add_systems(Update, query::process_query_requests)
            .add_systems(Update, query::process_terrain_queries)
            .add_systems(Update, query::process_quality_queries)
            .add_systems(Update, query::process_reverb_zone_queries)
            .add_systems(Update, query::process_play_state_queries)
            .add_systems(Update, render_errors::emit_command_error_reports)
            // Render-error reports (#8887). Always-active: a published game can
            // hit a GPU error as easily as the editor can.
            .add_systems(Update, render_errors::emit_render_error_reports);

        // Joint reads and the joint / gravity / debug-toggle drains run in BOTH
        // builds (#9550). `core::commands::physics::dispatch` accepts and queues
        // every one of these commands regardless of feature, and the consuming
        // systems (`Physics2dPlugin`, `PhysicsPlugin`, `HistoryStack`) are
        // registered unconditionally above — so a runtime build that omitted
        // the drains kept the commands' promise on the wire and broke it in the
        // ECS: `set_gravity2d` from an exported game's script grew
        // `gravity2d_updates` by one entry per frame, forever, and did nothing.
        // Deliberately NOT `.in_set(EditorSystemSet)`: that set is
        // `run_if(in_edit_mode)` and has no members in a runtime build.
        // `core::pending::runtime_drains` pins this placement.
        app
            .add_systems(Update, query::process_joint_queries)
            .add_systems(Update, query::process_joint2d_queries)
            .add_systems(Update, physics::apply_debug_physics_toggle)
            // `.chain()` for the same reason as the 2D joint tuple below:
            // `apply_create_joint_requests` inserts `JointData` through
            // deferred `Commands`, while `apply_update_joint_requests` reads
            // `Query<(&EntityId, &mut JointData)>` immediately. Bevy inserts an
            // `ApplyDeferred` at every EXPLICIT ordering edge and at none
            // otherwise, so a bare tuple loses a same-frame `create_joint` +
            // `set_joint` pair silently. Order is create -> update -> remove.
            //
            // `apply_debug_physics_toggle` is registered separately rather than
            // chained in front of them: it shares only `ResMut<PendingCommands>`
            // with the three and has no ordering requirement against them, so
            // an edge there would be a claim this file cannot justify. It is
            // NOT the deliberately-unchained case — that one is the 3D
            // `apply_physics_updates` / `apply_physics_toggles` pair, whose
            // registration order `executors/engineDispatch.ts` depends on.
            .add_systems(Update, (
                physics::apply_create_joint_requests,
                physics::apply_update_joint_requests,
                physics::apply_remove_joint_requests,
            ).chain().in_set(PlayCommandSet))
            // `.in_set(Physics2dWriteSet)` for the same reason the
            // physics2d toggle/update pair carries it (PF-1172 / #9274): these
            // three write `PhysicsJoint2d`, and `apply_mode_change_requests`
            // inserts and removes that very component on a Play->Edit snapshot
            // restore (`core_systems.rs`, the `joint2d_data` arm). All four
            // take `ResMut<PendingCommands>`, so Bevy must order them, and
            // without an edge a mode change in the frame of a joint command
            // resolves by topological accident.
            //
            // The set runs before the restore, and the edge also inserts an
            // `ApplyDeferred`, so what these systems insert is flushed before the
            // snapshot of Play or the restore of Stop reads it.
            //
            // `.chain()` for the SAME reason, one level down: these three
            // order against each other, not just against the restore.
            // `apply_create_joint2d_requests` inserts `PhysicsJoint2d`
            // through deferred `Commands`, while `apply_update_joint2d_requests`
            // reads `Query<(&EntityId, &mut PhysicsJoint2d)>` immediately — so
            // a `create_joint_2d` and a `set_joint_2d` dispatched in the same
            // frame lose the update entirely unless an `ApplyDeferred` sits
            // between them, and the update returns Ok having matched nothing.
            // A bare tuple gives Bevy no edge at all, so which way it resolved
            // was stable-but-unspecified and would flip when any unrelated
            // system was added. Order is create -> update -> remove: the
            // update must see what the create inserted, and the remove must
            // act on the state the update left.
            .add_systems(Update, (
                physics::apply_create_joint2d_requests,
                physics::apply_update_joint2d_requests,
                physics::apply_remove_joint2d_requests,
            ).chain().in_set(Physics2dWriteSet))
            .add_systems(Update, (
                physics::apply_gravity2d_updates,
                physics::apply_debug_physics2d_toggle,
                physics::handle_physics2d_query,
            ))
            // Keyframe-clip authoring drains (PF-1174 / #9278). Both builds:
            // the queues are filled unconditionally, and an exported game's
            // autoplay clips are what the authoring is for. The playback
            // sampler itself is `AnimationClipPlugin` in core.
            // `.chain()` is load-bearing, for two independent reasons. A JS tick
            // can enqueue `create_animation_clip` and its keyframes before the
            // next engine frame, so both land in `PendingCommands` together:
            // (1) an unordered tuple picks an arbitrary relative order, and that
            // order reshuffles whenever ANY system is added to `Update`, so the
            // keyframes silently drop on the frame the clip is created; and
            // (2) `apply_animation_clip_updates` inserts the component through
            // `Commands`, which is deferred — the edit drains query
            // `Option<&mut AnimationClipData>` and would see `None` even if the
            // order happened to be right. Chaining fixes both: it pins
            // create -> keyframe edits -> properties -> preview -> removal, and
            // Bevy's `auto_insert_apply_deferred` puts a sync point after the
            // system that owns the `Commands`. Same hazard the skeleton2d
            // registration below documents (#9278).
            .add_systems(Update, (
                animation::apply_animation_clip_updates,
                animation::apply_animation_clip_add_keyframes,
                animation::apply_animation_clip_remove_keyframes,
                animation::apply_animation_clip_update_keyframes,
                animation::apply_animation_clip_property_updates,
                animation::apply_animation_clip_previews,
                animation::apply_animation_clip_removals,
            ).chain().in_set(PlayCommandSet));

        app
            .add_systems(Update, scripts::emit_play_tick_system)
            // Drain per-frame game events (win, collectible pickup, …) to JS during Play.
            // Not runtime-gated: exported games need win/score events too.
            .add_systems(Update, game::emit_game_events_system)
            // Mirror kinematic ground contact to the script sandbox (PF-1214).
            // Not runtime-gated: exported games run the same scripts.
            //
            // `.after(...)` is load-bearing: the emitter reads
            // `CharacterMotionState` and `system_character_controller` writes
            // it (clearing `grounded` on the frame a jump is accepted). Without
            // the edge the two conflict and whether the emitted flag is this
            // frame's or last frame's is unspecified.
            .add_systems(
                Update,
                game::emit_character_grounded_system
                    .after(crate::core::game_components::system_character_controller)
                    // So a script reads the ground contact of the frame whose keys it
                    // reads. The other way round, or by chance, the press that starts a
                    // jump is sometimes seen in the air and sometimes not (#9815).
                    .before(scripts::emit_play_tick_system),
            )
            // Tell the creator when a character could not be driven at all
            // (PF-1214). `.after(...)` is load-bearing for the same reason as
            // above: the lifecycle writes the diagnostics resource on the
            // Edit->Play frame and removes it on Play->Edit, so without the
            // edge the first play could emit last frame's (absent) list.
            .add_systems(
                Update,
                game::emit_character_controller_diagnostics_system
                    .after(crate::core::character_controller::manage_character_controller_lifecycle),
            )
            // In `ModeRestoreSet` because it is a BASELINE writer: on Play->Edit
            // it re-inserts and removes Physics2dData / Physics2dEnabled (among
            // much else) wholesale from the pre-Play snapshot. The 2D physics
            // command systems write the same components and are ordered before
            // this set, so a snapshot restore and a same-frame edit no longer
            // resolve by topological accident (PF-1172 / #9274, #10616).
            .add_systems(Update, core_systems::apply_mode_change_requests.in_set(ModeRestoreSet))
            .add_systems(Update, scripts::apply_input_binding_updates.in_set(PlayCommandSet))
            .add_systems(Update, physics::apply_physics_updates.in_set(PlayCommandSet))
            .add_systems(Update, physics::apply_physics_toggles.in_set(PlayCommandSet))
            .add_systems(Update, physics::apply_force_applications.in_set(PlayCommandSet))
            .add_systems(Update, scripts::apply_script_updates.in_set(PlayCommandSet))
            // 2D Physics systems (always-active, metadata-only).
            //
            // The toggle/update pair is `.chain()`ed, and the order is load-bearing:
            // both systems insert `Physics2dData` on an entity that has none (the
            // toggle a default, the update the patched value). `.chain()` puts an
            // `ApplyDeferred` between them (Bevy inserts one at every explicit
            // ordering edge, and `auto_insert_apply_deferred` is left at its default
            // here), so the toggle's insert is FLUSHED before the update runs: the
            // update sees the marker and the default, merges its patch onto them, and
            // its value is what survives. Reverse the order and the toggle's default
            // is applied second, resetting the patch. A bare tuple is UNORDERED with
            // no sync point at all, so leaving these unchained lets a
            // `set_physics_2d` + enable pair on a fresh entity resolve either way
            // nondeterministically. The 3D pair needs no such ordering because
            // `apply_physics_updates` never inserts.
            //
            // `.in_set(Physics2dWriteSet)` closes the SECOND ambiguity on the
            // same components (PF-1172 / #9274). The chain above makes the pair
            // deterministic against each other, but
            // `apply_mode_change_requests` inserts and removes the very same
            // Physics2dData / Physics2dEnabled on a Play->Edit snapshot restore
            // and carried no ordering relationship to either — so a mode
            // transition landing in the same frame as a 2D physics edit was the
            // same coin flip the `.chain()` was added to remove.
            //
            // `Physics2dWriteSet` is in `PlayCommandSet`, which `GameCameraPlugin`
            // orders before `ModeRestoreSet`: see the set for the reason.
            // Configured HERE, in the always-active block, not alongside the
            // editor-only `configure_sets` further down: these systems are always
            // active, so the constraint must exist in `runtime` builds too.
            .configure_sets(Update, Physics2dWriteSet.in_set(PlayCommandSet))
            .add_systems(Update, (
                physics::apply_physics2d_toggles,
                physics::apply_physics2d_updates,
            ).chain().in_set(Physics2dWriteSet))
            .add_systems(Update, physics::apply_force_applications2d.in_set(PlayCommandSet))
            .add_systems(Update, (
                physics::apply_impulse_applications2d,
                // After the character controller, which writes the same 2D
                // `Velocity` on a dynamic 2D character every frame (#10378):
                // a script's explicit `setVelocity` lands on top of the
                // controller's for that frame instead of the two resolving in
                // an unspecified order.
                physics::apply_linear_velocity2d_sets
                    .after(crate::core::game_components::system_character_controller),
                physics::apply_angular_velocity2d_sets,
                physics::apply_raycast2d_requests,
            ).in_set(PlayCommandSet))
            // Collision/raycast systems (always-active, split to stay under tuple limit)
            .add_systems(Update, (
                physics::read_collision_events,
                physics::read_collision_events_2d,
                physics::apply_raycast_queries,
            ))
            // Script and audio systems (always-active, split to stay under tuple limit)
            .add_systems(Update, (
                scripts::apply_script_removals.in_set(PlayCommandSet),
                audio::apply_audio_updates.in_set(PlayCommandSet),
                audio::apply_audio_removals.in_set(PlayCommandSet),
            ))
            .add_systems(Update, (
                audio::apply_audio_playback,
                audio::apply_audio_bus_changes.in_set(PlayCommandSet),
            ))
            // One system for set/toggle/remove — see its doc comment: they
            // all write the same two components, so as separate systems the
            // deferred-Commands ordering decided who won. It also drains
            // `reverb_zone_resyncs`, which is why it is in `ResyncDrainSet`.
            .add_systems(Update, audio::apply_reverb_zone_commands.in_set(ResyncDrainSet).in_set(PlayCommandSet))
            // The cross-domain re-report drain. `ResyncDrainSet` is what orders
            // it after `EditorApplySet`, where the undo/redo arms fill the
            // queue; without that, Bevy is free to run this first and the
            // editor mirror silently lags one frame behind every undo.
            .add_systems(Update, component_resync::apply_component_resyncs.in_set(ResyncDrainSet).in_set(ComponentResyncSet))
            .add_systems(Update, query::apply_quality_presets)
            // The one emitter for `QualitySettings` changes — see its doc
            // comment. Change detection tolerates running before its writers
            // (the change is caught on the next frame), so it needs no explicit
            // ordering against the preset/undo/load systems.
            .add_systems(Update, query::emit_quality_on_change)
            // Entity factory and particle systems (always-active, split to stay under tuple limit)
            .add_systems(Update, entity_factory::apply_spawn_requests.in_set(PlayCommandSet))
            // Before undo, with the sync point that the edge inserts: undo skips an
            // object that is still there, so a delete and its undo in one frame
            // would do nothing while the despawn is queued (#10579).
            .add_systems(Update, entity_factory::apply_delete_requests
                .in_set(PlayCommandSet)
                .before(entity_factory::apply_undo_requests))
            .add_systems(Update, particles::apply_particle_updates.in_set(PlayCommandSet))
            .add_systems(Update, particles::apply_particle_toggles.in_set(PlayCommandSet))
            .add_systems(Update, particles::apply_particle_removals.in_set(PlayCommandSet))
            .add_systems(Update, particles::apply_particle_preset_requests.in_set(PlayCommandSet))
            .add_systems(Update, particles::apply_particle_playback.in_set(PlayCommandSet));

        // WebGPU-only: sync ParticleData to bevy_hanabi GPU effects
        #[cfg(feature = "webgpu")]
        app.add_systems(Update, particles::sync_hanabi_effects);

        // The custom-WGSL hot-swap that `apply_scene_load` queues for a scene
        // carrying custom shader code. The editor build registers the same
        // system inside `EditorApplySet` below; a `runtime` build has no such
        // set, so it is registered here, once, for that build only (#10195).
        #[cfg(feature = "runtime")]
        app.add_systems(Update, material::apply_custom_wgsl_source_updates);

        app
            // glTF scene spawn system (always-active): spawns loaded glTF scenes as children
            .add_systems(Update, scene_io::apply_gltf_scene_spawn)
            // Scene load (always-active): an exported game boots by handing its
            // scene to the runtime engine through `load_scene`, so the drain
            // must exist in a `runtime` build too (#10195).
            .add_systems(Update, scene_io::apply_scene_load
                .before(audio::apply_audio_bus_changes)
                .before(ModeRestoreSet))
            // Animation systems (always-active, split to stay under tuple limit)
            .add_systems(Update, (
                animation::register_gltf_animations,
                animation::apply_animation_requests,
            ))
            // Shader sync systems (always-active)
            .add_systems(Update, material::sync_extended_material_data)
            .add_systems(Update, material::sync_custom_wgsl_uniforms)
            .add_systems(Update, material::sync_forge_shader_time)
            // Sprite rendering pipeline (always-active): spawn sprites, sync SpriteData -> Bevy Sprite
            .add_systems(Startup, core::builtin_sprites::register_builtin_sprites)
            .add_systems(Update, core::sprite::apply_spawn_sprite_requests.in_set(PlayCommandSet))
            .add_systems(Update, sprite::apply_sprite_data_updates.in_set(PlayCommandSet))
            .add_systems(Update, sprite::apply_sprite_removals.in_set(PlayCommandSet))
            .add_systems(Update, sprite::sync_sprite_rendering)
            // Sprite animation pipeline (always-active): sheet slicing, frame timing, state machine
            .add_systems(Update, (
                sprite::apply_sprite_sheet_updates,
                sprite::apply_sprite_sheet_removals,
                sprite::apply_sprite_animator_updates,
                sprite::apply_sprite_animator_removals,
                sprite::apply_animation_state_machine_updates,
                sprite::apply_animation_state_machine_removals,
            ).in_set(PlayCommandSet))
            .add_systems(Update, sprite::sync_sprite_sheet_atlas)
            .add_systems(Update, sprite::evaluate_animation_state_machine.in_set(AnimationStepSet))
            .add_systems(Update, sprite::animate_sprite_frames.in_set(AnimationStepSet))
            // Tilemap rendering pipeline (always-active): apply updates, build tile sprites
            .add_systems(Update, sprite::apply_tilemap_data_updates.in_set(PlayCommandSet))
            .add_systems(Update, sprite::apply_tilemap_data_removals.in_set(PlayCommandSet))
            .add_systems(Update, sprite::sync_tilemap_rendering)
            // Tileset CRUD (always-active): set/remove asset-keyed atlas metadata
            .add_systems(Update, sprite::apply_set_tileset_requests.in_set(PlayCommandSet))
            .add_systems(Update, sprite::apply_remove_tileset_requests.in_set(PlayCommandSet))
            // Sorting layers (always-active): update SortingLayerConfig resource
            .add_systems(Update, sprite::apply_set_sorting_layers.in_set(PlayCommandSet))
            .add_systems(Update, sprite::sync_sprite_z_with_sorting_config)
            // Tile paint/erase/fill/collision-shape (always-active)
            .add_systems(Update, (
                sprite::apply_paint_tile_requests,
                sprite::apply_erase_tile_requests,
                sprite::apply_fill_tiles_requests,
                sprite::apply_set_tile_collision_shape_requests,
            ).in_set(PlayCommandSet))
            // Animated tiles (always-active)
            .add_systems(Update, sprite::animate_tilemap_tiles.in_set(AnimationStepSet))
            // Grid 2D config (always-active)
            .add_systems(Update, sprite::apply_set_grid_2d_requests)
            // Sprite sheet and animator state queries (always-active)
            .add_systems(Update, sprite::handle_sprite_and_camera2d_queries)
            .add_systems(Update, sprite::handle_sprite_sheet_state_queries)
            .add_systems(Update, sprite::handle_sprite_animator_state_queries)
            // 2D camera systems (always-active): project type + Camera2d management.
            // `.after(apply_scene_load)` is load-bearing (#10227): the loader
            // queues the scene file's `metadata.projectType` into the queue
            // this system drains, and without the edge Bevy may run the drain
            // first, leaving the loaded scene's dimension unapplied for a
            // frame — long enough for the SCENE_LOADED handler's follow-up
            // export (`checkpointRecovery.matchesExpected`) to read the OLD
            // type. `apply_scene_export` is ordered after this system below
            // for the same reason. Pinned by `scene_file.rs`'s
            // `project_type_persistence_tests`.
            .add_systems(Update, sprite::apply_project_type_changes.after(scene_io::apply_scene_load))
            // After the project type, which spawns the 2D camera these settings
            // belong to: a loaded scene and a generated game both send the two
            // in one frame.
            .add_systems(Update, core::camera_2d::apply_camera_2d_updates.after(sprite::apply_project_type_changes))
            .add_systems(Update, sprite::sync_camera_2d_rendering)
            // 2D play-mode systems: camera bounds clamping + pixel-perfect snapping
            .add_systems(Update, sprite::clamp_camera_2d_bounds
                .after(core::camera_2d::follow_with_2d_camera)
                .in_set(PlaySystemSet))
            .add_systems(Update, core::camera_2d::restore_2d_camera_after_play.in_set(ModeFollowSet))
            .add_systems(Update, sprite::apply_pixel_perfect_snapping.in_set(PlaySystemSet))
            .add_systems(PostUpdate, (
                scene_graph::detect_entity_added,
                scene_graph::detect_entity_removed,
                scene_graph::detect_name_changed,
                scene_graph::detect_visibility_changed,
                scene_graph::detect_parent_changed,
                scene_graph::build_scene_graph,
            ).chain())
            // Skeletal 2D: init skinned meshes (runs when SkinnedMeshInitialized marker absent).
            // [Copilot mod.rs :399] Explicitly ordered before the skinning chain so that
            // newly-inserted SkinnedMesh2d and BoneWorldTransforms2d components are visible
            // to apply_vertex_skinning_2d within the same frame.
            .add_systems(Update, skeleton2d::init_skinned_meshes_2d
                .before(skeleton2d::apply_vertex_skinning_2d))
            // Skeletal 2D runtime: animate -> IK -> compute world transforms -> skin vertices
            .add_systems(Update, (
                skeleton2d::advance_skeleton_animation,
                skeleton2d::solve_ik_constraints_2d,
                skeleton2d::compute_bone_world_transforms_2d,
                skeleton2d::apply_vertex_skinning_2d,
            ).chain().in_set(AnimationStepSet))
            // LOD runtime: distance-based LOD level switching + performance metrics
            .add_systems(Update, performance::update_lod_levels.in_set(AnimationStepSet))
            .add_systems(Update, performance::regenerate_missing_lod_meshes)
            .add_systems(Update, performance::collect_performance_metrics)
            // In every build and every mode: a game hides and shows objects too, and a
            // scene can hold hidden ones (#10700). After all of `Update`, where a
            // command, a scene load or Stop changes `EntityVisible`, and before Bevy
            // decides what to draw, so no frame shows an object that is hidden.
            .add_systems(PostUpdate, core::visibility::sync_visibility
                .before(bevy::camera::visibility::VisibilitySystems::VisibilityPropagate))
            // Script-facing command drains must stay active in exported games.
            .add_systems(Update, (
                core_systems::apply_pending_transforms,
                core_systems::apply_pending_visibility,
                entity_factory::apply_material_updates,
            ).in_set(PlayCommandSet))
            .add_systems(Update, game::process_game_component_queries)
            .add_systems(Update, (
                game::apply_camera_shake_requests.in_set(PlayCommandSet),
                game::process_game_camera_queries,
            ))
            .add_systems(Update, (
                skeleton2d::apply_skeleton2d_creates,
                skeleton2d::apply_bone2d_adds,
                skeleton2d::apply_bone2d_removes,
                skeleton2d::apply_bone2d_updates,
                skeleton2d::apply_skeletal_animation2d_plays,
                skeleton2d::apply_skeleton2d_skin_sets,
            ).in_set(PlayCommandSet))
            .add_systems(Update, skeleton2d::handle_skeleton2d_query);

        // Per-system-group CPU timing (performance.FR-1.OP-01/OP-04, #9880).
        // Always-present: a capture session stays inert until JS calls
        // `set_system_timing_capture`, so idle overhead is a single branch per
        // bracket per frame. Each bracket is ordered around the systems it
        // actually measures via `.before`/`.after`; the brackets take no anchor
        // resources, so they add no ordering edge beyond that pair and cannot
        // perturb the order of the systems they wrap. Each group is named for
        // exactly what its anchor covers:
        //   - EntitySync   -> `emit_play_tick_system` (the per-frame entity-state
        //                     emit; Rust-side serialization only, NOT user-script
        //                     CPU, which runs off-frame in the JS Worker). Its
        //                     own bracket is `run_if(in_play_mode)`: the wrapped
        //                     system is a near-instant early return outside Play
        //                     mode, so an unconditional bracket would still fire
        //                     and record a fabricated near-zero value in Edit
        //                     mode instead of leaving the group unmeasured.
        //   - TransformApply -> `apply_pending_transforms` (that one JS->engine
        //                     drain only, NOT every command drain).
        //   - Physics      -> Rapier's `PhysicsSet` in `PostUpdate`, which is the
        //                     schedule `RapierPhysicsPlugin` steps the simulation
        //                     in (SyncBackend -> StepSimulation -> Writeback). An
        //                     `Update` bracket ordered around `PlaySystemSet`
        //                     would see only joint lifecycle / gameplay systems
        //                     and never the solver, reporting a physics-heavy
        //                     frame as cheap. When physics is not enabled the set
        //                     has no members and the ordering is simply inert.
        // Rendering/GPU (OP-02) is not instrumented, so it is never recorded and
        // reaches the UI as "unknown", not 0.
        app.init_resource::<crate::core::system_timing::SystemTimingBuffer>()
            .init_resource::<observability_bridge::SystemTimingScratch>()
            .add_systems(First, observability_bridge::apply_system_timing_capture_request)
            .add_systems(First, core::history::follow_engine_mode)
            // `.after(ModeRestoreSet)`: `apply_mode_change_requests` (in that
            // set) is the system that mutates `EngineMode`, and it carries no
            // ordering relationship to these two run_if(in_play_mode) brackets
            // on its own — an unconstrained mode flip landing between them in
            // the same frame would let `begin` see Play (recording a start)
            // and `end` see the new Edit (its run_if false, so it never
            // consumes that start). The stale start then survives to a LATER
            // frame's `end`, which mistakes it for that frame's own begin and
            // records an elapsed spanning many frames instead of the intended
            // single-frame window. Ordering after `ModeRestoreSet` means both
            // brackets observe the SAME already-settled mode for this frame, so
            // they can never split across a transition (#9880).
            .add_systems(
                Update,
                observability_bridge::begin_entity_sync_timing
                    .before(scripts::emit_play_tick_system)
                    .after(ModeRestoreSet)
                    .run_if(in_play_mode),
            )
            .add_systems(
                Update,
                observability_bridge::end_entity_sync_timing
                    .after(scripts::emit_play_tick_system)
                    .after(ModeRestoreSet)
                    .run_if(in_play_mode),
            )
            .add_systems(
                Update,
                observability_bridge::begin_transform_apply_timing
                    .before(core_systems::apply_pending_transforms),
            )
            .add_systems(
                Update,
                observability_bridge::end_transform_apply_timing
                    .after(core_systems::apply_pending_transforms),
            )
            // Both physics backends (3D `PhysicsPlugin`, 2D `Physics2dPlugin`)
            // are always registered and each schedules its OWN `PhysicsSet`
            // chain in `PostUpdate`, so the bracket orders before both
            // SyncBackends and after both Writebacks — a 2D-only game would
            // otherwise leave the rapier2d solver (its real cost) outside the
            // window. Ordering against a set with no members (the unused backend
            // in a given scene) is inert, so this adds no constraint there.
            .add_systems(
                PostUpdate,
                observability_bridge::begin_physics_timing
                    .before(bevy_rapier3d::prelude::PhysicsSet::SyncBackend)
                    .before(bevy_rapier2d::prelude::PhysicsSet::SyncBackend),
            )
            .add_systems(
                PostUpdate,
                observability_bridge::end_physics_timing
                    .after(bevy_rapier3d::prelude::PhysicsSet::Writeback)
                    .after(bevy_rapier2d::prelude::PhysicsSet::Writeback),
            )
            .add_systems(Last, observability_bridge::commit_and_emit_system_timings);

        // Editor-only systems and observers
        #[cfg(not(feature = "runtime"))]
        {
            app.add_observer(core_systems::handle_picking_pressed)
                .configure_sets(Update, EditorSystemSet.run_if(in_edit_mode))
                .configure_sets(Update, EditorApplySet.in_set(EditorSystemSet).in_set(PlayCommandSet))
                .configure_sets(Update, EditorEmitSet.in_set(EditorSystemSet).after(EditorApplySet))
                // The resync drains must run after the undo/redo arms that fill
                // their queues (`apply_undo_requests`/`apply_redo_requests` are
                // in `EditorApplySet`), or the editor mirror lags a frame behind
                // every undo. Configured here, inside the editor-only block,
                // because `EditorApplySet` has no members in a `runtime` build —
                // the drains themselves stay unconditional.
                .configure_sets(Update, ResyncDrainSet.after(EditorApplySet))
                .add_systems(Update, (
                    core_systems::apply_pending_renames,
                    core_systems::apply_pending_snap_settings,
                    material::apply_pending_coordinate_mode,
                    entity_factory::apply_duplicate_requests,
                    entity_factory::apply_light_updates,
                    entity_factory::apply_ambient_light_updates,
                ).in_set(EditorApplySet))
                // The skybox appliers MUST stay ONE chained group. The setters insert
                // `Skybox` through deferred `Commands`; the updaters read it through an
                // immediate `Query<&mut Skybox>`. Bevy inserts an `ApplyDeferred` only at
                // an explicit ordering edge, and shared `EditorApplySet` membership is NOT
                // one — so unchained, a same-frame `set_skybox` + `update_skybox` silently
                // loses the brightness while `EnvironmentSettings` still updates and still
                // emits, leaving the inspector ahead of the render until the next
                // `set_skybox`. Order is create -> mutate -> remove.
                .add_systems(Update, (
                    material::apply_set_skybox_requests,
                    material::apply_custom_skybox_requests,
                    material::apply_update_skybox_requests,
                    material::apply_environment_updates,
                    material::apply_remove_skybox_requests,
                ).chain().in_set(EditorApplySet))
                .add_systems(Update, (
                    material::apply_post_processing_updates,
                    material::apply_shader_updates,
                    material::apply_shader_removals,
                    entity_factory::apply_undo_requests,
                    entity_factory::apply_redo_requests,
                    core_systems::apply_selection_requests,
                ).in_set(EditorApplySet))
                // The assistant makes an object and moves it at once. These are the systems
                // that make objects under an id which the caller has chosen, so that a move
                // in the same frame can name it.
                .add_systems(Update, core::reparent::apply_reparent_requests
                    .in_set(EditorApplySet)
                    .after(entity_factory::apply_spawn_requests)
                    .after(entity_factory::apply_terrain_spawn_requests))
                .add_systems(Update, material::apply_custom_wgsl_source_updates.in_set(EditorApplySet))
                .add_systems(Update, material::apply_register_custom_shader_requests.in_set(EditorApplySet))
                .add_systems(Update, material::apply_apply_custom_shader_requests.in_set(EditorApplySet))
                .add_systems(Update, material::apply_remove_custom_shader_slot_requests.in_set(EditorApplySet))
                .add_systems(Update, material::restitch_custom_shaders.in_set(EditorApplySet))
                .add_systems(Update, (
                    core_systems::apply_pending_clear_selection,
                    core_systems::apply_pending_gizmo_mode,
                ).in_set(EditorApplySet))
                .add_systems(Update, (
                    core_systems::process_pick_buffer,
                    core_systems::emit_selection_events,
                    core_systems::emit_transform_on_selection,
                    material::emit_material_on_selection,
                    material::emit_light_on_selection,
                    physics::emit_physics_on_selection,
                    physics::emit_joint_on_selection,
                    scripts::emit_script_on_selection,
                    audio::emit_audio_on_selection,
                    audio::emit_reverb_zone_on_selection,
                    particles::emit_particle_on_selection,
                    material::emit_shader_on_selection,
                    animation::emit_animation_on_selection,
                    animation::emit_animation_clip_on_selection,
                    game::emit_game_camera_on_selection,
                    skeleton2d::emit_skeleton2d_on_selection,
                    sprite::emit_sprite_on_selection,
                    sprite::emit_tilemap_on_selection,
                ).chain().in_set(EditorEmitSet))
                // Not in the selection-emit tuple above: that tuple is one entry
                // short of Bevy's limit, and this emitter is not selection-scoped.
                // Not gated on edit mode either: Play→Stop removes clips made
                // during Play, and `RemovedComponents` only keeps a removal for
                // a couple of frames, so a gated reader could miss it.
                .add_systems(Update, skeleton2d::emit_skeletal_animation2d_changes)
                .add_systems(Update, animation::poll_animation_state.in_set(EditorSystemSet))
                .add_systems(Update, procedural::apply_csg_requests.in_set(EditorSystemSet).in_set(PlayCommandSet))
                .add_systems(Update, (
                    procedural::apply_extrude_requests,
                    procedural::apply_lathe_requests,
                    mesh_ops::apply_array_requests,
                    mesh_ops::apply_combine_requests,
                ).in_set(EditorSystemSet).in_set(PlayCommandSet))
                // Terrain create/edit. Separate `add_systems` call rather than
                // growing the tuple above, to stay clear of the tuple limit.
                // `.chain()` is load-bearing: the collector reads
                // `Changed<TerrainData>`, so it MUST run after the three drains
                // that write it, or a spawn/update lands one frame before the
                // event that tells the shell about it.
                .add_systems(Update, (
                    entity_factory::apply_terrain_spawn_requests,
                    entity_factory::apply_terrain_updates,
                    entity_factory::apply_terrain_sculpts,
                    core::terrain::collect_terrain_changes,
                    procedural::emit_terrain_changes,
                ).chain().in_set(EditorSystemSet).in_set(PlayCommandSet))
                // `.after(apply_project_type_changes)` is load-bearing (#10227):
                // the export writes `Res<ProjectType>` into `metadata.projectType`,
                // and a load queued in the same frame must have been applied by
                // the drain before the export reads the resource, or the
                // exported scene carries the type of the scene it REPLACED.
                //
                // After `PlayCommandSet`, so that a save holds the edits sent before it.
                // Before `ModeRestoreSet`, because the restore of Stop is queued: an
                // export later in that frame would find half of what the game left
                // (#10615). Before it, the mode still says that a game is running.
                .add_systems(Update, scene_io::apply_scene_export
                    .after(sprite::apply_project_type_changes)
                    .after(PlayCommandSet)
                    .before(ModeRestoreSet)
                    .after(core::camera_2d::apply_camera_2d_updates))
                .add_systems(Update, scene_io::apply_new_scene
                    .before(audio::apply_audio_bus_changes)
                    .before(ModeRestoreSet))
                .add_systems(Update, (
                    scene_io::apply_gltf_import,
                    scene_io::apply_texture_load,
                    scene_io::apply_remove_texture,
                ).in_set(PlayCommandSet))
                .add_systems(Update, (
                    scene_io::apply_place_asset,
                    scene_io::apply_delete_asset,
                    scene_io::apply_audio_import,
                    mesh_ops::apply_instantiate_prefab,
                ).in_set(PlayCommandSet))
                .add_systems(Update, (
                    game::apply_game_component_adds,
                    game::apply_game_component_updates,
                    game::apply_game_component_removals,
                ).in_set(PlayCommandSet))
                .add_systems(Update, (
                    edit_mode::apply_edit_mode_requests,
                    edit_mode::emit_edit_mode_selection,
                ))
                .add_systems(Update, (
                    // Chained: the create inserts the clip through deferred
                    // Commands, and the keyframe drain looks the clip up. With
                    // no order, a create and a keyframe sent in the same frame
                    // dropped the keyframe silently (#10498). `.chain()` also
                    // adds the sync point that applies the insert in between.
                    (
                        skeleton2d::apply_skeletal_animation2d_creates,
                        skeleton2d::apply_keyframe2d_adds,
                    ).chain(),
                    skeleton2d::apply_ik_chain2d_creates,
                    skeleton2d::apply_auto_weight_skeleton2d,
                    skeleton2d::apply_add_mesh_attachment_requests,
                ).in_set(PlayCommandSet))
                // Drains `skeleton2d_resyncs` as well as applying removes, so
                // it must not be scheduled ahead of the undo/redo arms that
                // fill that queue.
                .add_systems(Update, skeleton2d::apply_skeleton2d_removes.in_set(ResyncDrainSet).in_set(PlayCommandSet))
                .add_systems(Update, skeleton2d::render_skeleton_bones)
                .add_systems(Update, (
                    performance::apply_lod_commands,
                    performance::apply_performance_budget_commands,
                ).in_set(PlayCommandSet))
                .add_systems(Update, sprite::render_2d_grid)
                // `.after(build_scene_graph)` is load-bearing, not tidiness.
                //
                // `build_scene_graph` rebuilds `cache.data` and sets
                // `cache.dirty`; `emit_scene_graph_updates` emits when dirty.
                // The two live in SEPARATE `add_systems(PostUpdate, ...)` calls
                // and `.chain()` orders only within its own tuple, so nothing
                // ordered the groups against each other. Bevy was free to run
                // the emit first and ship the PREVIOUS frame's graph to the
                // editor, and which way it fell was decided by the same
                // topological sort that flipped in #9493 when one unrelated
                // system joined an unordered tuple. A one-frame-stale scene
                // graph that reshuffles on an unrelated registration is exactly
                // the failure class that took the E2E Engine Smoke Gate red.
                // (#9509)
                //
                // Pinned by `core/schedule_smoke.rs`: deleting this edge fails a
                // native test instead of silently reopening the race.
                .add_systems(PostUpdate, (
                    core_systems::emit_scene_graph_updates,
                    core_systems::emit_history_updates,
                ).chain().after(scene_graph::build_scene_graph));
        }
    }
}
