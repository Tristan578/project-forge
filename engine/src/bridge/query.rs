//! Query processing systems for the bridge layer.

use bevy::prelude::*;
use crate::core::{
    entity_id::EntityId,
    entity_id::EntityName,
    material::MaterialData,
    lighting::LightData,
    physics::{PhysicsData, PhysicsEnabled},
    scripting::ScriptData,
    audio::{AudioData, AudioBusConfig},
    reverb_zone::{ReverbZoneData, ReverbZoneEnabled},
    shader_effects::ShaderEffectData,
    particles::{ParticleData, ParticleEnabled},
    terrain::TerrainData,
    quality::QualitySettings,
    history::{HistoryStack, UndoableAction},
    selection::Selection,
    pending_commands::PendingCommands,
    engine_mode::EngineMode,
    input::{InputMap, InputState},
    asset_manager::AssetRegistry,
    post_processing::PostProcessingSettings,
    animation::AnimationRegistry,
};
// `JointData` serves `process_joint_queries`, which runs in both builds since
// #9550 (the joint commands were always dispatchable in a runtime build; only
// their drains and readers were editor-gated).
use crate::core::physics::JointData;
use super::{
    events,
    scene_graph::SceneGraphCache,
};

/// Process query requests from MCP and emit response events.
pub(super) fn process_query_requests(
    mut pending: ResMut<PendingCommands>,
    selection: Res<Selection>,
    scene_cache: Res<SceneGraphCache>,
    engine_mode: Res<EngineMode>,
    input_map: Res<InputMap>,
    input_state: Res<InputState>,
    asset_registry: Res<AssetRegistry>,
    post_processing_settings: Res<PostProcessingSettings>,
    bus_config: Res<AudioBusConfig>,
    query_entities: Query<(
        &EntityId,
        Option<&EntityName>,
        &Transform,
        Option<&MaterialData>,
        Option<&LightData>,
        Option<&PhysicsData>,
        Option<&PhysicsEnabled>,
        Option<&ScriptData>,
    )>,
    audio_query: Query<(Entity, &EntityId, Option<&AudioData>)>,
    particle_q: Query<(&EntityId, Option<&ParticleData>, Option<&ParticleEnabled>)>,
    shader_data_query: Query<(&EntityId, Option<&ShaderEffectData>)>,
    animation_registry: Res<AnimationRegistry>,
    animation_player_query: Query<&AnimationPlayer>,
    camera_query: Query<&bevy_panorbit_camera::PanOrbitCamera>,
) {
    use crate::core::pending_commands::QueryRequest;

    // Take only the requests this system handles; leave the rest for dedicated handlers
    // (sprite, terrain, quality, reverb zone, etc.) that run as separate systems.
    let mut handled = Vec::new();
    let mut remaining = Vec::new();
    for request in pending.query_requests.drain(..) {
        match &request {
            QueryRequest::SpriteSheetState { .. }
            | QueryRequest::SpriteAnimatorState { .. }
            | QueryRequest::TerrainState { .. }
            | QueryRequest::QualitySettings
            | QueryRequest::ReverbZoneState { .. }
            | QueryRequest::ListJoints
            | QueryRequest::ListJoints2d
            | QueryRequest::Joint2dState { .. }
            | QueryRequest::Physics2dState { .. }
            | QueryRequest::GameComponentState { .. }
            | QueryRequest::GameCameraState { .. }
            | QueryRequest::Skeleton2dState { .. }
            | QueryRequest::SpriteState { .. }
            | QueryRequest::Camera2dState
            | QueryRequest::ObjectState { .. }
            | QueryRequest::PlayState => {
                remaining.push(request);
            }
            _ => {
                handled.push(request);
            }
        }
    }
    pending.query_requests = remaining;

    for request in handled {
        match request {
            QueryRequest::SceneGraph => {
                // Emit the cached scene graph
                events::emit_event("QUERY_SCENE_GRAPH", &scene_cache.data);
            }
            QueryRequest::Selection => {
                #[derive(serde::Serialize)]
                #[serde(rename_all = "camelCase")]
                struct SelectionResponse {
                    selected_ids: Vec<String>,
                    primary_id: Option<String>,
                }
                events::emit_event("QUERY_SELECTION", &SelectionResponse {
                    selected_ids: selection.selected_ids(),
                    primary_id: selection.primary_id.clone(),
                });
            }
            QueryRequest::EntityDetails { entity_id } => {
                #[derive(serde::Serialize)]
                #[serde(rename_all = "camelCase")]
                struct EntityDetails {
                    entity_id: String,
                    name: Option<String>,
                    position: [f32; 3],
                    rotation: [f32; 3],
                    scale: [f32; 3],
                    material: Option<MaterialData>,
                    light: Option<LightData>,
                    physics: Option<PhysicsData>,
                    physics_enabled: bool,
                }

                for (eid, ename, transform, mat, light, physics, phys_enabled, _script) in query_entities.iter() {
                    if eid.0 == entity_id {
                        let (rx, ry, rz) = transform.rotation.to_euler(bevy::math::EulerRot::XYZ);
                        events::emit_event("QUERY_ENTITY_DETAILS", &EntityDetails {
                            entity_id: eid.0.clone(),
                            name: ename.map(|n| n.0.clone()),
                            position: [transform.translation.x, transform.translation.y, transform.translation.z],
                            rotation: [rx.to_degrees(), ry.to_degrees(), rz.to_degrees()],
                            scale: [transform.scale.x, transform.scale.y, transform.scale.z],
                            material: mat.cloned(),
                            light: light.cloned(),
                            physics: physics.cloned(),
                            physics_enabled: phys_enabled.is_some(),
                        });
                        break;
                    }
                }
            }
            QueryRequest::CameraState => {
                #[derive(serde::Serialize)]
                #[serde(rename_all = "camelCase")]
                struct CameraStateResponse {
                    yaw: f32,
                    pitch: f32,
                    radius: f32,
                    focus: [f32; 3],
                }

                if let Ok(cam) = camera_query.single() {
                    events::emit_event("QUERY_CAMERA_STATE", &CameraStateResponse {
                        yaw: cam.yaw.unwrap_or(0.0),
                        pitch: cam.pitch.unwrap_or(0.0),
                        radius: cam.radius.unwrap_or(10.0),
                        focus: [cam.focus.x, cam.focus.y, cam.focus.z],
                    });
                }
            }
            QueryRequest::EngineMode => {
                #[derive(serde::Serialize)]
                #[serde(rename_all = "camelCase")]
                struct EngineModeResponse {
                    mode: String,
                }

                events::emit_event("ENGINE_MODE", &EngineModeResponse {
                    mode: engine_mode.as_str().to_string(),
                });
            }
            QueryRequest::InputBindings => {
                events::emit_event("QUERY_INPUT_BINDINGS", &*input_map);
            }
            QueryRequest::InputState => {
                events::emit_event("QUERY_INPUT_STATE", &*input_state);
            }
            QueryRequest::AssetList => {
                events::emit_asset_list(&asset_registry);
            }
            QueryRequest::PhysicsState { entity_id } => {
                for (eid, _, _, _, _, physics, phys_enabled, _script) in query_entities.iter() {
                    if eid.0 == entity_id {
                        if let Some(physics_data) = physics {
                            events::emit_physics_changed(&entity_id, physics_data, phys_enabled.is_some());
                        }
                        break;
                    }
                }
            }
            QueryRequest::ScriptData { entity_id } => {
                for (eid, _, _, _, _, _, _, script_data) in query_entities.iter() {
                    if eid.0 == entity_id {
                        events::emit_script_changed(&entity_id, script_data);
                        break;
                    }
                }
            }
            QueryRequest::AudioData { entity_id } => {
                for (_entity, eid, audio_data) in audio_query.iter() {
                    if eid.0 == entity_id {
                        events::emit_audio_changed(&entity_id, audio_data);
                        break;
                    }
                }
            }
            QueryRequest::ReverbZoneState { entity_id: _ } => {
                // Note: reverb zone query handled in separate process_reverb_zone_queries to avoid param limit
            }
            QueryRequest::ScriptTemplates => {
                #[derive(serde::Serialize)]
                #[serde(rename_all = "camelCase")]
                struct TemplateList {
                    templates: Vec<String>,
                }

                events::emit_event("QUERY_SCRIPT_TEMPLATES", &TemplateList {
                    templates: vec![
                        "character_controller".to_string(),
                        "collectible".to_string(),
                        "rotating_object".to_string(),
                        "follow_camera".to_string(),
                    ],
                });
            }
            QueryRequest::PostProcessingState => {
                events::emit_event("QUERY_POST_PROCESSING", &*post_processing_settings);
            }
            QueryRequest::AudioBuses => {
                events::emit_event("QUERY_AUDIO_BUSES", &*bus_config);
            }
            QueryRequest::ParticleState { entity_id } => {
                for (eid, pd, pe) in particle_q.iter() {
                    if eid.0 == entity_id {
                        events::emit_particle_changed(&entity_id, pd, pe.is_some());
                        break;
                    }
                }
            }
            QueryRequest::AnimationState { entity_id } => {
                if let Some(state) = super::animation::build_animation_state(&entity_id, &animation_registry, &animation_player_query) {
                    events::emit_animation_state_changed(&state);
                }
            }
            QueryRequest::AnimationGraph { entity_id } => {
                if let Some(entry) = animation_registry.entries.get(&entity_id) {
                    if let Ok(player) = animation_player_query.get(entry.player_entity) {
                        let graph_state = crate::core::animation::graph_state(&entity_id, entry, &player);
                        events::emit_event("QUERY_ANIMATION_GRAPH", &graph_state);
                    }
                }
            }
            QueryRequest::ShaderData { entity_id } => {
                for (eid, shader_data) in shader_data_query.iter() {
                    if eid.0 == entity_id {
                        events::emit_shader_changed(&entity_id, shader_data);
                        break;
                    }
                }
            }
            QueryRequest::QualitySettings => {
                // Handled by process_quality_queries system to avoid system parameter limit
            }
            QueryRequest::TerrainState { .. } => {
                // Handled by process_terrain_queries system to avoid system parameter limit
            }
            QueryRequest::ListJoints => {
                // Handled by process_joint_queries system to avoid system parameter limit
            }
            QueryRequest::ListJoints2d | QueryRequest::Joint2dState { .. } => {
                // Handled by process_joint2d_queries; left in `remaining` above, so
                // this arm exists only for exhaustiveness.
            }
            QueryRequest::GameComponentState { .. } => {
                // Handled by process_game_component_queries system to avoid system parameter limit
            }
            QueryRequest::AnimationClipState { .. } => {
                // Animation clip state is emitted via selection events and other apply systems
            }
            QueryRequest::Physics2dState { .. } => {
                // Handled by physics::handle_physics2d_query; see `remaining` above.
            }
            QueryRequest::GameCameraState { .. } => {
                // Handled by game::process_game_camera_queries; see `remaining` above.
            }
            QueryRequest::SpriteState { .. } => {
                // Handled by sprite::handle_sprite_and_camera2d_queries; see `remaining` above.
            }
            QueryRequest::Camera2dState => {
                // Handled by sprite::handle_sprite_and_camera2d_queries; see `remaining` above.
            }
            QueryRequest::Skeleton2dState { .. } => {
                // Handled by skeleton2d::handle_skeleton2d_query; see `remaining` above.
            }
            QueryRequest::SpriteSheetState { .. } => {
                // Handled by sprite::handle_sprite_sheet_state_queries
            }
            QueryRequest::SpriteAnimatorState { .. } => {
                // Handled by sprite::handle_sprite_animator_state_queries
            }
            QueryRequest::ObjectState { .. } => {
                // Handled by process_object_state_queries, after the commands of the frame.
            }
            QueryRequest::PlayState => {
                // Handled by process_play_state_queries system to avoid system parameter limit
            }
            QueryRequest::GameComponentTypes => {
                // Static list of all available game component type names
                let types_json = serde_json::json!({
                    "types": [
                        "character_controller",
                        "health",
                        "collectible",
                        "damage_zone",
                        "checkpoint",
                        "teleporter",
                        "moving_platform",
                        "trigger_zone",
                        "spawner",
                        "follower",
                        "projectile",
                        "win_condition",
                        "dialogue_trigger"
                    ]
                });
                events::emit_event("QUERY_GAME_COMPONENT_TYPES", &types_json.to_string());
            }
        }
    }
}

/// Answer `get_object_state`. In `Last`, so that the answer has what the commands sent
/// before the question did, also those that `Commands` carried out.
pub(super) fn process_object_state_queries(world: &mut World) {
    use crate::core::pending_commands::QueryRequest;

    let requests = world
        .resource_mut::<PendingCommands>()
        .take_queries(|r| matches!(r, QueryRequest::ObjectState { .. }));
    for request in requests {
        if let QueryRequest::ObjectState { entity_id, request_id } = request {
            let mut state = crate::core::object_state::object_state(world, &entity_id);
            state["requestId"] = serde_json::Value::String(request_id);
            events::emit_event("OBJECT_STATE", &state);
        }
    }
}

/// Process query_play_state requests separately to stay under 16 system parameter limit.
pub(super) fn process_play_state_queries(
    mut pending: ResMut<PendingCommands>,
    engine_mode: Res<EngineMode>,
    play_state_query: Query<(&EntityId, Option<&EntityName>, &Transform)>,
) {
    use crate::core::pending_commands::QueryRequest;

    if pending.take_queries(|r| matches!(r, QueryRequest::PlayState)).is_empty() {
        return;
    }

    if !engine_mode.is_playing() && !matches!(*engine_mode, EngineMode::Paused) {
        events::emit_event("QUERY_PLAY_STATE_ERROR", &serde_json::json!({
            "error": "query_play_state is only available in Play or Paused mode",
            "engineMode": engine_mode.as_str(),
        }));
        return;
    }

    #[derive(serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    struct EntityPlayState {
        id: String,
        name: String,
        position: [f32; 3],
        rotation: [f32; 4],
        scale: [f32; 3],
    }

    #[derive(serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    struct PlayStateResponse {
        entities: Vec<EntityPlayState>,
        entity_count: usize,
        engine_mode: String,
    }

    let entities: Vec<EntityPlayState> = play_state_query.iter()
        .map(|(eid, ename, transform)| {
            let quat = transform.rotation;
            EntityPlayState {
                id: eid.0.clone(),
                name: ename.map(|n| n.0.clone()).unwrap_or_default(),
                position: [transform.translation.x, transform.translation.y, transform.translation.z],
                rotation: [quat.x, quat.y, quat.z, quat.w],
                scale: [transform.scale.x, transform.scale.y, transform.scale.z],
            }
        })
        .collect();

    let entity_count = entities.len();
    events::emit_event("QUERY_PLAY_STATE", &PlayStateResponse {
        entities,
        entity_count,
        engine_mode: engine_mode.as_str().to_string(),
    });
}

/// Process terrain query requests separately to stay under 16 system parameter limit.
pub(super) fn process_terrain_queries(
    mut pending: ResMut<PendingCommands>,
    terrain_query: Query<(&EntityId, Option<&TerrainData>)>,
) {
    use crate::core::pending_commands::QueryRequest;

    let requests = pending.take_queries(|req| matches!(req, QueryRequest::TerrainState { .. }));

    for request in requests {
        if let QueryRequest::TerrainState { entity_id } = request {
            for (eid, terrain_data) in terrain_query.iter() {
                if eid.0 == entity_id {
                    if let Some(terrain) = terrain_data {
                        events::emit_terrain_changed(&entity_id, terrain);
                    }
                    break;
                }
            }
        }
    }
}

/// Process quality query requests separately to stay under 16 system parameter limit.
pub(super) fn process_quality_queries(
    mut pending: ResMut<PendingCommands>,
    quality_settings: Res<QualitySettings>,
) {
    use crate::core::pending_commands::QueryRequest;

    if !pending.take_queries(|r| matches!(r, QueryRequest::QualitySettings)).is_empty() {
        events::emit_quality_changed(&quality_settings);
    }
}

/// Re-report the quality profile whenever the `QualitySettings` resource changes.
///
/// The per-command emit was removed from `apply_quality_presets`; this single
/// change-detection emitter now covers EVERY writer of the resource — preset
/// commands, undo/redo (whose arms live in `core/` and cannot emit) and scene
/// load/reset — so the browser's `qualityPreset` mirror never lags the engine.
/// Unlike a re-queried resync it reads the live resource, which is safe because
/// resource writes (via `ResMut`) are immediate, not deferred like `Commands`.
/// `is_changed()` is also true the first frame the resource is added, which
/// harmlessly re-affirms the default profile the store already holds.
pub(super) fn emit_quality_on_change(quality: Res<QualitySettings>) {
    if quality.is_changed() {
        events::emit_quality_changed(&quality);
    }
}

/// Re-report the settings of the scene whenever one changes, whoever wrote it: a command, or
/// undo and redo, which live in `core/` and cannot emit.
#[cfg(not(feature = "runtime"))]
pub(super) fn emit_settings_on_change(
    ambient: Res<GlobalAmbientLight>,
    environment: Res<crate::core::environment::EnvironmentSettings>,
    effects: Res<PostProcessingSettings>,
    controls: Res<InputMap>,
) {
    if ambient.is_changed() {
        let color = ambient.color.to_linear();
        events::emit_ambient_light_changed([color.red, color.green, color.blue], ambient.brightness);
    }
    if environment.is_changed() {
        events::emit_environment_changed(&environment);
    }
    if effects.is_changed() {
        events::emit_post_processing_changed(&effects);
    }
    if controls.is_changed() {
        events::emit_input_bindings_changed(&controls);
    }
}

/// System that applies quality preset requests.
///
/// Records an undo entry so a preset change (manual UI or in-app AI — both
/// arrive here through the one `set_quality_preset` command) can be reverted,
/// and does NOT emit here: the mirror re-report is `emit_quality_on_change`,
/// which watches `Changed<QualitySettings>` and so covers this write, the
/// undo/redo arms and scene load/reset with one emitter.
pub(super) fn apply_quality_presets(
    mut pending: ResMut<PendingCommands>,
    mut quality: ResMut<QualitySettings>,
    mut history: ResMut<HistoryStack>,
) {
    for request in pending.quality_preset_requests.drain(..) {
        if let Some(preset) = crate::core::quality::QualitySettings::parse_preset(&request.preset) {
            let new_settings = crate::core::quality::QualitySettings::from_preset(preset);
            // Skip a no-op re-selection of the current preset: it would leave a
            // phantom undo step that reverts nothing.
            if new_settings == *quality {
                continue;
            }
            let old_settings = quality.clone();
            *quality = new_settings.clone();
            history.push(UndoableAction::QualityChange { old_settings, new_settings });
            tracing::info!("Applied quality preset: {}", request.preset);
        }
    }
}

/// Process reverb zone query requests separately to stay under 16 system parameter limit.
pub(super) fn process_reverb_zone_queries(
    mut pending: ResMut<PendingCommands>,
    reverb_zone_query: Query<(&EntityId, Option<&ReverbZoneData>, Option<&ReverbZoneEnabled>)>,
) {
    use crate::core::pending_commands::QueryRequest;

    let requests = pending.take_queries(|req| matches!(req, QueryRequest::ReverbZoneState { .. }));

    for request in requests {
        if let QueryRequest::ReverbZoneState { entity_id } = request {
            for (eid, reverb_zone_data, rz_enabled) in reverb_zone_query.iter() {
                if eid.0 == entity_id {
                    if let Some(data) = reverb_zone_data {
                        events::emit_reverb_zone_changed(&entity_id, data, rz_enabled.is_some());
                    }
                    break;
                }
            }
        }
    }
}

/// Process 2D joint query requests (editor-only).
///
/// One system answers both names because they read the same component. The
/// per-entity reply goes out on the existing `JOINT2D_CHANGED` channel, which
/// `hooks/events/physicsEvents.ts` already parses into the store — a second wire
/// shape for a single joint would be a third vocabulary for a surface that has
/// had two too many for its whole life (PF-1167).
///
/// An entity with no `PhysicsJoint2d` emits nothing. That is deliberate: the
/// alternative is a null payload the store would have to distinguish from a real
/// joint, and every other per-entity query here answers the same way.
pub(super) fn process_joint2d_queries(
    mut pending: ResMut<PendingCommands>,
    joint_query: Query<(&EntityId, &crate::core::physics_2d::PhysicsJoint2d)>,
) {
    use crate::core::pending_commands::QueryRequest;

    // `take_queries` and never `drain(..).filter(..)`, which discards every
    // request this system does not own along with the ones it does.
    let requests = pending
        .take_queries(|r| matches!(r, QueryRequest::ListJoints2d | QueryRequest::Joint2dState { .. }));

    for request in requests {
        match request {
            QueryRequest::ListJoints2d => {
                // Payload assembly lives in `core::physics_2d` so it is reachable
                // by native `cargo test`; this bridge system is wasm32-only.
                let owned: Vec<(String, &crate::core::physics_2d::PhysicsJoint2d)> =
                    joint_query.iter().map(|(eid, joint)| (eid.0.clone(), joint)).collect();
                let joints = crate::core::physics_2d::joints2d_list_payload(
                    owned.iter().map(|(id, joint)| (id.as_str(), *joint)),
                );
                events::emit_event(
                    crate::core::physics_2d::QUERY_JOINTS2D_LIST_EVENT,
                    &joints,
                );
            }
            QueryRequest::Joint2dState { entity_id } => {
                if let Some((_, joint)) = joint_query.iter().find(|(eid, _)| eid.0 == entity_id) {
                    events::emit_joint2d_changed(&entity_id, joint);
                }
            }
            _ => {}
        }
    }
}

/// Process joint list query requests.
pub(super) fn process_joint_queries(
    mut pending: ResMut<PendingCommands>,
    joint_query: Query<(&EntityId, &JointData)>,
) {
    use crate::core::pending_commands::QueryRequest;

    if !pending.take_queries(|r| matches!(r, QueryRequest::ListJoints)).is_empty() {
        #[derive(serde::Serialize)]
        #[serde(rename_all = "camelCase")]
        struct JointInfo {
            entity_id: String,
            #[serde(flatten)]
            joint_data: JointData,
        }

        let joints: Vec<JointInfo> = joint_query.iter()
            .map(|(eid, jd)| JointInfo {
                entity_id: eid.0.clone(),
                joint_data: jd.clone(),
            })
            .collect();

        events::emit_event("QUERY_JOINTS_LIST", &joints);
    }
}
