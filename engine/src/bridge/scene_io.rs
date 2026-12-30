//! Scene import/export and asset loading systems.
//!
//! `apply_scene_load` is compiled in EVERY build: an exported game hands its
//! scene to the runtime engine through `load_scene` and nothing else (#10195).
//! The rest of the import/export surface is editor-only.

// Payload ceilings and format gates for the editor-only import paths. They
// live in `core::asset_import_guard` (always compiled: the command handlers
// enforce them first, #10396) and are read here from exactly one
// `#[cfg(not(feature = "runtime"))]` system each, so this `use` carries the
// same gate — a `runtime` build never parses a glTF blob or a texture blob
// handed in from the shell. (A scene it does parse; see `apply_scene_load`.)
#[cfg(not(feature = "runtime"))]
use crate::core::asset_import_guard::{self, MAX_GLTF_BASE64_LEN, MAX_TEXTURE_BASE64_LEN};

use std::collections::HashSet;

use bevy::prelude::*;

// What the two always-compiled systems need: `apply_gltf_scene_spawn` takes
// `EntityType`; `apply_scene_load` takes the resources a scene file writes
// and the snapshot type it spawns from (#10195).
use crate::core::engine_mode::{EngineMode, SceneSnapshot};
use crate::core::{
    asset_manager::{AssetRegistry, GltfMemoryDir, TextureHandleMap},
    asset_restore::AssetStores,
    audio::AudioBusConfig,
    custom_wgsl::CustomWgslSource,
    entity_factory,
    entity_id::EntityId,
    environment::EnvironmentSettings,
    history::{EntitySnapshot as HistEntitySnapshot, HistoryStack},
    image_inspect::Size,
    input::InputMap,
    pending_commands::{EntityType, PendingCommands, SetProjectTypeRequest},
    post_processing::PostProcessingSettings,
    quality::QualitySettings,
    scene_file::{self, SceneName},
    scene_images::{self, ModelQueue, SceneImages, Start, TextureSizes},
    selection::{Selection, SelectionChangedEvent},
    tileset::TilesetRegistry,
};
use super::events;

// Everything else here feeds the editor-only scene/asset I/O systems, all of
// which already carry `#[cfg(not(feature = "runtime"))]`.
#[cfg(not(feature = "runtime"))]
use crate::core::{
    animation_clip::AnimationClipData,
    asset_manager::AssetRef,
    asset_restore::decode_texture,
    audio::{AudioData, AudioEnabled},
    csg::CsgMeshData,
    entity_id::{EntityName, EntityVisible},
    game_camera::{GameCameraData, ActiveGameCamera},
    game_components::GameComponents,
    history::TransformSnapshot,
    image_inspect::inspect_image,
    lighting::{LightData, LightType},
    lod::LodData,
    material::MaterialData,
    particles::{ParticleData, ParticleEnabled},
    pending_commands,
    physics::{JointData, PhysicsData, PhysicsEnabled},
    physics_2d::{Physics2dData, Physics2dEnabled, PhysicsJoint2d},
    procedural_mesh::ProceduralMeshData,
    project_type::ProjectType,
    reverb_zone::{ReverbZoneData, ReverbZoneEnabled},
    scripting::ScriptData,
    shader_effects::ShaderEffectData,
    skeletal_animation2d::SkeletalAnimation2d,
    skeleton2d::{SkeletonData2d, SkeletonEnabled2d},
    sprite::{AnimationStateMachineData, SpriteAnimatorData, SpriteData, SpriteSheetData},
    terrain::{TerrainData, TerrainMeshData},
    tilemap::{TilemapData, TilemapEnabled},
};

/// System that processes scene export requests.
///
/// Every save, recovery copy, publish and export is an answer of this system. While
/// a game runs or is paused it answers with the scene as it was before Play, never
/// with what the game made of it (#10615). See [`SceneSnapshot::authored`].
#[cfg(not(feature = "runtime"))]
pub(super) fn apply_scene_export(
    mut pending: ResMut<PendingCommands>,
    scene_name: Res<SceneName>,
    // Bundled into one tuple parameter: this system is at Bevy's 16-parameter
    // cap (see the comments below), so `quality` could not be added flat. It
    // rides with `env` because both are read-only scene-global resources baked
    // into the exported JSON.
    (env, quality): (Res<EnvironmentSettings>, Res<QualitySettings>),
    ambient: Res<GlobalAmbientLight>,
    input_map: Res<InputMap>,
    asset_registry: Res<AssetRegistry>,
    post_processing_settings: Res<PostProcessingSettings>,
    bus_config: Res<AudioBusConfig>,
    // Bundled: this system is at Bevy's 16-parameter cap. The project type is
    // the live resource, written into `metadata.projectType` so the dimension a
    // scene was authored in travels with it (#10227).
    (custom_wgsl_source, project_type, tilesets, mode, snapshot): (Res<CustomWgslSource>, Res<ProjectType>, Res<TilesetRegistry>, Res<EngineMode>, Res<SceneSnapshot>),
    entity_query: Query<(
        Entity,
        &EntityId,
        &EntityName,
        &Transform,
        &EntityVisible,
        Option<&EntityType>,
        Option<&MaterialData>,
        Option<&LightData>,
        Option<&PhysicsData>,
        Option<&PhysicsEnabled>,
        Option<&AssetRef>,
    ), Without<entity_factory::Undeletable>>,
    // Reverb, animation-clip and the 2D component families ride on these two
    // existing tuples for the same reason terrain rides on the CSG one below:
    // the system is at the 16-param ECS limit, while the 15-element tuple limit
    // leaves room here. Every one of them is restored by `spawn_from_snapshot`
    // on load, so a component missing from an export tuple is silent data loss
    // on save — a 2D scene reloaded without its sprites.
    script_reverb_anim_query: Query<(
        &EntityId,
        Option<&ScriptData>,
        Option<&ReverbZoneData>,
        Option<&ReverbZoneEnabled>,
        Option<&AnimationClipData>,
        Option<&SpriteData>,
        Option<&Physics2dData>,
        Option<&Physics2dEnabled>,
        Option<&SpriteSheetData>,
        Option<&SpriteAnimatorData>,
        Option<&AnimationStateMachineData>,
    )>,
    audio_2d_query: Query<(
        &EntityId,
        Option<&AudioData>,
        Option<&AudioEnabled>,
        Option<&PhysicsJoint2d>,
        Option<&TilemapData>,
        Option<&TilemapEnabled>,
        Option<&SkeletonData2d>,
        Option<&SkeletonEnabled2d>,
        Option<&SkeletalAnimation2d>,
    )>,
    particle_export_query: Query<(&EntityId, Option<&ParticleData>, Option<&ParticleEnabled>)>,
    shader_lod_query: Query<(&EntityId, Option<&ShaderEffectData>, Option<&LodData>)>,
    // Terrain rides on this existing tuple rather than a new query param: this
    // system is already at the 16-param ECS limit, and the tuple limit is 15.
    csg_procedural_joint_query: Query<(&EntityId, Option<&CsgMeshData>, Option<&ProceduralMeshData>, Option<&JointData>, Option<&GameComponents>, Option<&GameCameraData>, Option<&ActiveGameCamera>, Option<&TerrainData>, Option<&TerrainMeshData>)>,
    child_eid_query: Query<(Option<&ChildOf>, &EntityId)>,
) {
    if pending.scene_export_requests.is_empty() {
        return;
    }
    // Drain rather than clear: every queued request gets its own answer below.
    // N requests coalescing into a single event was harmless while no caller
    // could tell events apart, but with correlation ids (PF-1103) it would
    // strand every caller but one waiting on an id that is never emitted.
    let requests: Vec<_> = std::mem::take(&mut pending.scene_export_requests);

    let authored = snapshot.authored(*mode, requests.iter().any(|request| request.editing));
    let audio_buses = authored.map_or(&*bus_config, |scene| &scene.audio_buses);
    let mut snapshots = authored.map(|scene| scene.entities.clone()).unwrap_or_default();

    // In Edit mode the live objects are the author's. Build their snapshots.
    let live_entities = authored.is_none().then(|| entity_query.iter()).into_iter().flatten();
    for (entity, eid, name, transform, visible, ent_type, mat_data, light_data, phys_data, phys_enabled, asset_ref) in live_entities {
        // Use EntityType component if available, else guess from light data
        let entity_type = ent_type.copied().unwrap_or_else(|| {
            if let Some(ld) = light_data {
                match ld.light_type {
                    LightType::Point => EntityType::PointLight,
                    LightType::Directional => EntityType::DirectionalLight,
                    LightType::Spot => EntityType::SpotLight,
                }
            } else {
                EntityType::Cube
            }
        });

        // Resolve parent_id via ChildOf
        let parent_id = child_eid_query.get(entity).ok().and_then(|(child_of_opt, _)| {
            child_of_opt.and_then(|child_of| {
                child_eid_query.get(child_of.parent()).ok().map(|(_, parent_eid)| parent_eid.0.clone())
            })
        });

        // Look up script + reverb + animation clip + sprite + 2D physics data
        let (
            script_data,
            reverb_zone_data,
            reverb_zone_enabled,
            animation_clip_data,
            sprite_data,
            physics2d_data,
            physics2d_enabled,
            sprite_sheet_data,
            sprite_animator_data,
            animation_state_machine_data,
        ) = script_reverb_anim_query.iter()
            .find(|(script_eid, ..)| script_eid.0 == eid.0)
            .map(|(_, sd, rzd, rze, acd, spd, p2d, p2e, sheet, animator, machine)| (
                sd.cloned(),
                rzd.cloned(),
                rze.is_some(),
                acd.cloned(),
                spd.cloned(),
                p2d.cloned(),
                p2e.is_some(),
                sheet.cloned(),
                animator.cloned(),
                machine.cloned(),
            ))
            .unwrap_or((None, None, false, None, None, None, false, None, None, None));

        // Look up audio + 2D joint + tilemap + skeleton data
        let (
            audio_data,
            audio_enabled,
            joint2d_data,
            tilemap_data,
            tilemap_enabled,
            skeleton2d_data,
            skeleton2d_enabled,
            skeletal_animations,
        ) = audio_2d_query.iter()
            .find(|(audio_eid, ..)| audio_eid.0 == eid.0)
            .map(|(_, ad, ae, j2d, tmd, tme, skd, ske, sa)| (
                ad.cloned(),
                ae.is_some(),
                j2d.cloned(),
                tmd.cloned(),
                tme.is_some(),
                skd.cloned(),
                ske.is_some(),
                // The snapshot field is a Vec but the component is one clip per
                // entity, matching `core::engine_mode::snapshot_scene`.
                sa.cloned().map(|a| vec![a]),
            ))
            .unwrap_or((None, false, None, None, false, None, false, None));

        // Look up particle data separately
        let (particle_data, particle_enabled) = particle_export_query.iter()
            .find(|(peid, _, _)| peid.0 == eid.0)
            .map(|(_, pd, pe)| (pd.cloned(), pe.is_some()))
            .unwrap_or((None, false));

        // Look up shader & LOD data
        let (shader_effect_data, lod_data) = shader_lod_query.iter()
            .find(|(seid, _, _)| seid.0 == eid.0)
            .map(|(_, sed, ld)| (sed.cloned(), ld.cloned()))
            .unwrap_or((None, None));

        // Look up csg + procedural mesh + joint + game component + game camera + terrain data from combined query
        let (csg_mesh_data, procedural_mesh_data, joint_data, game_components, game_camera_data, active_game_camera, terrain_data, terrain_mesh_data) = csg_procedural_joint_query.iter()
            .find(|(ceid, _, _, _, _, _, _, _, _)| ceid.0 == eid.0)
            .map(|(_, cmd, pmd, jd, gc, gcd, agc, td, tmd)| (cmd.cloned(), pmd.cloned(), jd.cloned(), gc.cloned(), gcd.cloned(), agc.is_some(), td.cloned(), tmd.cloned()))
            .unwrap_or((None, None, None, None, None, false, None, None));

        let mut snap = HistEntitySnapshot::new(
            eid.0.clone(),
            entity_type,
            name.0.clone(),
            TransformSnapshot::from(transform),
        );
        snap.parent_id = parent_id;
        snap.visible = visible.0;
        snap.material_data = mat_data.cloned();
        snap.light_data = light_data.cloned();
        snap.physics_data = phys_data.cloned();
        snap.physics_enabled = phys_enabled.is_some();
        snap.asset_ref = asset_ref.cloned();
        snap.script_data = script_data;
        snap.audio_data = audio_data;
        snap.audio_enabled = audio_enabled;
        snap.reverb_zone_data = reverb_zone_data;
        snap.reverb_zone_enabled = reverb_zone_enabled;
        snap.particle_data = particle_data;
        snap.particle_enabled = particle_enabled;
        snap.shader_effect_data = shader_effect_data;
        snap.csg_mesh_data = csg_mesh_data;
        snap.procedural_mesh_data = procedural_mesh_data;
        snap.joint_data = joint_data;
        snap.game_components = game_components;
        snap.animation_clip_data = animation_clip_data;
        snap.game_camera_data = game_camera_data;
        snap.active_game_camera = active_game_camera;
        snap.sprite_data = sprite_data;
        snap.sprite_sheet_data = sprite_sheet_data;
        snap.sprite_animator_data = sprite_animator_data;
        snap.animation_state_machine_data = animation_state_machine_data;
        snap.physics2d_data = physics2d_data;
        snap.physics2d_enabled = physics2d_enabled;
        snap.joint2d_data = joint2d_data;
        snap.tilemap_data = tilemap_data;
        snap.tilemap_enabled = tilemap_enabled;
        snap.skeleton2d_data = skeleton2d_data;
        snap.skeleton2d_enabled = skeleton2d_enabled;
        snap.skeletal_animations = skeletal_animations;

        // Without BOTH of these a saved terrain reloads as a flat 2x2 plane with no
        // terrain components — see `terrain_snapshot_round_trip_tests` in
        // `core::entity_factory`, which pins both arms of that fallback. The
        // assignment lives in `core::entity_factory::apply_terrain_to_snapshot`
        // so it is reachable from a native test; this module is wasm32-only and
        // nothing inside it is ever compiled by `cargo test`.
        entity_factory::apply_terrain_to_snapshot(
            &mut snap,
            terrain_data.as_ref(),
            terrain_mesh_data.as_ref(),
        );

        snap.lod_data = lod_data;

        snapshots.push(snap);
    }

    // Only include custom WGSL if user has set non-default code.
    let wgsl_source = if custom_wgsl_source.user_code != "return base_color;" {
        Some(custom_wgsl_source.clone())
    } else {
        None
    };

    let scene_file = scene_file::build_scene_file(
        &scene_name.0,
        *project_type,
        &env,
        &ambient,
        &input_map,
        asset_registry.assets.clone(),
        tilesets.0.clone(),
        &post_processing_settings,
        &quality,
        audio_buses,
        snapshots,
        None,
        wgsl_source,
    );

    match serde_json::to_string(&scene_file) {
        Ok(json) => {
            // One event per DISTINCT correlation id, not per request: the JSON
            // is built once, but each caller needs its own id echoed back
            // (PF-1103) — while every extra event re-runs the web side's full
            // persistence chain against the same payload, so the id-less and
            // repeated requests are collapsed first.
            let correlation_ids = pending_commands::export_correlation_ids(&requests);
            for request_id in &correlation_ids {
                events::emit_scene_exported(&json, &scene_name.0, *request_id);
            }
            tracing::info!(
                "Scene exported: {} entities ({} request(s), {} event(s))",
                scene_file.entities.len(),
                requests.len(),
                correlation_ids.len()
            );
        }
        Err(e) => {
            tracing::error!("Failed to serialize scene: {}", e);
        }
    }
}

/// System that processes scene load requests.
///
/// Compiled and registered in EVERY build, including `runtime`: the exporters
/// hand an exported game's scene to the engine through `load_scene` and there
/// is no other boot path, so a `runtime` build that waived this drain queued
/// the scene, answered `Ok`, and rendered its default scene forever (#10195).
pub(super) fn apply_scene_load(
    mut pending: ResMut<PendingCommands>,
    mut commands: Commands,
    mut scene_name: ResMut<SceneName>,
    mut env: ResMut<EnvironmentSettings>,
    mut ambient: ResMut<GlobalAmbientLight>,
    mut input_map: ResMut<InputMap>,
    mut history: ResMut<HistoryStack>,
    mut asset_registry: ResMut<AssetRegistry>,
    mut post_processing_settings: ResMut<PostProcessingSettings>,
    mut bus_config: ResMut<AudioBusConfig>,
    mut custom_wgsl_source: ResMut<CustomWgslSource>,
    existing_entities: Query<Entity, (With<EntityId>, Without<entity_factory::Undeletable>)>,
    // Bundled into one tuple parameter: Bevy caps a system at 16 parameters and
    // this system is at the cap, so `tilesets` below and `quality` here could
    // not be added flat.
    (mut meshes, mut materials, mut quality): (ResMut<Assets<Mesh>>, ResMut<Assets<StandardMaterial>>, ResMut<QualitySettings>),
    // The files of the project, for `forget_files`, are in a tuple for the same reason.
    (mut textures, mut models, mut tilesets, mode, mut snapshot): (
        ResMut<TextureHandleMap>, ResMut<GltfMemoryDir>, ResMut<TilesetRegistry>, Res<EngineMode>, ResMut<SceneSnapshot>,
    ),
    mut selection: ResMut<Selection>,
    mut selection_events: MessageWriter<SelectionChangedEvent>,
) {
    let requests: Vec<_> = pending.scene_load_requests.drain(..).collect();
    let forget_files = requests.iter().any(|request| request.forget_files);

    // Process only the last load request (if multiple queued)
    let Some(request) = requests.into_iter().last() else {
        return;
    };

    // Guard against pathologically large scene payloads that could cause OOM during deser.
    let scene_file = match scene_file::parse_scene_file(&request.json) {
        Ok(scene) => scene,
        Err(error) => {
            tracing::error!("Scene load rejected: {}", error);
            return;
        }
    };

    // The ids of a remix are those of its original, so a file that is missing in this
    // project could otherwise be shown from the one that was open before (#10565).
    if forget_files {
        textures.0.clear();
        models.clear();
    }

    // 1. Despawn all existing entities
    for entity in existing_entities.iter() {
        commands.entity(entity).despawn();
    }

    // 2. Clear history
    history.clear();

    // 3. Clear selection
    selection.clear();
    selection_events.write(SelectionChangedEvent {
        selected_ids: vec![],
        primary_id: None,
        primary_name: None,
    });

    // 4. Apply environment settings
    *env = scene_file.environment;

    // 5. Apply ambient light
    ambient.color = Color::linear_rgb(
        scene_file.ambient_light.color[0],
        scene_file.ambient_light.color[1],
        scene_file.ambient_light.color[2],
    );
    ambient.brightness = scene_file.ambient_light.brightness;

    // 5b. Apply the persisted quality profile. `emit_quality_on_change` sees
    // this `Changed<QualitySettings>` write and re-reports it to the editor
    // mirror; a file written before this field existed carries the default
    // profile via `#[serde(default)]`.
    *quality = scene_file.quality.clone();

    // 6. Apply input bindings.
    //
    // AN EMPTY MAP IS TREATED AS "NONE STATED", NOT AS "NOTHING IS BOUND".
    // `#[serde(default)]` on the field only helps a file that OMITS it, and
    // that is not what exists in the wild: every scene the product has saved so
    // far carries the literal `{ actions: {}, preset: null }` that
    // `templateSceneFile` used to write to satisfy a parser which then required
    // the field. Assigning that verbatim loads the project into a session where
    // no key does anything and every script's `isPressed` is false forever —
    // and it would follow a published game into every remix of it.
    //
    // So an empty `actions` falls through to the defaults. A creator who
    // genuinely wants nothing bound removes the bindings, which writes a map
    // that is empty for a reason — and that case is indistinguishable here from
    // the corrupted one, which is why this normalisation is the right trade:
    // the recoverable outcome is a working keyboard, and the unrecoverable one
    // is a project that silently ignores input.
    *input_map = if scene_file.input_bindings.actions.is_empty() {
        InputMap::default()
    } else {
        scene_file.input_bindings
    };

    // 6b. Load asset registry
    *asset_registry = AssetRegistry { assets: scene_file.assets };

    // 6c. Replace the tilesets. One left over from the outgoing scene would
    // supply the WRONG grid and spacing to a tilemap that names the same asset.
    *tilesets = TilesetRegistry::from_scene(scene_file.tilesets);

    // 7. Spawn entities from snapshots
    // Sort by hierarchy: roots first (no parent_id), then children
    let mut roots: Vec<&HistEntitySnapshot> = Vec::new();
    let mut children: Vec<&HistEntitySnapshot> = Vec::new();
    for snap in &scene_file.entities {
        if snap.parent_id.is_none() {
            roots.push(snap);
        } else {
            children.push(snap);
        }
    }

    // Spawn all entities and build a mapping from entity_id string -> Bevy Entity
    let mut id_to_entity: std::collections::HashMap<String, Entity> = std::collections::HashMap::new();
    for snap in roots.iter().chain(children.iter()) {
        // `ResyncReport::Silent`: this loop runs once per entity in the scene
        // file, so per-entity re-reports would be O(N^2) main-thread work in a
        // single frame — and duplicated work at that. `SCENE_LOADED` below
        // clears the inspector buffers wholesale and the browser stages the
        // per-entity state off the same JSON it just handed us.
        let entity = entity_factory::spawn_from_snapshot(
            &mut commands,
            &mut meshes,
            &mut materials,
            snap,
            crate::core::component_resync::ResyncReport::Silent,
        );
        id_to_entity.insert(snap.entity_id.clone(), entity);
    }

    // 8. Restore parent-child hierarchy from saved parent_id fields
    for snap in &scene_file.entities {
        if let Some(ref parent_id) = snap.parent_id {
            if let (Some(&child_entity), Some(&parent_entity)) =
                (id_to_entity.get(&snap.entity_id), id_to_entity.get(parent_id))
            {
                commands.entity(child_entity).insert(ChildOf(parent_entity));
            } else {
                tracing::warn!(
                    "Could not restore parent for entity '{}': parent_id '{}' not found",
                    snap.entity_id,
                    parent_id,
                );
            }
        }
    }

    // 8b. LOD mesh regeneration is handled automatically by
    // `regenerate_missing_lod_meshes` which runs every frame and detects
    // entities with LodData(auto_generate=true) but no LodMeshes component.
    // Previously we queued explicit GenerateLodsRequest entries here, but that
    // caused duplicate QEM generation: apply_lod_commands inserts LodMeshes via
    // deferred commands (not flushed until end of frame), so the regenerate
    // system's Without<LodMeshes> filter still matched in the same frame.

    // 9. Update scene name
    scene_name.0 = scene_file.metadata.name.clone();

    // 9.1. Restore the project's dimension (#10227). This system is at the
    // 16-parameter cap and cannot take `ResMut<ProjectType>`, so the saved
    // type goes through the queue `apply_project_type_changes` drains — the
    // one place that also spawns/despawns the 2D camera and emits
    // `PROJECT_TYPE_CHANGED` for the web store. The file's value is passed
    // through AS IT STANDS: `Some` applies that type; `None` (a scene saved
    // before the field existed, or any producer that stated none) leaves the
    // live resource alone, so switching to a key-less scene — a second scene
    // created in a 2D project, a pre-#10227 save, a legacy import, an
    // auto-save recovery — inherits the session's dimension instead of
    // flipping the editor to 3D. The drain still emits the current type for
    // `None`, so a store that drifted converges on the engine. A cold open of
    // a key-less scene comes up 3D because a fresh engine starts there
    // (`ProjectType::default`), not because the loader forces it.
    //
    // Direct `.push(` rather than the `queue_*` helper, like the WGSL
    // hot-swap below: `pending/runtime_drains.rs` recognises a runtime
    // producer by exactly this shape, and pins this one.
    pending.set_project_type_requests.push(SetProjectTypeRequest {
        project_type: scene_file.metadata.project_type,
    });

    // 9.5. Restore post-processing settings
    *post_processing_settings = scene_file.post_processing;

    // 9.6. Restore audio bus config
    *bus_config = scene_file.audio_buses.repaired();

    // While a game runs, Stop would put the last scene back over this one, and a
    // save would store the objects of that one (#10615).
    if !mode.is_edit() {
        *snapshot = SceneSnapshot::of_opened_scene(&scene_file.entities, &bus_config);
    }

    // 9.7. Restore custom WGSL source if present
    if let Some(wgsl) = scene_file.custom_wgsl_source {
        *custom_wgsl_source = wgsl;
        // Queue a hot-swap via PendingCommands so the shader asset is updated next frame.
        pending.custom_wgsl_source_updates.push(
            crate::core::pending_commands::CustomWgslSourceUpdate {
                user_code: custom_wgsl_source.user_code.clone(),
                name: custom_wgsl_source.name.clone(),
            }
        );
    } else {
        // Reset to default passthrough on new/cleared scene.
        *custom_wgsl_source = CustomWgslSource::default();
    }

    // 10. Emit events
    events::emit_scene_loaded(&scene_name.0);
    events::emit_environment_changed(&env);
    events::emit_post_processing_changed(&post_processing_settings);
    events::emit_input_bindings_changed(&input_map);
    events::emit_audio_buses_changed(&bus_config);

    let amb_color = ambient.color.to_linear();
    events::emit_ambient_light_changed(
        [amb_color.red, amb_color.green, amb_color.blue],
        ambient.brightness,
    );

    tracing::info!("Scene loaded: '{}' with {} entities", scene_name.0, scene_file.entities.len());
}

/// System that processes new scene requests.
#[cfg(not(feature = "runtime"))]
pub(super) fn apply_new_scene(
    mut pending: ResMut<PendingCommands>,
    mut commands: Commands,
    mut scene_name: ResMut<SceneName>,
    mut env: ResMut<EnvironmentSettings>,
    mut ambient: ResMut<GlobalAmbientLight>,
    mut input_map: ResMut<InputMap>,
    mut history: ResMut<HistoryStack>,
    mut asset_registry: ResMut<AssetRegistry>,
    mut post_processing_settings: ResMut<PostProcessingSettings>,
    mut bus_config: ResMut<AudioBusConfig>,
    (mut tilesets, mode, mut snapshot): (ResMut<TilesetRegistry>, Res<EngineMode>, ResMut<SceneSnapshot>),
    mut quality: ResMut<QualitySettings>,
    // In a tuple because of the limit of 16 parameters, as in `apply_scene_load`.
    (mut textures, mut models): (ResMut<TextureHandleMap>, ResMut<GltfMemoryDir>),
    existing_entities: Query<Entity, (With<EntityId>, Without<entity_factory::Undeletable>)>,
    mut selection: ResMut<Selection>,
    mut selection_events: MessageWriter<SelectionChangedEvent>,
) {
    if pending.new_scene_requests.is_empty() {
        return;
    }
    if pending.new_scene_requests.drain(..).any(|request| request.forget_files) {
        textures.0.clear();
        models.clear();
    }

    // 1. Despawn all existing entities
    for entity in existing_entities.iter() {
        commands.entity(entity).despawn();
    }

    // 2. Clear history
    history.clear();

    // 3. Clear selection
    selection.clear();
    selection_events.write(SelectionChangedEvent {
        selected_ids: vec![],
        primary_id: None,
        primary_name: None,
    });

    // 4. Reset to defaults
    *env = EnvironmentSettings::default();
    ambient.color = Color::WHITE;
    ambient.brightness = 300.0;
    *input_map = InputMap::default();
    *asset_registry = AssetRegistry::default();
    *post_processing_settings = PostProcessingSettings::default();
    *bus_config = AudioBusConfig::default();
    // As for an opened scene: see `apply_scene_load`.
    if !mode.is_edit() {
        *snapshot = SceneSnapshot::of_opened_scene(&[], &bus_config);
    }
    *tilesets = TilesetRegistry::default();
    // The quality profile is a resource that outlives entity teardown, so — like
    // every other resource above — a new scene must reset it by hand.
    // `emit_quality_on_change` re-reports the reset to the editor mirror.
    *quality = QualitySettings::default();
    scene_name.0 = "Untitled".to_string();

    // 5. Emit events
    events::emit_scene_loaded(&scene_name.0);
    events::emit_environment_changed(&env);
    events::emit_post_processing_changed(&post_processing_settings);
    events::emit_input_bindings_changed(&input_map);
    events::emit_ambient_light_changed([1.0, 1.0, 1.0], 300.0);
    events::emit_audio_buses_changed(&bus_config);

    tracing::info!("New scene created");
}

/// System that processes glTF import requests.
/// Decodes base64 glTF/GLB data, writes to the in-memory asset source, and spawns an
/// entity with its `AssetRef`. `apply_gltf_scene_spawn` loads it and shows it.
#[cfg(not(feature = "runtime"))]
pub(super) fn apply_gltf_import(
    mut pending: ResMut<PendingCommands>,
    mut commands: Commands,
    mut asset_registry: ResMut<AssetRegistry>,
    mut memory_dir: ResMut<crate::core::asset_manager::GltfMemoryDir>,
    // Read-only lookup of childless, deletable entities by EntityId — the candidates
    // eligible for replace-in-place. Two guards:
    //   Without<Children>          — a fresh placeholder primitive is a leaf; an entity
    //                                that already holds an imported glTF scene (a ChildOf
    //                                child) is excluded so we never stack a second scene.
    //   Without<entity_factory::Undeletable> — the Main Camera carries EntityId and is
    //                                exposed to the React client via the scene graph, but
    //                                MUST NOT be treated as a valid replace-in-place
    //                                target. Without this guard a caller passing the
    //                                camera's EntityId as targetEntityId would corrupt the
    //                                camera entity (overwrite EntityType to GltfModel,
    //                                attach a GltfSourceHandle, remove Mesh3d). All other
    //                                id-addressable mutating queries in this file carry the
    //                                same Without<Undeletable> guard (apply_scene_export
    //                                line ~65, apply_scene_load line ~204,
    //                                apply_new_scene line ~379).
    // Read-only, so no B0001 conflict with Commands.
    target_candidates: Query<(Entity, &EntityId), (Without<Children>, Without<entity_factory::Undeletable>)>,
) {
    use crate::core::asset_manager::{
        AssetKind, AssetMetadata, AssetSource, GltfBytesMissing, GltfSceneSpawned, GltfSourceHandle,
    };
    use base64::Engine as _;

    for request in pending.gltf_import_requests.drain(..) {
        let asset_id = crate::core::asset_manager::resolve_import_asset_id(
            request.asset_id.as_deref(),
        );
        // `import_gltf` has answered already, so the editor learns of a failure here only
        // from the event (#10409).
        let fail = |reason: &str| {
            tracing::error!("glTF import of '{}' rejected: {}", request.name, reason);
            events::emit_asset_import_failed(&asset_id, &request.name, "gltf_model", reason);
        };
        // Guard against excessively large glTF payloads (base64 overhead ~1.33x,
        // so 50MB decoded ≈ 67.5MB base64).
        if request.data_base64.len() > MAX_GLTF_BASE64_LEN {
            fail("the file is larger than the 50 MB limit");
            continue;
        }

        let file_size = request.data_base64.len() as u64;

        // Parse data URL prefix if present: "data:model/gltf-binary;base64,AAAA..."
        let raw_base64 = if let Some(comma_pos) = request.data_base64.find(',') {
            &request.data_base64[comma_pos + 1..]
        } else {
            &request.data_base64
        };

        // Decode base64 to raw bytes
        let bytes = match base64::engine::general_purpose::STANDARD.decode(raw_base64) {
            Ok(b) => crate::core::gltf_file::with_known_image_types(b),
            Err(e) => {
                fail(&format!("its data is not valid base64 ({e})"));
                continue;
            }
        };

        // The handler refused anything KTX2 or Basis Universal before it was
        // queued; repeated on the decoded bytes so no other producer that
        // reaches this queue gets past it (#10396).
        if let Err(refusal) = asset_import_guard::inspect_gltf_bytes(&bytes) {
            fail(&refusal.to_string());
            continue;
        }

        if crate::core::gltf_file::has_cameras(&bytes) {
            events::emit_model_cameras_left_out(&request.name);
        }
        // `apply_gltf_scene_spawn` loads it.
        memory_dir.store(&asset_id, bytes);

        // Register in asset registry
        asset_registry.assets.insert(asset_id.clone(), AssetMetadata {
            id: asset_id.clone(),
            name: request.name.clone(),
            kind: AssetKind::GltfModel,
            file_size,
            source: AssetSource::Upload { filename: request.name.clone() },
        });

        let asset_ref = crate::core::asset_manager::AssetRef {
            asset_id: asset_id.clone(),
            asset_name: request.name.clone(),
            asset_type: AssetKind::GltfModel,
        };

        // Resolve the replace-in-place target, if requested: an existing childless
        // entity whose EntityId matches `target_entity_id`. Falls back to spawning a
        // new root entity when the target is absent, not found, or has children.
        let target_entity = request.target_entity_id.as_ref().and_then(|id| {
            target_candidates
                .iter()
                .find(|(_, eid)| eid.0 == *id)
                .map(|(entity, _)| entity)
        });

        if let Some(entity) = target_entity {
            // Replace-in-place: attach the glTF model to the existing entity,
            // preserving its EntityId, Transform, name, and selection. Drop any
            // placeholder primitive mesh so only the loaded glTF scene renders.
            // `apply_gltf_scene_spawn` will attach the scene as a ChildOf child,
            // inheriting this entity's Transform.
            commands
                .entity(entity)
                .insert((
                    EntityType::GltfModel,
                    asset_ref,
                ))
                .remove::<Mesh3d>()
                .remove::<MeshMaterial3d<StandardMaterial>>()
                .remove::<GltfSourceHandle>()
                // Set when an earlier model of this entity was missing, failed or empty. With
                // either, `apply_gltf_scene_spawn` would never show the new one.
                .remove::<(GltfSceneSpawned, GltfBytesMissing)>();

            events::emit_asset_imported(&asset_id, &request.name, "gltf_model", file_size);
            tracing::info!(
                "Imported glTF asset in-place: {} (target entity: {})",
                request.name,
                request.target_entity_id.as_deref().unwrap_or("")
            );
        } else {
            // Spawn a root entity for the model
            let pos = request.position.unwrap_or(bevy::math::Vec3::ZERO);
            let entity_id = crate::core::entity_id::EntityId::default();
            let eid_str = entity_id.0.clone();
            commands.spawn((
                EntityType::GltfModel,
                entity_id,
                crate::core::entity_id::EntityName::new(&request.name),
                crate::core::entity_id::EntityVisible::default(),
                Transform::from_translation(pos),
                asset_ref,
            ));

            events::emit_asset_imported(&asset_id, &request.name, "gltf_model", file_size);
            tracing::info!("Imported glTF asset: {} (entity: {})", request.name, eid_str);
        }
    }
}

/// System that puts stored files back under their ids (always-active: a published game
/// needs it too).
pub(super) fn apply_asset_restores(mut pending: ResMut<PendingCommands>, mut stores: AssetStores) {
    for request in pending.asset_restore_requests.drain(..) {
        let result = stores.restore(&request);
        if let Err(reason) = &result {
            tracing::warn!("Asset {} was not restored: {}", request.asset_id, reason);
        }
        events::emit_asset_restore_result(&request.asset_id, result.err().as_deref());
    }
}

/// System that watches for entities with GltfSourceHandle and spawns the glTF scene
/// once the asset has finished loading. Also handles GltfModel entities spawned from
/// snapshots (undo/redo, scene load) that have an AssetRef but no GltfSourceHandle —
/// re-loads them from the in-memory asset source. Runs every frame (both editor and runtime).
pub(super) fn apply_gltf_scene_spawn(
    mut commands: Commands,
    // Query 1: Entities with GltfSourceHandle waiting for asset to load
    gltf_entities: Query<
        (
            Entity,
            &crate::core::asset_manager::GltfSourceHandle,
            &crate::core::entity_id::EntityId,
            Option<&crate::core::asset_manager::AssetRef>,
        ),
        Without<crate::core::asset_manager::GltfSceneSpawned>,
    >,
    // Query 2: GltfModel entities with AssetRef but no GltfSourceHandle (from snapshots)
    unloaded_gltf_entities: Query<
        (Entity, &EntityType, &crate::core::asset_manager::AssetRef, &crate::core::entity_id::EntityId),
        (
            Without<crate::core::asset_manager::GltfSourceHandle>,
            Without<crate::core::asset_manager::GltfSceneSpawned>,
            Without<crate::core::asset_manager::GltfBytesMissing>,
        ),
    >,
    gltf_assets: Res<Assets<bevy::gltf::Gltf>>,
    asset_server: Res<AssetServer>,
    memory_dir: Res<crate::core::asset_manager::GltfMemoryDir>,
    all_handles: Query<(&crate::core::asset_manager::GltfSourceHandle, Has<crate::core::asset_manager::GltfSceneSpawned>)>,
    (textures, texture_sizes): (Res<TextureHandleMap>, Res<TextureSizes>),
    mut queue: Local<ModelQueue>,
) {
    use crate::core::asset_manager::{AssetKind, GltfBytesMissing, GltfSceneSpawned, GltfSourceHandle};
    // Bevy 0.19 renamed the old scene crate to `bevy_world_serialization`
    // (`SceneRoot` -> `WorldAssetRoot`); glTF scenes still spawn through it.
    use bevy::world_serialization::WorldAssetRoot;

    // Phase 1: Spawn scenes for entities that already have GltfSourceHandle
    for (entity, gltf_handle, eid, asset_ref) in gltf_entities.iter() {
        // Check if the Gltf asset has finished loading
        let Some(gltf) = gltf_assets.get(&gltf_handle.0) else {
            // Not loaded yet: try again next frame, unless it never will be.
            if let Some(bevy::asset::LoadState::Failed(error)) =
                asset_server.get_load_state(&gltf_handle.0)
            {
                tracing::warn!("glTF asset for entity {} could not be loaded: {}", eid.0, error);
                // `restore_asset` or another import can still bring bytes that work.
                commands.entity(entity).try_remove::<GltfSourceHandle>().try_insert(GltfBytesMissing);
                if let Some(asset_ref) = asset_ref {
                    events::emit_model_load_failed(
                        asset_ref,
                        "a part of it, such as a texture, could not be read. Save its textures again \
                         as PNG or JPEG, and export it again",
                    );
                }
            }
            continue;
        };

        // Get the scene handle: prefer default_scene, fall back to first scene
        let scene_handle = if let Some(ref default_scene) = gltf.default_scene {
            default_scene.clone()
        } else if let Some(first_scene) = gltf.scenes.first() {
            first_scene.clone()
        } else {
            tracing::warn!("glTF asset for entity {} has no scenes", eid.0);
            // Mark as processed even if no scene, to avoid re-checking
            commands.entity(entity).try_insert(GltfSceneSpawned);
            if let Some(asset_ref) = asset_ref {
                events::emit_model_load_failed(asset_ref, "it has no scene, so there is nothing to show. Export it again with its objects in a scene");
            }
            continue;
        };

        // The scene is a child of our root entity, which can be gone when this is applied.
        // A scene without its root would stay in the world.
        commands.entity(entity).queue_silenced(move |mut root: EntityWorldMut| {
            root.with_child((WorldAssetRoot(scene_handle), Transform::default()));
            root.insert(GltfSceneSpawned);
        });
        if let Some(asset_ref) = asset_ref {
            events::emit_model_shown(&asset_ref.asset_id);
        }

        tracing::info!("Spawned glTF scene for entity: {}", eid.0);
    }

    // Phase 2: Load the models of the entities that have none yet. Every model starts here,
    // so that the images of the whole scene stay under one limit (#10682).
    let mut entities = Vec::new();
    let mut waiting: Vec<(&str, Size)> = Vec::new();
    for (entity, entity_type, asset_ref, eid) in unloaded_gltf_entities.iter() {
        // Only process GltfModel/GltfMesh entities with glTF assets
        if !matches!(entity_type, EntityType::GltfModel | EntityType::GltfMesh) {
            continue;
        }
        if asset_ref.asset_type != AssetKind::GltfModel {
            continue;
        }

        let stored = memory_dir.stored_model(&asset_ref.asset_id);
        let Some((path, size)) = stored.and_then(|path| Some((path, memory_dir.size_of(path)?))) else {
            // Not looked for again until `restore_asset` brings the bytes.
            commands.entity(entity).try_insert(GltfBytesMissing);
            tracing::warn!("No in-memory data for glTF asset {} on entity {}", asset_ref.asset_id, eid.0);
            continue;
        };
        let file = waiting.iter().position(|(other, _)| *other == path).unwrap_or_else(|| {
            waiting.push((path, size));
            waiting.len() - 1
        });
        entities.push((entity, asset_ref, file));
    }

    let loading: HashSet<_> = all_handles.iter().filter(|(_, is_shown)| !is_shown).map(|(handle, _)| handle.0.id()).collect();
    let mut scene = SceneImages::default();
    if !waiting.is_empty() {
        scene = SceneImages::in_use(&textures, &texture_sizes, &memory_dir, all_handles.iter());
    }
    let (starts, left) = queue.frame(&mut scene, loading.len(), &waiting);
    let mut left_out = HashSet::new();
    for (entity, asset_ref, file) in entities {
        match starts[file] {
            Start::Now => {
                let gltf_handle = crate::core::asset_manager::load_model(&asset_server, waiting[file].0);
                commands.entity(entity).try_insert(GltfSourceHandle(gltf_handle));
                tracing::info!("Loading glTF asset {} from memory", asset_ref.asset_id);
            }
            Start::Later => {}
            Start::TooMuch => {
                commands.entity(entity).try_insert(GltfBytesMissing);
                if left_out.insert(&asset_ref.asset_id) {
                    events::emit_model_load_failed(asset_ref, scene_images::TOO_MUCH);
                }
            }
        }
    }
    if let Some(left) = left {
        events::emit_models_loading(left);
    }
}

/// System that processes texture load requests.
/// Decodes base64 image data, creates GPU texture assets, and hands the asset
/// to the slot's owner: a `MaterialData` texture slot, or `SpriteData` for the
/// `"sprite"` slot the Sprite inspector sends.
#[cfg(not(feature = "runtime"))]
pub(super) fn apply_texture_load(
    mut pending: ResMut<PendingCommands>,
    mut asset_registry: ResMut<AssetRegistry>,
    mut mat_query: Query<(&EntityId, &mut MaterialData)>,
    mut sprite_query: Query<(&EntityId, &mut SpriteData)>,
    mut images: ResMut<Assets<Image>>,
    mut texture_handles: ResMut<crate::core::asset_manager::TextureHandleMap>,
    mut texture_sizes: ResMut<TextureSizes>,
    memory_dir: Res<GltfMemoryDir>,
    models: Query<&crate::core::asset_manager::GltfSourceHandle>,
) {
    use crate::core::asset_manager::{AssetKind, AssetMetadata, AssetSource};
    use base64::Engine as _;

    for request in pending.texture_load_requests.drain(..) {
        // Every failure below goes through `fail`, which reports it to the
        // editor as TEXTURE_LOAD_ERROR as well as logging it: `load_texture`
        // answers when the request is queued, and this drain decodes and
        // assigns a frame later, so a failure that is only logged here is
        // invisible to the person who sent the texture (#10399).
        let fail = |reason: &str| {
            tracing::warn!(
                "Texture '{}' for entity {} (slot {}) was not applied: {}",
                request.name,
                request.entity_id,
                request.slot,
                reason
            );
            events::emit_texture_load_error(
                request.asset_id.as_deref(),
                &request.name,
                &request.entity_id,
                &request.slot,
                reason,
            );
        };

        // Guard against excessively large texture payloads (base64 overhead ~1.33x,
        // so 50MB decoded ≈ 67.5MB base64).
        if request.data_base64.len() > MAX_TEXTURE_BASE64_LEN {
            fail("the texture data is larger than the 50 MB limit");
            continue;
        }

        let asset_id =
            crate::core::asset_manager::resolve_import_asset_id(request.asset_id.as_deref());
        let file_size = request.data_base64.len() as u64;

        // The allowlist the handler already applied, repeated on the payload
        // this drain decodes: the type handed to `ImageType::MimeType` below is
        // always one of ALLOWED_TEXTURE_MIME_TYPES, never the caller's string
        // (#10396). A raw base64 body (no data URL header) is typed by its
        // signature bytes, PNG or JPEG, and refused when it is neither.
        let source = match asset_import_guard::check_texture_payload(&request.data_base64) {
            Ok(source) => source,
            Err(refusal) => {
                fail(&refusal.to_string());
                continue;
            }
        };
        let mime_type = source.mime_type;

        // Where the texture goes, checked before anything is decoded or
        // registered: a texture whose target cannot take it changes nothing
        // and is reported, instead of leaving behind an asset that nothing uses (#10399).
        let target_problem = match asset_import_guard::texture_slot_owner(&request.slot) {
            Some(asset_import_guard::TextureSlotOwner::Sprite) => (!sprite_query
                .iter()
                .any(|(eid, _)| eid.0 == request.entity_id))
            .then(|| "the entity has no sprite to apply it to".to_string()),
            Some(asset_import_guard::TextureSlotOwner::Material) => (!mat_query
                .iter()
                .any(|(eid, _)| eid.0 == request.entity_id))
            .then(|| "the entity has no material to apply it to".to_string()),
            None => Some(format!("there is no texture slot named \"{}\"", request.slot)),
        };
        if let Some(problem) = target_problem {
            fail(&problem);
            continue;
        }

        // Decode base64 to raw bytes
        let bytes = match base64::engine::general_purpose::STANDARD.decode(source.base64) {
            Ok(b) => b,
            Err(e) => {
                fail(&format!("the texture data is not valid base64 ({e})"));
                continue;
            }
        };

        // Determine sRGB based on slot (normal maps, depth maps, and roughness maps are linear)
        let is_srgb = asset_import_guard::texture_slot_holds_colour(&request.slot);

        let size = match inspect_image(&bytes, mime_type) {
            Ok(size) => size,
            Err(refusal) => {
                fail(&refusal.text);
                continue;
            }
        };
        let shown = models.iter().map(|model| (model, true));
        let mut scene = SceneImages::in_use(&texture_handles, &texture_sizes, &memory_dir, shown);
        if scene.start(&asset_id, size) == Start::TooMuch {
            fail(scene_images::TOO_MUCH);
            continue;
        }

        let image = match decode_texture(&bytes, mime_type, is_srgb) {
            Ok(img) => img,
            Err(reason) => {
                fail(&reason);
                continue;
            }
        };

        // Add to Bevy's asset system and store the handle
        let image_handle = images.add(image);
        texture_handles.0.insert(asset_id.clone(), image_handle);
        texture_sizes.0.insert(asset_id.clone(), size);

        // Register in asset registry
        asset_registry.assets.insert(asset_id.clone(), AssetMetadata {
            id: asset_id.clone(),
            name: request.name.clone(),
            kind: AssetKind::Texture,
            file_size,
            source: AssetSource::Upload { filename: request.name.clone() },
        });

        // Hand the asset to the slot's owner, checked above to exist. A sprite
        // renders from `SpriteData.texture_asset_id` (bridge/sprite.rs,
        // `sync_sprite_rendering`), not from a material slot; until #10396
        // "sprite" fell through to the unknown-slot arm, so a Sprite inspector
        // upload registered an asset nothing displayed.
        match request.slot.as_str() {
            "sprite" => {
                if let Some((_, mut sprite_data)) =
                    sprite_query.iter_mut().find(|(eid, _)| eid.0 == request.entity_id)
                {
                    sprite_data.texture_asset_id = Some(asset_id.clone());
                    events::emit_sprite_changed(&request.entity_id, Some(&*sprite_data));
                }
            }
            slot => {
                if let Some((_, mut mat_data)) =
                    mat_query.iter_mut().find(|(eid, _)| eid.0 == request.entity_id)
                {
                    match slot {
                        "base_color" => mat_data.base_color_texture = Some(asset_id.clone()),
                        "normal_map" => mat_data.normal_map_texture = Some(asset_id.clone()),
                        "metallic_roughness" => mat_data.metallic_roughness_texture = Some(asset_id.clone()),
                        "emissive" => mat_data.emissive_texture = Some(asset_id.clone()),
                        "occlusion" => mat_data.occlusion_texture = Some(asset_id.clone()),
                        "depth_map" => mat_data.depth_map_texture = Some(asset_id.clone()),
                        "clearcoat" => mat_data.clearcoat_texture = Some(asset_id.clone()),
                        "clearcoat_roughness" => mat_data.clearcoat_roughness_texture = Some(asset_id.clone()),
                        "clearcoat_normal" => mat_data.clearcoat_normal_texture = Some(asset_id.clone()),
                        // `texture_slot_owner` admitted only the slots above.
                        _ => {}
                    }
                    events::emit_material_changed(&request.entity_id, &mat_data);
                }
            }
        }

        events::emit_asset_imported(&asset_id, &request.name, "texture", file_size);
        tracing::info!("Loaded texture: {} for entity {}", request.name, request.entity_id);
    }
}

/// System that puts textures that the project has into other slots (#10398).
#[cfg(not(feature = "runtime"))]
pub(super) fn apply_assign_texture(
    mut pending: ResMut<PendingCommands>,
    mut mat_query: Query<(&EntityId, &mut MaterialData)>,
    asset_registry: Res<AssetRegistry>,
    images: Res<Assets<Image>>,
    texture_handles: Res<TextureHandleMap>,
) {
    for request in pending.assign_texture_requests.drain(..) {
        let result = match mat_query.iter_mut().find(|(eid, _)| eid.0 == request.entity_id) {
            Some((_, mut mat_data)) => texture_handles
                .assign(&images, &request.asset_id, &request.slot, &mut mat_data)
                .map(|()| events::emit_material_changed(&request.entity_id, &mat_data)),
            None => Err("the entity has no material to apply it to".to_string()),
        };
        if let Err(reason) = result {
            let name = asset_registry.assets.get(&request.asset_id).map_or(&request.asset_id, |asset| &asset.name);
            events::emit_texture_load_error(Some(&request.asset_id), name, &request.entity_id, &request.slot, &reason);
        }
    }
}

/// System that processes remove-texture requests.
#[cfg(not(feature = "runtime"))]
pub(super) fn apply_remove_texture(
    mut pending: ResMut<PendingCommands>,
    mut mat_query: Query<(&EntityId, &mut MaterialData)>,
) {
    for request in pending.remove_texture_requests.drain(..) {
        for (eid, mut mat_data) in mat_query.iter_mut() {
            if eid.0 == request.entity_id {
                match mat_data.texture_mut(&request.slot) {
                    Some(texture) => *texture = None,
                    None => tracing::warn!("Unknown texture slot: {}", request.slot),
                }
                events::emit_material_changed(&request.entity_id, &mat_data);
                break;
            }
        }
    }
}

/// System that processes place-asset requests.
/// When placing a glTF model, reloads from the in-memory asset source.
#[cfg(not(feature = "runtime"))]
pub(super) fn apply_place_asset(
    mut pending: ResMut<PendingCommands>,
    mut commands: Commands,
    asset_registry: Res<AssetRegistry>,
) {
    use crate::core::asset_manager::AssetKind;

    for request in pending.place_asset_requests.drain(..) {
        if let Some(metadata) = asset_registry.assets.get(&request.asset_id) {
            let pos = request.position.unwrap_or(bevy::math::Vec3::ZERO);
            let entity_id = crate::core::entity_id::EntityId::default();

            match metadata.kind {
                AssetKind::GltfModel => {
                    // `apply_gltf_scene_spawn` loads it.
                    commands.spawn((
                        EntityType::GltfModel,
                        entity_id,
                        crate::core::entity_id::EntityName::new(&metadata.name),
                        crate::core::entity_id::EntityVisible::default(),
                        Transform::from_translation(pos),
                        crate::core::asset_manager::AssetRef {
                            asset_id: metadata.id.clone(),
                            asset_name: metadata.name.clone(),
                            asset_type: AssetKind::GltfModel,
                        },
                    ));

                    tracing::info!("Placed asset: {}", metadata.name);
                }
                AssetKind::Texture => {
                    tracing::warn!("Cannot place texture assets as entities");
                }
                AssetKind::Audio => {
                    tracing::warn!("Cannot place audio assets as entities");
                }
            }
        } else {
            tracing::warn!("Unknown asset ID: {}", request.asset_id);
        }
    }
}

/// System that processes audio import requests.
/// Audio playback is handled JS-side (Web Audio API); the engine only registers
/// the asset in the AssetRegistry so it persists in scene export/import.
#[cfg(not(feature = "runtime"))]
pub(super) fn apply_audio_import(
    mut pending: ResMut<PendingCommands>,
    mut asset_registry: ResMut<AssetRegistry>,
) {
    use crate::core::asset_manager::{AssetKind, AssetMetadata, AssetSource};

    for request in pending.audio_import_requests.drain(..) {
        let asset_id = crate::core::asset_manager::resolve_import_asset_id(
            request.asset_id.as_deref(),
        );
        let fail = |reason: &str| {
            tracing::error!("Audio import of '{}' rejected: {}", request.name, reason);
            events::emit_asset_import_failed(&asset_id, &request.name, "audio", reason);
        };
        let Some(file_size) =
            crate::core::asset_manager::decoded_base64_size(&request.data_base64)
        else {
            fail("its data is not valid base64");
            continue;
        };

        asset_registry.assets.insert(
            asset_id.clone(),
            AssetMetadata {
                id: asset_id.clone(),
                name: request.name.clone(),
                kind: AssetKind::Audio,
                file_size,
                source: AssetSource::Upload {
                    filename: request.name.clone(),
                },
            },
        );

        events::emit_asset_imported(&asset_id, &request.name, "audio", file_size);
        tracing::info!("Registered audio asset: {} ({})", request.name, asset_id);
    }
}

/// System that processes delete-asset requests.
#[cfg(not(feature = "runtime"))]
pub(super) fn apply_delete_asset(
    mut pending: ResMut<PendingCommands>,
    mut asset_registry: ResMut<AssetRegistry>,
) {
    for request in pending.delete_asset_requests.drain(..) {
        if asset_registry.assets.remove(&request.asset_id).is_some() {
            events::emit_asset_deleted(&request.asset_id);
            tracing::info!("Deleted asset: {}", request.asset_id);
        } else {
            tracing::warn!("Asset not found for deletion: {}", request.asset_id);
        }
    }
}
