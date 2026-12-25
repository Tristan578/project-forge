//! Event emission infrastructure for Rust → React communication.
//!
//! This module provides the mechanism for emitting typed events to JavaScript.
//! Events are JSON-serialized and passed through a callback function.

use serde::Serialize;
use std::cell::{Cell, RefCell};
use wasm_bindgen::prelude::*;
use serde_wasm_bindgen::Serializer;

thread_local! {
    static EVENT_CALLBACK: RefCell<Option<js_sys::Function>> = const { RefCell::new(None) };
    static CALLBACK_IS_NEW: Cell<bool> = const { Cell::new(false) };
}

/// Store the event callback function from JavaScript.
pub fn set_event_callback_impl(callback: js_sys::Function) {
    EVENT_CALLBACK.with(|cb| {
        *cb.borrow_mut() = Some(callback);
    });
    CALLBACK_IS_NEW.set(true);
    #[cfg(debug_assertions)]
    web_sys::console::log_1(&"Event callback stored".into());
}

/// Check if an event callback is registered.
pub fn has_event_callback() -> bool {
    EVENT_CALLBACK.with(|cb| cb.borrow().is_some())
}

/// Whether a callback was registered since the last call. It has heard of nothing yet.
/// Asking clears the answer, so only `emit_scene_graph_updates` may ask, and has to send then.
#[cfg(not(feature = "runtime"))]
pub fn take_callback_is_new() -> bool {
    CALLBACK_IS_NEW.take()
}

/// Emit an event to JavaScript.
/// The event is serialized to JSON and passed to the callback.
pub fn emit_event<T: Serialize>(event_type: &str, payload: &T) {
    EVENT_CALLBACK.with(|cb| {
        if let Some(callback) = cb.borrow().as_ref() {
            let event = serde_json::json!({
                "type": event_type,
                "payload": payload,
            });

            match event.serialize(&Serializer::json_compatible()) {
                Ok(js_value) => {
                    if let Err(e) = callback.call1(&JsValue::NULL, &js_value) {
                        super::log(&format!("Error calling event callback: {:?}", e));
                    }
                }
                Err(e) => {
                    super::log(&format!("Error serializing event: {:?}", e));
                }
            }
        }
    });
}

/// Emit a selection changed event.
pub fn emit_selection_changed(selected_ids: Vec<String>, primary_id: Option<String>, primary_name: Option<String>) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct SelectionPayload {
        selected_ids: Vec<String>,
        primary_id: Option<String>,
        primary_name: Option<String>,
    }

    emit_event("SELECTION_CHANGED", &SelectionPayload {
        selected_ids,
        primary_id,
        primary_name,
    });
}

/// Emit a scene graph update event.
pub fn emit_scene_graph_update(data: &crate::core::scene_graph::SceneGraphData) {
    emit_event("SCENE_GRAPH_UPDATE", data);
}

/// Emit a history changed event.
pub fn emit_history_changed(
    can_undo: bool,
    can_redo: bool,
    undo_description: Option<String>,
    redo_description: Option<String>,
) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct HistoryPayload {
        can_undo: bool,
        can_redo: bool,
        undo_description: Option<String>,
        redo_description: Option<String>,
    }

    emit_event("HISTORY_CHANGED", &HistoryPayload {
        can_undo,
        can_redo,
        undo_description,
        redo_description,
    });
}

/// Emit a snap settings changed event.
pub fn emit_snap_settings_changed(settings: &crate::core::snap::SnapSettings) {
    emit_event("SNAP_SETTINGS_CHANGED", settings);
}

/// Emit a light changed event for the selected entity.
pub fn emit_light_changed(entity_id: &str, data: &crate::core::lighting::LightData) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct LightPayload<'a> {
        entity_id: &'a str,
        #[serde(flatten)]
        data: &'a crate::core::lighting::LightData,
    }

    emit_event("LIGHT_CHANGED", &LightPayload {
        entity_id,
        data,
    });
}

/// Emit an ambient light changed event.
pub fn emit_ambient_light_changed(color: [f32; 3], brightness: f32) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct AmbientPayload {
        color: [f32; 3],
        brightness: f32,
    }

    emit_event("AMBIENT_LIGHT_CHANGED", &AmbientPayload {
        color,
        brightness,
    });
}

/// Emit an environment changed event.
pub fn emit_environment_changed(settings: &crate::core::environment::EnvironmentSettings) {
    emit_event("ENVIRONMENT_CHANGED", settings);
}

/// Emit a post-processing settings changed event.
pub fn emit_post_processing_changed(
    settings: &crate::core::post_processing::PostProcessingSettings
) {
    emit_event("POST_PROCESSING_CHANGED", settings);
}

/// Emit an engine mode changed event.
pub fn emit_engine_mode_changed(mode: &crate::core::engine_mode::EngineMode) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct ModePayload {
        mode: String,
    }

    emit_event("ENGINE_MODE_CHANGED", &ModePayload {
        mode: mode.as_str().to_string(),
    });
}

/// Emit an input bindings changed event.
pub fn emit_input_bindings_changed(input_map: &crate::core::input::InputMap) {
    emit_event("INPUT_BINDINGS_CHANGED", input_map);
}

/// Emit a physics changed event for an entity.
///
/// `emit_physics_on_selection` is gated on `selection.primary` and
/// `Changed<PhysicsData>`, so it reports neither an undo/redo of a NON-selected
/// entity nor a removal. Undo and redo reach the browser through
/// `bridge::component_resync::apply_component_resyncs` instead. There is no
/// `PHYSICS_REMOVED`: `UndoableAction::PhysicsChange` mutates `PhysicsData` in
/// place and no arm removes it, so such an event would be a name nothing emits.
pub fn emit_physics_changed(entity_id: &str, physics_data: &crate::core::physics::PhysicsData, enabled: bool) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct PhysicsPayload<'a> {
        entity_id: &'a str,
        enabled: bool,
        #[serde(flatten)]
        data: &'a crate::core::physics::PhysicsData,
    }

    emit_event("PHYSICS_CHANGED", &PhysicsPayload {
        entity_id,
        enabled,
        data: physics_data,
    });
}

/// Emit a debug physics toggle event.
pub fn emit_debug_physics_changed(enabled: bool) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct DebugPhysicsPayload {
        enabled: bool,
    }

    emit_event("DEBUG_PHYSICS_CHANGED", &DebugPhysicsPayload { enabled });
}

/// Emit a joint changed event for an entity.
///
/// REMOVAL does not come through here: the payload IS the flattened
/// `JointData`, so there is no field left to say "gone" — that is
/// `emit_joint_removed`. Undo and redo DO, via
/// `bridge::component_resync::apply_component_resyncs`, because
/// `emit_joint_on_selection` is gated on `selection.primary` and
/// `Changed<JointData>` and can see neither a write to a non-selected entity
/// nor a component that no longer exists.
///
/// `entity_id` is what makes that safe. Without it the listener wrote whatever
/// arrived into `primaryJoint`, so an undo touching a NON-selected entity put
/// that entity's joint in the selected entity's inspector — and the next edit
/// there wrote the foreign body back onto the selection. The wire now matches
/// a `QUERY_JOINTS_LIST` entry exactly, so both go through one parser (#9291).
pub fn emit_joint_changed(entity_id: &str, joint_data: &crate::core::physics::JointData) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct JointPayload<'a> {
        entity_id: &'a str,
        #[serde(flatten)]
        data: &'a crate::core::physics::JointData,
    }

    emit_event("JOINT_CHANGED", &JointPayload {
        entity_id,
        data: joint_data,
    });
}

/// Emit a joint removed event for an entity.
///
/// `JOINT_CHANGED` cannot express a removal: its payload IS the flattened
/// `JointData`, so there is no field left to say "gone". Mirrors
/// `emit_reverb_zone_removed`.
pub fn emit_joint_removed(entity_id: &str) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct JointRemovedPayload<'a> {
        entity_id: &'a str,
    }

    emit_event("JOINT_REMOVED", &JointRemovedPayload { entity_id });
}

/// Emit a scene exported event with the full JSON.
///
/// `request_id` echoes back the correlation token the caller passed to
/// `export_scene`, so a listener can tell its own answer from an export someone
/// else triggered (PF-1103). It is omitted from the payload entirely when the
/// caller supplied none — a listener reads `undefined` and falls back to
/// accepting the event, which is what keeps an uncorrelated caller working.
pub fn emit_scene_exported(json: &str, name: &str, request_id: Option<&str>) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct SceneExportedPayload<'a> {
        json: &'a str,
        name: &'a str,
        #[serde(skip_serializing_if = "Option::is_none")]
        request_id: Option<&'a str>,
    }

    emit_event(
        "SCENE_EXPORTED",
        &SceneExportedPayload { json, name, request_id },
    );
}

/// Emit a scene loaded event.
pub fn emit_scene_loaded(name: &str) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct SceneLoadedPayload<'a> {
        name: &'a str,
    }

    emit_event("SCENE_LOADED", &SceneLoadedPayload { name });
}

/// Emit an asset imported event.
pub fn emit_asset_imported(asset_id: &str, name: &str, kind: &str, file_size: u64) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct AssetImportedPayload<'a> {
        asset_id: &'a str,
        name: &'a str,
        kind: &'a str,
        file_size: u64,
    }

    emit_event("ASSET_IMPORTED", &AssetImportedPayload {
        asset_id,
        name,
        kind,
        file_size,
    });
}

/// Emit a texture the engine accepted but could not apply (#10399).
///
/// `load_texture` answers when the request is queued; `apply_texture_load`
/// decodes the image and assigns it a frame later, so a failure there - data
/// that is not base64, an image that does not decode, a target with no sprite
/// or material, a slot that does not exist - reaches the editor only through
/// this event, which it shows naming the file.
pub fn emit_texture_load_error(name: &str, entity_id: &str, slot: &str, reason: &str) {
    emit_event("TEXTURE_LOAD_ERROR", &serde_json::json!({
        "name": name,
        "entityId": entity_id,
        "slot": slot,
        "reason": reason,
    }));
}

/// A model passed every check and still could not be loaded: its entity shows nothing.
/// Bevy loads it later, so no command can answer with this. `reason` is for the person.
pub fn emit_model_load_failed(asset: &crate::core::asset_manager::AssetRef, reason: &str) {
    emit_event("MODEL_LOAD_FAILED", &serde_json::json!({
        "assetId": asset.asset_id,
        "name": asset.asset_name,
        "reason": reason,
    }));
}

/// The model of this name has cameras, which are not imported.
pub fn emit_model_cameras_left_out(name: &str) {
    emit_event("MODEL_CAMERAS_LEFT_OUT", &serde_json::json!({ "name": name }));
}

/// A sprite sheet was accepted, and not cut into frames: it, or the scene, has too many.
/// `name` is that of the object.
pub fn emit_sprite_sheet_left_whole(name: &str) {
    emit_event("SPRITE_SHEET_LEFT_WHOLE", &serde_json::json!({ "name": name }));
}

/// Emit the outcome of a `restore_asset`: `reason` is why it failed. The command only
/// answers that the request was queued.
pub fn emit_asset_restore_result(asset_id: &str, reason: Option<&str>) {
    match reason {
        None => emit_event("ASSET_RESTORED", &serde_json::json!({ "assetId": asset_id })),
        Some(reason) => emit_event(
            "ASSET_RESTORE_FAILED",
            &serde_json::json!({ "assetId": asset_id, "reason": reason }),
        ),
    }
}

/// Emit an asset deleted event.
pub fn emit_asset_deleted(asset_id: &str) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct AssetDeletedPayload<'a> {
        asset_id: &'a str,
    }

    emit_event("ASSET_DELETED", &AssetDeletedPayload { asset_id });
}

/// Emit an asset list event.
pub fn emit_asset_list(registry: &crate::core::asset_manager::AssetRegistry) {
    emit_event("ASSET_LIST", registry);
}

/// Emit a material changed event for the selected entity.
pub fn emit_material_changed(entity_id: &str, data: &crate::core::material::MaterialData) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct MaterialPayload<'a> {
        entity_id: &'a str,
        #[serde(flatten)]
        data: &'a crate::core::material::MaterialData,
    }

    emit_event("MATERIAL_CHANGED", &MaterialPayload {
        entity_id,
        data,
    });
}

/// Emit a script changed event for an entity.
pub fn emit_script_changed(entity_id: &str, script_data: Option<&crate::core::scripting::ScriptData>) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct ScriptPayload<'a> {
        entity_id: &'a str,
        script: Option<&'a crate::core::scripting::ScriptData>,
    }

    emit_event("SCRIPT_CHANGED", &ScriptPayload {
        entity_id,
        script: script_data,
    });
}

/// Emit an audio changed event for an entity.
///
/// `emit_audio_on_selection` is gated on `selection.primary` and
/// `Changed<AudioData>`, so it reports neither an undo/redo of a NON-selected
/// entity nor a removal. Both reach the browser through
/// `bridge::component_resync::apply_component_resyncs`, which passes `None` here
/// for a removal — no second event name is needed, because `audio` is already an
/// `Option` on the wire.
pub fn emit_audio_changed(entity_id: &str, audio_data: Option<&crate::core::audio::AudioData>) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct AudioPayload<'a> {
        entity_id: &'a str,
        audio: Option<&'a crate::core::audio::AudioData>,
    }

    emit_event("AUDIO_CHANGED", &AudioPayload {
        entity_id,
        audio: audio_data,
    });
}

/// Emit an audio playback event.
pub fn emit_audio_playback(
    entity_id: &str,
    action: &str,
    volume: Option<f32>,
    pitch: Option<f32>,
) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct AudioPlaybackPayload<'a> {
        entity_id: &'a str,
        action: &'a str,
        #[serde(skip_serializing_if = "Option::is_none")]
        volume: Option<f32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pitch: Option<f32>,
    }

    emit_event("AUDIO_PLAYBACK", &AudioPlaybackPayload {
        entity_id,
        action,
        volume,
        pitch,
    });
}

/// Emit an audio buses changed event with the full bus configuration.
pub fn emit_audio_buses_changed(config: &crate::core::audio::AudioBusConfig) {
    emit_event("AUDIO_BUSES_CHANGED", config);
}

/// Emit a particle changed event for an entity.
pub fn emit_particle_changed(
    entity_id: &str,
    particle_data: Option<&crate::core::particles::ParticleData>,
    enabled: bool,
) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct ParticlePayload<'a> {
        entity_id: &'a str,
        enabled: bool,
        particle: Option<&'a crate::core::particles::ParticleData>,
    }

    emit_event("PARTICLE_CHANGED", &ParticlePayload {
        entity_id,
        enabled,
        particle: particle_data,
    });
}

/// Emit an animation state changed event.
pub fn emit_animation_state_changed(state: &crate::core::animation::AnimationPlaybackState) {
    emit_event("ANIMATION_STATE_CHANGED", state);
}

/// Emit an animation list changed event (when clips are first discovered).
pub fn emit_animation_list_changed(state: &crate::core::animation::AnimationPlaybackState) {
    emit_event("ANIMATION_LIST_CHANGED", state);
}

/// Emit a shader effect changed event for an entity.
pub fn emit_shader_changed(entity_id: &str, data: Option<&crate::core::shader_effects::ShaderEffectData>) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct ShaderPayload<'a> {
        entity_id: &'a str,
        data: Option<&'a crate::core::shader_effects::ShaderEffectData>,
    }
    emit_event("SHADER_CHANGED", &ShaderPayload { entity_id, data });
}

/// Emit an animation clip changed event for an entity.
///
/// `ANIMATION_CLIP_CHANGED` had a browser handler and NO emitter — the inbound
/// half of the dead-vocabulary class, indistinguishable from an entity that
/// simply has no clip. The payload is the clip FLATTENED next to `entityId`,
/// which is the shape that handler has always read.
pub fn emit_animation_clip_changed(
    entity_id: &str,
    clip: &crate::core::animation_clip::AnimationClipData,
) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct AnimationClipPayload<'a> {
        entity_id: &'a str,
        #[serde(flatten)]
        clip: &'a crate::core::animation_clip::AnimationClipData,
    }

    emit_event("ANIMATION_CLIP_CHANGED", &AnimationClipPayload { entity_id, clip });
}

/// Emit an animation clip removed event for an entity.
///
/// The flattened `ANIMATION_CLIP_CHANGED` payload cannot say "gone" — every key
/// in it belongs to a clip that no longer exists.
pub fn emit_animation_clip_removed(entity_id: &str) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct AnimationClipRemovedPayload<'a> {
        entity_id: &'a str,
    }

    emit_event("ANIMATION_CLIP_REMOVED", &AnimationClipRemovedPayload { entity_id });
}

/// Emit a terrain changed event for an entity.
pub fn emit_terrain_changed(entity_id: &str, data: &crate::core::terrain::TerrainData) {
    // The event name and the payload struct both live in `core::terrain` so their
    // wire shape can be pinned by a native test -- this module is wasm32-only, so
    // a test here never runs.
    emit_event(
        crate::core::terrain::TERRAIN_CHANGED_EVENT,
        &crate::core::terrain::TerrainChangedPayload { entity_id, terrain_data: data },
    );
}

/// Emit a CSG operation completed event.
pub fn emit_csg_completed(entity_id: &str, name: &str, operation: crate::core::csg::CsgOperation, request_id: Option<&str>) {
    use crate::core::csg::CsgOperation;
    let op_str = match operation {
        CsgOperation::Union => "union",
        CsgOperation::Subtract => "subtract",
        CsgOperation::Intersect => "intersect",
    };
    emit_event("CSG_COMPLETED", &serde_json::json!({
        "entityId": entity_id,
        "name": name,
        "operation": op_str,
        "requestId": request_id,
    }));
}

/// Emit a CSG operation error event. The author reads `message`.
pub fn emit_csg_error(message: &str, request_id: Option<&str>) {
    emit_event("CSG_ERROR", &serde_json::json!({
        "message": message,
        "requestId": request_id,
    }));
}

/// Emit a procedural mesh created event.
pub fn emit_procedural_mesh_created(entity_id: &str, name: &str, operation: &str) {
    emit_event("PROCEDURAL_MESH_CREATED", &serde_json::json!({
        "entityId": entity_id,
        "name": name,
        "operation": operation,
    }));
}

/// Emit the procedural mesh event of a merge. `left_out` names the selected objects
/// without a shape: they are not in the result and are still in the scene. `gone` counts
/// the ids that name no object.
pub fn emit_meshes_combined(entity_id: &str, name: &str, left_out: &[String], gone: usize, request_id: Option<&str>) {
    emit_event("PROCEDURAL_MESH_CREATED", &serde_json::json!({
        "entityId": entity_id,
        "name": name,
        "operation": "combine",
        "leftOut": crate::core::mesh_refusals::first_names(left_out),
        "leftOutCount": left_out.len(),
        "goneCount": gone,
        "requestId": request_id,
    }));
}

/// Emit that a merge did nothing. The author reads `message`: see `core::mesh_refusals`.
pub fn emit_combine_refused(message: &str, request_id: Option<&str>) {
    emit_event("PROCEDURAL_MESH_ERROR", &serde_json::json!({
        "message": message,
        "operation": "combine",
        "requestId": request_id,
    }));
}

/// Emit a procedural mesh error event.
pub fn emit_procedural_mesh_error(message: &str) {
    emit_event("PROCEDURAL_MESH_ERROR", &serde_json::json!({
        "message": message,
    }));
}

/// Emit an array completed event.
pub fn emit_array_completed(source_id: &str, created_ids: &[String]) {
    emit_event("ARRAY_COMPLETED", &serde_json::json!({
        "sourceId": source_id,
        "createdIds": created_ids,
    }));
}

/// Emit a play tick event with all entity states for the script runtime.
/// One extra local player's evaluated input, mirrored per slot into the
/// play-tick payload so `forge.input.isPressed(action, player)` can resolve
/// either player's state at runtime. Player 0 stays the flat top-level
/// `pressed`/`axes`/… maps; this carries slots 1+ and is omitted entirely when
/// there is only one player, so a single-player tick is byte-for-byte unchanged.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct PlayerInputSlotPayload {
    pressed: std::collections::HashMap<String, bool>,
    just_pressed: std::collections::HashMap<String, bool>,
    just_released: std::collections::HashMap<String, bool>,
    axes: std::collections::HashMap<String, f32>,
}

/// Build the slot-1+ per-player input payload from `InputState::players`.
fn build_player_input_slots(
    input_state: &crate::core::input::InputState,
) -> std::collections::HashMap<u8, PlayerInputSlotPayload> {
    input_state
        .players
        .iter()
        .map(|(slot, actions)| {
            (
                *slot,
                PlayerInputSlotPayload {
                    pressed: actions.iter().map(|(k, v)| (k.clone(), v.pressed)).collect(),
                    just_pressed: actions.iter().map(|(k, v)| (k.clone(), v.just_pressed)).collect(),
                    just_released: actions.iter().map(|(k, v)| (k.clone(), v.just_released)).collect(),
                    axes: actions.iter().map(|(k, v)| (k.clone(), v.axis_value)).collect(),
                },
            )
        })
        .collect()
}

pub fn emit_play_tick(entities: &[(String, [f32; 3], [f32; 3], [f32; 3], String, String, f32)], input_state: &crate::core::input::InputState) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct EntityState {
        position: [f32; 3],
        rotation: [f32; 3],
        scale: [f32; 3],
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct EntityInfo {
        name: String,
        #[serde(rename = "type")]
        entity_type: String,
        collider_radius: f32,
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct PlayTickPayload {
        entities: std::collections::HashMap<String, EntityState>,
        entity_infos: std::collections::HashMap<String, EntityInfo>,
        input_state: InputStatePayload,
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct InputStatePayload {
        pressed: std::collections::HashMap<String, bool>,
        just_pressed: std::collections::HashMap<String, bool>,
        just_released: std::collections::HashMap<String, bool>,
        axes: std::collections::HashMap<String, f32>,
        #[serde(skip_serializing_if = "std::collections::HashMap::is_empty")]
        players: std::collections::HashMap<u8, PlayerInputSlotPayload>,
    }

    let mut entity_states = std::collections::HashMap::new();
    let mut entity_infos = std::collections::HashMap::new();

    for (id, pos, rot, scale, name, etype, collider_r) in entities {
        entity_states.insert(id.clone(), EntityState {
            position: *pos,
            rotation: *rot,
            scale: *scale,
        });
        entity_infos.insert(id.clone(), EntityInfo {
            name: name.clone(),
            entity_type: etype.clone(),
            collider_radius: *collider_r,
        });
    }

    let input_payload = InputStatePayload {
        pressed: input_state.actions.iter().map(|(k, v)| (k.clone(), v.pressed)).collect(),
        just_pressed: input_state.actions.iter().map(|(k, v)| (k.clone(), v.just_pressed)).collect(),
        just_released: input_state.actions.iter().map(|(k, v)| (k.clone(), v.just_released)).collect(),
        axes: input_state.actions.iter().map(|(k, v)| (k.clone(), v.axis_value)).collect(),
        players: build_player_input_slots(input_state),
    };

    emit_event("PLAY_TICK", &PlayTickPayload {
        entities: entity_states,
        entity_infos,
        input_state: input_payload,
    });
}

/// Emit a quality settings changed event.
pub fn emit_quality_changed(settings: &crate::core::quality::QualitySettings) {
    /// The profile plus whether its values differ from the standard profile of
    /// its `preset` label, so the editor can tell an imported nonstandard
    /// profile from the standard preset.
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct QualityChangedPayload<'a> {
        #[serde(flatten)]
        settings: &'a crate::core::quality::QualitySettings,
        custom: bool,
    }
    emit_event(
        "QUALITY_CHANGED",
        &QualityChangedPayload { settings, custom: settings.is_custom() },
    );
}

/// Emit a delta play-tick event.
///
/// Only includes entities that changed or are new (`changed`), entities that were
/// removed (`removed`), and the current input state. The JS runtime merges this
/// delta into its local entity-state cache rather than replacing it wholesale.
pub fn emit_play_tick_delta(
    changed: &[(String, [f32; 3], [f32; 3], [f32; 3], String, String, f32)],
    removed: &[String],
    input_state: &crate::core::input::InputState,
) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct EntityState {
        position: [f32; 3],
        rotation: [f32; 3],
        scale: [f32; 3],
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct EntityInfo {
        name: String,
        #[serde(rename = "type")]
        entity_type: String,
        collider_radius: f32,
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct PlayTickDeltaPayload {
        changed_entities: std::collections::HashMap<String, EntityState>,
        changed_entity_infos: std::collections::HashMap<String, EntityInfo>,
        removed_entity_ids: Vec<String>,
        input_state: InputStatePayload,
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct InputStatePayload {
        pressed: std::collections::HashMap<String, bool>,
        just_pressed: std::collections::HashMap<String, bool>,
        just_released: std::collections::HashMap<String, bool>,
        axes: std::collections::HashMap<String, f32>,
        #[serde(skip_serializing_if = "std::collections::HashMap::is_empty")]
        players: std::collections::HashMap<u8, PlayerInputSlotPayload>,
    }

    let mut changed_entities = std::collections::HashMap::new();
    let mut changed_entity_infos = std::collections::HashMap::new();

    for (id, pos, rot, scale, name, etype, collider_r) in changed {
        changed_entities.insert(id.clone(), EntityState {
            position: *pos,
            rotation: *rot,
            scale: *scale,
        });
        changed_entity_infos.insert(id.clone(), EntityInfo {
            name: name.clone(),
            entity_type: etype.clone(),
            collider_radius: *collider_r,
        });
    }

    let input_payload = InputStatePayload {
        pressed: input_state.actions.iter().map(|(k, v)| (k.clone(), v.pressed)).collect(),
        just_pressed: input_state.actions.iter().map(|(k, v)| (k.clone(), v.just_pressed)).collect(),
        just_released: input_state.actions.iter().map(|(k, v)| (k.clone(), v.just_released)).collect(),
        axes: input_state.actions.iter().map(|(k, v)| (k.clone(), v.axis_value)).collect(),
        players: build_player_input_slots(input_state),
    };

    emit_event("PLAY_TICK_DELTA", &PlayTickDeltaPayload {
        changed_entities,
        changed_entity_infos,
        removed_entity_ids: removed.to_vec(),
        input_state: input_payload,
    });
}

/// Emit a collision event (started or stopped).
pub fn emit_collision_event(entity_a: &str, entity_b: &str, started: bool) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct CollisionPayload<'a> {
        entity_a: &'a str,
        entity_b: &'a str,
        started: bool,
    }
    emit_event("COLLISION_EVENT", &CollisionPayload { entity_a, entity_b, started });
}

/// Emit a game component changed event for an entity.
pub fn emit_game_component_changed(entity_id: &str, components: &[crate::core::game_components::GameComponentData]) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct GameComponentPayload<'a> {
        entity_id: &'a str,
        components: &'a [crate::core::game_components::GameComponentData],
    }

    emit_event("GAME_COMPONENT_CHANGED", &GameComponentPayload {
        entity_id,
        components,
    });
}

/// Emit a character's grounded state when it changes.
///
/// Only changes are emitted — see `core::character_controller::diff_grounded`.
/// The web side mirrors these into the script sandbox so `forge.physics
/// .isGrounded(id)` can answer synchronously; without it a script has no way to
/// tell a jump from a fall, because the kinematic controller owns contact state
/// and nothing else on the JS side sees it (PF-1214).
pub fn emit_character_grounded(entity_id: &str, grounded: bool) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct GroundedPayload<'a> {
        entity_id: &'a str,
        grounded: bool,
    }

    emit_event("CHARACTER_GROUNDED_CHANGED", &GroundedPayload { entity_id, grounded });
}

/// Emit the list of characters the controller could not drive.
///
/// `manage_character_controller_lifecycle` skips a character that has no
/// collider — it cannot attach a kinematic controller without one — and records
/// the entity instead of failing loudly. Before PF-1214 nothing read that list,
/// so the creator pressed Play, the character stood still, and the one system
/// that knew why said nothing.
///
/// Emitted on change only, empty list included: an empty payload is how the UI
/// learns a previously-broken character was fixed and the warning can go away.
pub fn emit_character_controller_diagnostics(skipped_without_collider: &[String]) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct DiagnosticsPayload<'a> {
        skipped_without_collider: &'a [String],
    }

    emit_event(
        "CHARACTER_CONTROLLER_DIAGNOSTICS",
        &DiagnosticsPayload { skipped_without_collider },
    );
}

/// Emit a raycast result event.
pub fn emit_raycast_result(request_id: &str, hit_entity: Option<&str>, point: [f32; 3], distance: f32) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct RaycastPayload<'a> {
        request_id: &'a str,
        hit_entity: Option<&'a str>,
        point: [f32; 3],
        distance: f32,
    }
    emit_event("RAYCAST_RESULT", &RaycastPayload { request_id, hit_entity, point, distance });
}

/// Emit a game camera changed event.
///
/// The mode is flattened to the same wire form `set_game_camera` accepts — a `mode` string plus
/// sibling params. Serializing `GameCameraMode` directly would emit the externally-tagged
/// `{"ThirdPersonFollow": {...}}` object, which no JS consumer parses (`gameEvents.ts` reads
/// `mode` as a string), and would drop every mode-specific parameter on the floor.
pub fn emit_game_camera_changed(entity_id: &str, mode: &crate::core::game_camera::GameCameraMode, target_entity: &Option<String>) {
    let mut payload = serde_json::json!({
        "entityId": entity_id,
        "targetEntity": target_entity,
    });
    if let (Some(dst), Some(src)) = (payload.as_object_mut(), mode.to_flat().as_object()) {
        for (key, value) in src {
            dst.insert(key.clone(), value.clone());
        }
    }
    emit_event("GAME_CAMERA_CHANGED", &payload);
}

/// Emit that an entity no longer has a game camera.
pub fn emit_game_camera_removed(entity_id: &str) {
    emit_event("GAME_CAMERA_REMOVED", &serde_json::json!({ "entityId": entity_id }));
}

/// Emit an active game camera changed event. `None` means no camera is active.
pub fn emit_active_game_camera_changed(entity_id: Option<&str>) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct ActiveGameCameraPayload<'a> {
        entity_id: Option<&'a str>,
    }
    emit_event("ACTIVE_GAME_CAMERA_CHANGED", &ActiveGameCameraPayload { entity_id });
}

// ============================================================================
// 2D Physics Events
// ============================================================================

/// Emit a 2D physics changed event for an entity.
///
/// A removal goes through `emit_physics2d_removed`: this payload FLATTENS a
/// `Physics2dData` that no longer exists, and the undo arm used to paper over
/// that by sending `Physics2dData::default()` — which the browser then merged
/// onto its copy, so undoing the creation of a 2D body left a default body in
/// the store instead of none.
pub fn emit_physics2d_changed(entity_id: &str, physics_data: &crate::core::physics_2d::Physics2dData, enabled: bool) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Physics2dPayload<'a> {
        entity_id: &'a str,
        enabled: bool,
        #[serde(flatten)]
        data: &'a crate::core::physics_2d::Physics2dData,
    }

    emit_event("PHYSICS2D_CHANGED", &Physics2dPayload {
        entity_id,
        enabled,
        data: physics_data,
    });
}

/// Emit a 2D joint changed event for an entity.
///
/// Built through `PhysicsJoint2d::to_flat()` rather than by flattening the struct
/// with serde. `#[serde(rename_all)]` does not propagate through
/// `#[serde(flatten)]`, so a derived payload reaches the browser with snake_case
/// keys and a nested, externally-tagged PascalCase `joint_type` — a third
/// vocabulary for a surface that already had two too many, and one no consumer
/// could read. `to_flat` is the exact inverse of the `from_flat` that
/// `set_joint_2d` uses, and it is unit-tested in `core/` where the bridge is not
/// compiled (PF-1167).
pub fn emit_joint2d_changed(entity_id: &str, joint_data: &crate::core::physics_2d::PhysicsJoint2d) {
    let mut payload = joint_data.to_flat();
    if let Some(map) = payload.as_object_mut() {
        map.insert(
            "entityId".to_string(),
            serde_json::Value::String(entity_id.to_string()),
        );
    }
    emit_event("JOINT2D_CHANGED", &payload);
}

/// Emit a 2D physics removed event for an entity.
pub fn emit_physics2d_removed(entity_id: &str) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Physics2dRemovedPayload<'a> {
        entity_id: &'a str,
    }

    emit_event("PHYSICS2D_REMOVED", &Physics2dRemovedPayload { entity_id });
}

/// Emit a 2D joint removed event for an entity.
///
/// `JOINT2D_CHANGED` is built from `PhysicsJoint2d::to_flat()`, so like its 3D
/// sibling it cannot describe a joint that is gone.
pub fn emit_joint2d_removed(entity_id: &str) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Joint2dRemovedPayload<'a> {
        entity_id: &'a str,
    }

    emit_event("JOINT2D_REMOVED", &Joint2dRemovedPayload { entity_id });
}

/// Emit a 2D raycast hit event.
pub fn emit_raycast2d_hit(entity_id: &str, point_x: f32, point_y: f32, normal_x: f32, normal_y: f32, distance: f32) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Raycast2dHitPayload<'a> {
        entity_id: &'a str,
        point_x: f32,
        point_y: f32,
        normal_x: f32,
        normal_y: f32,
        distance: f32,
    }

    emit_event("RAYCAST2D_HIT", &Raycast2dHitPayload {
        entity_id,
        point_x,
        point_y,
        normal_x,
        normal_y,
        distance,
    });
}

/// Emit a 2D raycast miss event.
pub fn emit_raycast2d_miss() {
    #[derive(Serialize)]
    struct Raycast2dMissPayload {}

    emit_event("RAYCAST2D_MISS", &Raycast2dMissPayload {});
}

/// Emit a skeleton2d updated event.
pub fn emit_skeleton2d_updated(entity_id: &str, data: &crate::core::skeleton2d::SkeletonData2d, enabled: bool) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Skeleton2dPayload<'a> {
        entity_id: &'a str,
        data: &'a crate::core::skeleton2d::SkeletonData2d,
        enabled: bool,
    }

    emit_event("SKELETON2D_UPDATED", &Skeleton2dPayload {
        entity_id,
        data,
        enabled,
    });
}

/// Emit a skeletal animation 2D playing event.
pub fn emit_skeletal_animation2d_playing(entity_id: &str, animation_name: &str) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct SkeletalAnimation2dPlayingPayload<'a> {
        entity_id: &'a str,
        animation_name: &'a str,
    }

    emit_event("SKELETAL_ANIMATION2D_PLAYING", &SkeletalAnimation2dPlayingPayload {
        entity_id,
        animation_name,
    });
}

/// Emit the skeletal animation 2D clip an entity holds. Sent whenever the
/// component changes, which includes every clip a loaded scene restores, so the
/// browser's mirror matches what a save will write (#10498).
#[cfg(not(feature = "runtime"))]
pub fn emit_skeletal_animation2d_updated(
    entity_id: &str,
    animation: &crate::core::skeletal_animation2d::SkeletalAnimation2d,
) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct SkeletalAnimation2dUpdatedPayload<'a> {
        entity_id: &'a str,
        animation: &'a crate::core::skeletal_animation2d::SkeletalAnimation2d,
    }

    emit_event("SKELETAL_ANIMATION2D_UPDATED", &SkeletalAnimation2dUpdatedPayload {
        entity_id,
        animation,
    });
}

/// Emit that an entity no longer holds a skeletal animation 2D clip (#10498).
#[cfg(not(feature = "runtime"))]
pub fn emit_skeletal_animation2d_removed(entity_id: &str) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct SkeletalAnimation2dRemovedPayload<'a> {
        entity_id: &'a str,
    }

    emit_event("SKELETAL_ANIMATION2D_REMOVED", &SkeletalAnimation2dRemovedPayload { entity_id });
}

/// Emit a skeleton2d skin changed event.
pub fn emit_skeleton2d_skin_changed(entity_id: &str, skin_name: &str) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Skeleton2dSkinChangedPayload<'a> {
        entity_id: &'a str,
        skin_name: &'a str,
    }

    emit_event("SKELETON2D_SKIN_CHANGED", &Skeleton2dSkinChangedPayload {
        entity_id,
        skin_name,
    });
}

/// Emit a reverb zone changed event for an entity.
pub fn emit_reverb_zone_changed(entity_id: &str, data: &crate::core::reverb_zone::ReverbZoneData, enabled: bool) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct ReverbZonePayload<'a> {
        entity_id: &'a str,
        enabled: bool,
        #[serde(flatten)]
        data: &'a crate::core::reverb_zone::ReverbZoneData,
    }

    emit_event("REVERB_ZONE_CHANGED", &ReverbZonePayload {
        entity_id,
        enabled,
        data,
    });
}

/// Emit a sprite changed event for an entity.
pub fn emit_sprite_changed(entity_id: &str, sprite_data: Option<&crate::core::sprite::SpriteData>) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct SpritePayload<'a> {
        entity_id: &'a str,
        sprite: Option<&'a crate::core::sprite::SpriteData>,
    }

    emit_event("SPRITE_CHANGED", &SpritePayload {
        entity_id,
        sprite: sprite_data,
    });
}

/// Emit an entity's sprite sheet, animator and state machine. The fields are named as
/// in a saved scene, so the browser reads both with the same code.
pub fn emit_sprite_animation_changed(
    entity_id: &str,
    sheet: Option<crate::core::sprite::SpriteSheetData>,
    animator: Option<crate::core::sprite::SpriteAnimatorData>,
    machine: Option<crate::core::sprite::AnimationStateMachineData>,
) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct SpriteAnimationPayload<'a> {
        entity_id: &'a str,
        sprite_sheet_data: Option<crate::core::sprite::SpriteSheetData>,
        sprite_animator_data: Option<crate::core::sprite::SpriteAnimatorData>,
        animation_state_machine_data: Option<crate::core::sprite::AnimationStateMachineData>,
    }

    emit_event("SPRITE_ANIMATION_CHANGED", &SpriteAnimationPayload {
        entity_id,
        sprite_sheet_data: sheet,
        sprite_animator_data: animator,
        animation_state_machine_data: machine,
    });
}

/// Emit a tilemap changed event for an entity.
pub fn emit_tilemap_changed(entity_id: &str, tilemap_data: Option<&crate::core::tilemap::TilemapData>) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct TilemapPayload<'a> {
        entity_id: &'a str,
        tilemap: Option<&'a crate::core::tilemap::TilemapData>,
    }

    emit_event("TILEMAP_CHANGED", &TilemapPayload {
        entity_id,
        tilemap: tilemap_data,
    });
}

/// Emit a skeleton 2D removed event.
///
/// `SKELETON2D_UPDATED` cannot express a removal: it requires a `&SkeletonData2d`
/// that no longer exists, and the browser handler bails on a rig it cannot parse,
/// so a payload-less update would be silently dropped and one carrying the old rig
/// would re-add it.
pub fn emit_skeleton2d_removed(entity_id: &str) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Skeleton2dRemovedPayload<'a> {
        entity_id: &'a str,
    }

    emit_event("SKELETON2D_REMOVED", &Skeleton2dRemovedPayload { entity_id });
}

/// Emit a reverb zone removed event.
pub fn emit_reverb_zone_removed(entity_id: &str) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct ReverbZoneRemovedPayload<'a> {
        entity_id: &'a str,
    }

    emit_event("REVERB_ZONE_REMOVED", &ReverbZoneRemovedPayload { entity_id });
}

/// Emit the project's dimension after `apply_project_type_changes` processed a
/// request (#10227). Flat payload, `{ projectType: "2d" | "3d" }` — the same
/// spelling as the `set_project_type` command and the web store, so
/// `spriteSlice.projectType` can take it verbatim.
pub fn emit_project_type_changed(project_type: crate::core::project_type::ProjectType) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct ProjectTypePayload<'a> {
        project_type: &'a str,
    }

    emit_event(
        "PROJECT_TYPE_CHANGED",
        &ProjectTypePayload { project_type: project_type.wire_name() },
    );
}

/// Emit a camera 2D state changed event.
pub fn emit_camera_2d_changed(data: &crate::core::camera_2d::Camera2dData) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Camera2dPayload {
        zoom: f32,
        pixel_perfect: bool,
        bounds: Option<Camera2dBoundsPayload>,
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Camera2dBoundsPayload {
        min_x: f32,
        max_x: f32,
        min_y: f32,
        max_y: f32,
    }

    emit_event("CAMERA_2D_CHANGED", &Camera2dPayload {
        zoom: data.zoom,
        pixel_perfect: data.pixel_perfect,
        bounds: data.bounds.as_ref().map(|b| Camera2dBoundsPayload {
            min_x: b.min_x,
            max_x: b.max_x,
            min_y: b.min_y,
            max_y: b.max_y,
        }),
    });
}

/// Emit a LOD level changed event for an entity.
pub fn emit_lod_changed(entity_id: &str, current_lod: u8, distances: &[f32; 3]) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct LodChangedPayload<'a> {
        entity_id: &'a str,
        current_lod: u8,
        distances: &'a [f32; 3],
    }

    emit_event("LOD_CHANGED", &LodChangedPayload { entity_id, current_lod, distances });
}

/// Emit performance stats with full metrics.
pub fn emit_performance_stats(
    fps: f32,
    frame_time_ms: f32,
    entity_count: u32,
    triangle_count: u32,
    draw_call_estimate: u32,
    wasm_heap_bytes: u64,
    mesh_memory_bytes: u64,
) {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct PerformanceStatsPayload {
        fps: f32,
        frame_time_ms: f32,
        entity_count: u32,
        triangle_count: u32,
        draw_call_estimate: u32,
        wasm_heap_bytes: u64,
        mesh_memory_bytes: u64,
    }

    emit_event("PERFORMANCE_STATS", &PerformanceStatsPayload {
        fps,
        frame_time_ms,
        entity_count,
        triangle_count,
        draw_call_estimate,
        wasm_heap_bytes,
        mesh_memory_bytes,
    });
}

/// Emit a custom WGSL source changed event.
pub fn emit_custom_wgsl_source_changed(source: &crate::core::custom_wgsl::CustomWgslSource) {
    emit_event("CUSTOM_WGSL_SOURCE_CHANGED", source);
}

/// Emit a render-error report (#8887). The payload is
/// `core::render_errors::RenderErrorReport`, serialized camelCase:
/// `{ errorClass, outcome, detail, occurrence }`.
pub fn emit_render_error(report: &crate::core::render_errors::RenderErrorReport) {
    emit_event("RENDER_ERROR", report);
}

/// Report a kind of command that met a deleted object (#10721): `{ command }`, which is
/// made of type names of the engine and holds nothing of the scene.
pub fn emit_command_error(command: &str) {
    emit_event("COMMAND_ERROR", &serde_json::json!({ "command": command }));
}
