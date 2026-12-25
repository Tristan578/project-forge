//! Play/Edit mode management.
//!
//! Controls the engine mode state machine: Edit ↔ Play ↔ Paused.
//! In Edit mode, the editor systems run (gizmos, picking, transforms).
//! In Play mode, the game runtime systems run (including physics, scripts).
//! Snapshot/restore ensures perfect state restoration on Stop.

use bevy::prelude::*;
use serde::Serialize;

use super::asset_manager::AssetRef;
use super::audio::{AudioBusConfig, AudioData, AudioEnabled};
use super::csg::CsgMeshData;
use super::entity_factory::Undeletable;
use super::entity_id::{EntityId, EntityName, EntityVisible};
use super::game_camera::{GameCameraData, ActiveGameCamera};
use super::history::{EntitySnapshot, TransformSnapshot};
use super::lighting::LightData;
use super::material::MaterialData;
use super::particles::{ParticleData, ParticleEnabled};
use super::pending_commands::EntityType;
use super::physics::{JointData, PhysicsData, PhysicsEnabled};
use super::scripting::ScriptData;
use super::selection::Selection;
use super::shader_effects::ShaderEffectData;
use super::lod::LodData;
use super::sprite::{
    AnimationStateMachineData, AnimationStateMachineRuntime, SpriteAnimationPlayback, SpriteAnimatorData,
    SpriteData, SpriteSheetData,
};
use super::physics_2d::{Physics2dData, Physics2dEnabled, PhysicsJoint2d};
use super::tilemap::{TilemapData, TilemapEnabled};

/// The current engine mode.
#[derive(Resource, Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum EngineMode {
    #[default]
    Edit,
    Play,
    Paused,
}

impl EngineMode {
    pub fn is_edit(&self) -> bool {
        matches!(self, EngineMode::Edit)
    }

    pub fn is_playing(&self) -> bool {
        matches!(self, EngineMode::Play)
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            EngineMode::Edit => "edit",
            EngineMode::Play => "play",
            EngineMode::Paused => "paused",
        }
    }
}

/// Complete scene snapshot taken before entering Play mode.
/// Stores enough data to perfectly restore the entire scene on Stop.
#[derive(Resource, Default)]
pub struct SceneSnapshot {
    /// Snapshots of all forge entities at the moment Play was pressed.
    /// `parent_id` is filled in, unlike in most other snapshots.
    pub entities: Vec<EntitySnapshot>,
    /// The children of each object that had some, in their order.
    pub children: Vec<(String, Vec<String>)>,
    /// Selection state at snapshot time.
    pub selected_ids: Vec<String>,
    pub primary_id: Option<String>,
    /// The audio mixer. A script can change it, and it is saved with the scene.
    pub audio_buses: AudioBusConfig,
}

impl SceneSnapshot {
    /// The scene as its author made it, while a game runs or is paused. In Edit
    /// mode this is `None`: the live scene is the author's (#10615).
    ///
    /// It holds the parts of a saved scene that a game can change: the objects and
    /// the audio buses. The others (environment, quality, input bindings, assets
    /// and so on) are only changed by the author and stay changed after Stop, so a
    /// save reads them live.
    ///
    /// `editing` says that the editor shows Edit mode. The two can only disagree
    /// through a bug. The author then changes the live scene, so the snapshot would
    /// drop that work without a word: the live scene is the answer.
    ///
    /// `mode_changed` says that the mode changed in this very frame. Exports run at the end
    /// of it. With Play the game has then moved things already, and the editor has not heard
    /// of the mode yet. With Stop the objects have only just been put back. The snapshot holds
    /// the author's scene in both cases, with the edits that were sent before.
    pub fn authored(&self, mode: EngineMode, mode_changed: bool, editing: bool) -> Option<&Self> {
        if mode_changed {
            return Some(self);
        }
        if editing && !mode.is_edit() {
            tracing::error!("The editor shows Edit mode, but the engine is in {:?}; saving the live scene", mode);
        }
        (!mode.is_edit() && !editing).then_some(self)
    }

    /// For a scene that is opened while a game runs: from then on that is the
    /// scene that Stop goes back to and that a save stores.
    ///
    /// Only the author opens a scene. `forge.scene.load` plays a transition and
    /// loads nothing. If it ever does, it must not come here, or a save during Play
    /// would store the scene of the game over the one that is open.
    pub fn of_opened_scene(entities: &[EntitySnapshot], audio_buses: &AudioBusConfig) -> Self {
        let mut children: Vec<(String, Vec<String>)> = Vec::new();
        let mut index_of: std::collections::HashMap<&str, usize> = std::collections::HashMap::new();
        for entity in entities {
            let Some(parent_id) = entity.parent_id.as_deref() else { continue };
            let index = *index_of.entry(parent_id).or_insert_with(|| {
                children.push((parent_id.to_string(), Vec::new()));
                children.len() - 1
            });
            children[index].1.push(entity.entity_id.clone());
        }
        Self {
            entities: entities.to_vec(),
            children,
            selected_ids: Vec::new(),
            primary_id: None,
            audio_buses: audio_buses.clone(),
        }
    }
}

/// Marker component for entities spawned during Play mode.
/// All RuntimeEntity-tagged entities are despawned on Stop.
#[derive(Component)]
pub struct RuntimeEntity;

/// Systems that should only run in Edit mode.
#[derive(SystemSet, Debug, Clone, PartialEq, Eq, Hash)]
pub struct EditorSystemSet;

/// Editor sub-set for systems that mutate ECS components (runs first).
#[derive(SystemSet, Debug, Clone, PartialEq, Eq, Hash)]
pub struct EditorApplySet;

/// Editor sub-set for read-only emit/sync systems (runs after EditorApplySet).
#[derive(SystemSet, Debug, Clone, PartialEq, Eq, Hash)]
pub struct EditorEmitSet;

/// Systems that DRAIN a resync queue an undo/redo arm pushes to.
///
/// The undo and redo arms in `core/entity_factory.rs` are pure Rust: they
/// cannot emit, so they push onto `PendingCommands` resync queues and rely on
/// a bridge system to drain them in the same frame. Those drains are ordinary
/// `Update` systems in plain (non-`.chain()`ed) tuples, so without an explicit
/// constraint Bevy is free to schedule a drain BEFORE the arm that fills it,
/// and the editor mirror goes one frame stale on every undo. Which side wins
/// is ambiguous and reshuffles whenever an unrelated system is added — see
/// `feedback-engine-update-order-is-ambiguous`.
///
/// Ordering only. This set carries no run condition, so its members keep
/// running in Play exactly as they did before: it is deliberately NOT a
/// sub-set of `EditorSystemSet`, whose `in_edit_mode` condition would gate
/// them to Edit mode and silently stop skeleton removals during Play.
#[derive(SystemSet, Debug, Clone, PartialEq, Eq, Hash)]
pub struct ResyncDrainSet;

/// The mode-transition snapshot restore.
///
/// `bridge::core_systems::apply_mode_change_requests` puts the world back to its
/// pre-Play state on Play->Edit, re-inserting and removing components wholesale.
/// It is a BASELINE writer: everything it touches is being reset to what it was,
/// not edited.
///
/// Ordering only, no run condition. The set exists so that writers of the same
/// components can declare a precedence against it instead of inheriting whatever
/// the topological sort happens to produce (PF-1172 / #9274).
#[derive(SystemSet, Debug, Clone, PartialEq, Eq, Hash)]
pub struct ModeRestoreSet;

/// Systems that write `Physics2dData` / `Physics2dEnabled` from queued commands.
///
/// Part of [`PlayCommandSet`], so BEFORE [`ModeRestoreSet`]: the snapshot of Play
/// holds an edit that was sent with it, and Stop reverts what a script sent last.
/// An edit that the author sends in the very frame of Stop is reverted too. The
/// engine cannot tell the two apart (#10616; #9274 had chosen the other order).
///
/// Ordering only, no run condition — these systems are always-active and
/// metadata-only, and gating them to Edit mode would drop commands during Play.
#[derive(SystemSet, Debug, Clone, PartialEq, Eq, Hash)]
pub struct Physics2dWriteSet;

/// Systems that apply commands which a running game's scripts can send.
///
/// Ordered BEFORE [`ModeRestoreSet`]. Scripts send these every frame, so some
/// are still queued in the frame of Stop. Applied after the restore, they would
/// write the game's values into the authored scene, and a camera command would
/// become an undo step (#10579). Applied before it, the restore reverts them.
/// The edge also flushes deferred spawns, so that the restore can see them.
///
/// Ordering only, no run condition.
#[derive(SystemSet, Debug, Clone, PartialEq, Eq, Hash)]
pub struct PlayCommandSet;

/// Systems that should only run during Play (not Paused, not Edit).
///
/// Ordered BEFORE [`ModeRestoreSet`], so that in the frame of Stop nothing of the
/// game changes the scene after the restore, and the restore sees every object
/// that the game made (#10641).
#[derive(SystemSet, Debug, Clone, PartialEq, Eq, Hash)]
pub struct PlaySystemSet;

/// Systems that advance an animation. They also run in Edit mode, for a preview.
///
/// Ordered BEFORE [`ModeRestoreSet`]: they write authored components, and after the
/// restore they would move the scene once more.
#[derive(SystemSet, Debug, Clone, PartialEq, Eq, Hash)]
pub struct AnimationStepSet;

/// Systems that set up or tear down the state of a running game when the mode
/// changes: bodies, joints, controllers, runtime resources.
///
/// Ordered AFTER [`ModeRestoreSet`], so that they see the new mode in the frame of
/// the change. One frame later, Rapier would step the restored scene once with the
/// velocities of the game and move it for good (#10641).
#[derive(SystemSet, Debug, Clone, PartialEq, Eq, Hash)]
pub struct ModeFollowSet;

/// The drain of `component_resyncs`: after [`ModeRestoreSet`], which fills it too.
#[derive(SystemSet, Debug, Clone, PartialEq, Eq, Hash)]
pub struct ComponentResyncSet;

/// Every object that Stop has just put back. The restore writes all components, which
/// counts as a change. A system that derives the `Transform` from a changed component
/// (the pose of a clip, the depth of a sprite) must leave the restored one alone.
///
/// Kept for two frames, because such a system can run before the restore and see the
/// change in the next one.
#[derive(Component, Default)]
pub struct JustRestored(bool);

fn forget_restored(mut commands: Commands, mut restored: Query<(Entity, &mut JustRestored)>) {
    for (entity, mut restored) in &mut restored {
        if std::mem::replace(&mut restored.0, true) {
            commands.entity(entity).remove::<JustRestored>();
        }
    }
}

/// The place of each group of systems around the change of mode. Which system belongs
/// where is pinned by `every_bridge_system_has_a_place_around_the_mode_change`.
pub struct ModeOrderPlugin;

impl Plugin for ModeOrderPlugin {
    fn build(&self, app: &mut App) {
        app.configure_sets(Update, (PlayCommandSet, PlaySystemSet, AnimationStepSet).before(ModeRestoreSet))
            .configure_sets(Update, (ModeFollowSet, ComponentResyncSet).after(ModeRestoreSet))
            .add_systems(Update, super::skeletal_animation2d::stop_players_after_play.in_set(ModeFollowSet))
            .add_systems(Last, forget_restored);
    }
}

/// Run condition: true when in Edit mode.
pub fn in_edit_mode(mode: Res<EngineMode>) -> bool {
    mode.is_edit()
}

/// Run condition: true when actively playing (not paused).
pub fn in_play_mode(mode: Res<EngineMode>) -> bool {
    mode.is_playing()
}

/// Pending mode change requests from the bridge.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ModeChangeRequest {
    Play,
    Stop,
    Pause,
    Resume,
}

/// Take a snapshot of all forge entities.
pub fn snapshot_scene(
    query: &Query<(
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
        Option<&Mesh3d>,
        Option<&PointLight>,
        Option<&DirectionalLight>,
        Option<&SpotLight>,
        Option<&AssetRef>,
    )>,
    // The hierarchy rides on this tuple for the reason given for the last one.
    script_audio_query: &Query<(&EntityId, Option<&ScriptData>, Option<&AudioData>, Option<&AudioEnabled>, Option<&ChildOf>, Option<&Children>)>,
    reverb_particle_shader_query: &Query<(&EntityId, Option<&super::reverb_zone::ReverbZoneData>, Option<&super::reverb_zone::ReverbZoneEnabled>, Option<&ParticleData>, Option<&ParticleEnabled>, Option<&ShaderEffectData>)>,
    csg_sprite_physics2d_query: &Query<(&EntityId, Option<&CsgMeshData>, Option<&SpriteData>, Option<&Physics2dData>, Option<&Physics2dEnabled>, Option<&PhysicsJoint2d>, Option<&SpriteSheetData>, Option<&SpriteAnimatorData>, Option<&AnimationStateMachineData>)>,
    procedural_joint_gc_camera_query: &Query<(&EntityId, Option<&super::procedural_mesh::ProceduralMeshData>, Option<&JointData>, Option<&super::game_components::GameComponents>, Option<&GameCameraData>, Option<&ActiveGameCamera>)>,
    // Terrain and the animation clip ride on this tuple rather than new params:
    // the calling system is one param short of the 16-param ECS limit, and the
    // 15-element tuple limit leaves room here. Both are restored by
    // `spawn_from_snapshot`, so omitting them means a terrain or an animated
    // entity deleted during Play comes back stripped on Stop.
    tilemap_skeleton2d_query: &Query<(&EntityId, Option<&TilemapData>, Option<&TilemapEnabled>, Option<&super::skeleton2d::SkeletonData2d>, Option<&super::skeleton2d::SkeletonEnabled2d>, Option<&super::skeletal_animation2d::SkeletalAnimation2d>, Option<&LodData>, Option<&super::terrain::TerrainData>, Option<&super::terrain::TerrainMeshData>, Option<&super::animation_clip::AnimationClipData>)>,
    selection: &Selection,
    audio_buses: &AudioBusConfig,
) -> SceneSnapshot {
    use std::collections::HashMap;

    // Materialize each secondary query into a HashMap keyed by entity-ID string.
    // This converts N×M inner-loop lookups (O(N²)) to O(N) total.
    let ids: HashMap<Entity, &str> = query.iter().map(|row| (row.0, row.1 .0.as_str())).collect();
    let id_of = |entity: Entity| ids.get(&entity).map(|id| id.to_string());

    type ScriptAudioRow = (Option<ScriptData>, Option<AudioData>, bool, Option<String>);
    let script_audio_map: HashMap<&str, ScriptAudioRow> = script_audio_query.iter()
        .map(|(eid, sd, ad, ae, parent, _)| (eid.0.as_str(), (sd.cloned(), ad.cloned(), ae.is_some(), parent.and_then(|p| id_of(p.parent())))))
        .collect();
    let children = script_audio_query.iter()
        .filter_map(|(eid, .., children)| Some((eid.0.clone(), children?.iter().filter_map(id_of).collect())))
        .collect();

    type ReverbParticleShaderRow = (Option<super::reverb_zone::ReverbZoneData>, bool, Option<ParticleData>, bool, Option<ShaderEffectData>);
    let reverb_particle_shader_map: HashMap<&str, ReverbParticleShaderRow> = reverb_particle_shader_query.iter()
        .map(|(eid, rzd, rze, pd, pe, sed)| (eid.0.as_str(), (rzd.cloned(), rze.is_some(), pd.cloned(), pe.is_some(), sed.cloned())))
        .collect();

    type CsgSpritePhysics2dRow = (Option<CsgMeshData>, Option<SpriteData>, Option<Physics2dData>, bool, Option<PhysicsJoint2d>, Option<SpriteSheetData>, Option<SpriteAnimatorData>, Option<AnimationStateMachineData>);
    let csg_sprite_physics2d_map: HashMap<&str, CsgSpritePhysics2dRow> = csg_sprite_physics2d_query.iter()
        .map(|(eid, cmd, sd, p2d, p2e, j2d, sheet, animator, machine)| (eid.0.as_str(), (cmd.cloned(), sd.cloned(), p2d.cloned(), p2e.is_some(), j2d.cloned(), sheet.cloned(), animator.cloned(), machine.cloned())))
        .collect();

    type ProceduralJointGcCameraRow = (Option<super::procedural_mesh::ProceduralMeshData>, Option<JointData>, Option<super::game_components::GameComponents>, Option<GameCameraData>, bool);
    let procedural_joint_gc_camera_map: HashMap<&str, ProceduralJointGcCameraRow> = procedural_joint_gc_camera_query.iter()
        .map(|(eid, pmd, jd, gc, gcd, agc)| (eid.0.as_str(), (pmd.cloned(), jd.cloned(), gc.cloned(), gcd.cloned(), agc.is_some())))
        .collect();

    type TilemapSkeleton2dRow = (Option<TilemapData>, bool, Option<super::skeleton2d::SkeletonData2d>, bool, Option<Vec<super::skeletal_animation2d::SkeletalAnimation2d>>, Option<LodData>, Option<super::terrain::TerrainData>, Option<super::terrain::TerrainMeshData>, Option<super::animation_clip::AnimationClipData>);
    let tilemap_skeleton2d_map: HashMap<&str, TilemapSkeleton2dRow> = tilemap_skeleton2d_query.iter()
        .map(|(eid, tmd, tme, sd, se, sa, ld, td, tmesh, acd)| (eid.0.as_str(), (tmd.cloned(), tme.is_some(), sd.cloned(), se.is_some(), sa.cloned().map(|a| vec![a]), ld.cloned(), td.cloned(), tmesh.cloned(), acd.cloned())))
        .collect();

    let mut entities = Vec::new();

    for (_, eid, ename, transform, visible, ent_type, mat_data, light_data, phys_data, phys_enabled, mesh, point_light, dir_light, spot_light, asset_ref) in query.iter() {
        // Use EntityType component if available, else guess from components
        let entity_type = if let Some(et) = ent_type {
            *et
        } else if point_light.is_some() {
            EntityType::PointLight
        } else if dir_light.is_some() {
            EntityType::DirectionalLight
        } else if spot_light.is_some() {
            EntityType::SpotLight
        } else if mesh.is_some() {
            EntityType::Cube
        } else {
            continue; // Skip non-forge entities (camera, lights from scene setup, etc.)
        };

        // O(1) lookups via pre-built HashMaps (was O(N) per entity)
        let (script_data, audio_data, audio_enabled, parent_id) = script_audio_map.get(eid.0.as_str())
            .map(|(sd, ad, ae, parent)| (sd.clone(), ad.clone(), *ae, parent.clone()))
            .unwrap_or((None, None, false, None));

        let (reverb_zone_data, reverb_zone_enabled, particle_data, particle_enabled, shader_effect_data) = reverb_particle_shader_map.get(eid.0.as_str())
            .map(|(rzd, rze, pd, pe, sed)| (rzd.clone(), *rze, pd.clone(), *pe, sed.clone()))
            .unwrap_or((None, false, None, false, None));

        let (csg_mesh_data, sprite_data, physics2d_data_pre, physics2d_enabled_pre, joint2d_data_pre, sprite_sheet_data, sprite_animator_data, animation_state_machine_data) = csg_sprite_physics2d_map.get(eid.0.as_str())
            .map(|(cmd, sd, p2d, p2e, j2d, sheet, animator, machine)| (cmd.clone(), sd.clone(), p2d.clone(), *p2e, j2d.clone(), sheet.clone(), animator.clone(), machine.clone()))
            .unwrap_or((None, None, None, false, None, None, None, None));

        let (procedural_mesh_data, joint_data, game_components, game_camera_data, active_game_camera) = procedural_joint_gc_camera_map.get(eid.0.as_str())
            .map(|(pmd, jd, gc, gcd, agc)| (pmd.clone(), jd.clone(), gc.clone(), gcd.clone(), *agc))
            .unwrap_or((None, None, None, None, false));

        let (tilemap_data, tilemap_enabled, skeleton2d_data, skeleton2d_enabled, skeletal_animations, lod_data, terrain_data, terrain_mesh_data, animation_clip_data) = tilemap_skeleton2d_map.get(eid.0.as_str())
            .map(|(tmd, tme, sd, se, sa, ld, td, tmesh, acd)| (tmd.clone(), *tme, sd.clone(), *se, sa.clone(), ld.clone(), td.clone(), tmesh.clone(), acd.clone()))
            .unwrap_or((None, false, None, false, None, None, None, None, None));

        let mut snap = EntitySnapshot::new(
            eid.0.clone(),
            entity_type,
            ename.0.clone(),
            TransformSnapshot::from(transform),
        );
        snap.visible = visible.0;
        snap.material_data = mat_data.cloned();
        snap.light_data = light_data.cloned();
        snap.physics_data = phys_data.cloned();
        snap.physics_enabled = phys_enabled.is_some();
        snap.asset_ref = asset_ref.cloned();
        snap.script_data = script_data;
        snap.audio_data = audio_data;
        // EntitySnapshot::new defaults audio_enabled to true (serde back-compat
        // for scenes saved before the field existed), so this assignment is
        // load-bearing: without it a muted entity comes back playing on
        // Play→Stop, the same enablement-marker trap PF-1193 fixed elsewhere.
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
        snap.tilemap_data = tilemap_data;
        snap.tilemap_enabled = tilemap_enabled;
        snap.skeleton2d_data = skeleton2d_data;
        snap.skeleton2d_enabled = skeleton2d_enabled;
        snap.skeletal_animations = skeletal_animations;
        snap.terrain_data = terrain_data;
        snap.terrain_mesh_data = terrain_mesh_data;
        snap.lod_data = lod_data;
        snap.physics2d_data = physics2d_data_pre;
        snap.physics2d_enabled = physics2d_enabled_pre;
        snap.joint2d_data = joint2d_data_pre;
        snap.parent_id = parent_id;
        entities.push(snap);
    }

    SceneSnapshot {
        entities,
        children,
        selected_ids: selection.selected_ids(),
        primary_id: selection.primary_id.clone(),
        audio_buses: audio_buses.clone(),
    }
}

/// Restore scene from snapshot: reset all entity state to snapshot values,
/// despawn runtime entities, and respawn any that were deleted during play.
pub fn restore_scene(
    commands: &mut Commands,
    snapshot: &SceneSnapshot,
    entity_query: &mut Query<(
        Entity,
        &EntityId,
        &mut Transform,
        &mut EntityName,
        &mut EntityVisible,
        Option<&mut MaterialData>,
        Option<&mut LightData>,
        Option<&mut PhysicsData>,
    ), Without<Undeletable>>,
    runtime_query: &Query<Entity, With<RuntimeEntity>>,
    meshes: &mut ResMut<Assets<Mesh>>,
    materials: &mut ResMut<Assets<StandardMaterial>>,
) {
    // The state of the game ends here. A Stop and a Play can come in one update, and then
    // no later system sees Edit.
    commands.remove_resource::<super::game_components::GameComponentRuntime>();

    // 1. Collect existing entity IDs
    let existing_ids: Vec<String> = entity_query.iter().map(|(_, eid, ..)| eid.0.clone()).collect();

    // 2. Restore transforms and base component data for entities that still exist.
    // Build a map from entity_id -> snapshot for O(1) lookups.
    let snapshot_map: std::collections::HashMap<&str, &EntitySnapshot> = snapshot.entities.iter()
        .map(|s| (s.entity_id.as_str(), s))
        .collect();

    for (entity, eid, mut transform, mut name, mut visible, mat_data, light_data, phys_data) in entity_query.iter_mut() {
        if let Some(snap) = snapshot_map.get(eid.0.as_str()) {
            commands.entity(entity).insert(JustRestored::default());
            // Restore transform
            *transform = snap.transform.to_transform();
            // Restore name
            name.0 = snap.name.clone();
            // Restore visibility
            visible.0 = snap.visible;

            // `MaterialData` / `LightData` / `PhysicsData` come in as
            // `Option<&mut …>` from the restore query, so all FOUR cases have to
            // be handled — an `if let (Some(..), Some(..))` covers only one and
            // silently no-ops on both asymmetric directions:
            //   (Some, Some) the entity kept it   -> write the snapshot value in place
            //   (None, Some) Play REMOVED it      -> insert it back
            //   (Some, None) Play CREATED it      -> remove it, it is not scene data
            //   (None, None) never had it         -> nothing to do
            // The snapshot's `None` is authoritative for the remove: the primary
            // query in `snapshot_scene` takes each of these as `Option<&…>` and
            // requires only `EntityId`/`Transform`/`EntityName`/`EntityVisible`,
            // so any entity captured at all was probed for all three.
            match (mat_data, &snap.material_data) {
                (Some(mut mat), Some(snap_mat)) => *mat = snap_mat.clone(),
                (None, Some(snap_mat)) => {
                    commands.entity(entity).insert(snap_mat.clone());
                }
                (Some(_), None) => {
                    commands.entity(entity).remove::<MaterialData>();
                }
                (None, None) => {}
            }
            match (light_data, &snap.light_data) {
                (Some(mut light), Some(snap_light)) => *light = snap_light.clone(),
                (None, Some(snap_light)) => {
                    commands.entity(entity).insert(snap_light.clone());
                }
                (Some(_), None) => {
                    commands.entity(entity).remove::<LightData>();
                }
                (None, None) => {}
            }
            match (phys_data, &snap.physics_data) {
                (Some(mut phys), Some(snap_phys)) => *phys = snap_phys.clone(),
                (None, Some(snap_phys)) => {
                    commands.entity(entity).insert(snap_phys.clone());
                }
                (Some(_), None) => {
                    commands.entity(entity).remove::<PhysicsData>();
                }
                (None, None) => {}
            }
            // For components not in the query (script, audio, particles, etc.),
            // commands.entity().insert() is used to queue the restore.
            //
            // Every one of these is paired with a `remove` on the `None` branch.
            // An insert-only restore is half a restore: it puts the snapshot
            // back but keeps whatever Play added, so a component created at
            // runtime on an entity that had none survives Stop, leaks into the
            // edit scene and is written to `projects.sceneData` on the next
            // save. The `None` is safe to act on for the same reason as above —
            // every secondary query in `snapshot_scene` requires only
            // `&EntityId` and takes its components as `Option<&…>`, so every
            // forge entity is present in every materialized map and a `None`
            // means "had no such component", never "was not captured".
            if let Some(ref snap_script) = snap.script_data {
                commands.entity(entity).insert(snap_script.clone());
            } else {
                commands.entity(entity).remove::<ScriptData>();
            }
            if let Some(ref snap_audio) = snap.audio_data {
                commands.entity(entity).insert(snap_audio.clone());
            } else {
                commands.entity(entity).remove::<AudioData>();
            }
            // The marker is a separate component from the data, so it needs the
            // same insert/remove pair every other marker here uses — an entity
            // muted during Play must stay muted after Stop, and one unmuted
            // during Play must not be left with a stale marker.
            if snap.audio_data.is_some() && snap.audio_enabled {
                commands.entity(entity).insert(AudioEnabled);
            } else {
                commands.entity(entity).remove::<AudioEnabled>();
            }
            if let Some(ref snap_particle) = snap.particle_data {
                commands.entity(entity).insert(snap_particle.clone());
            } else {
                commands.entity(entity).remove::<ParticleData>();
            }
            // Restore ParticleEnabled marker (was missing — particles stopped after Play→Stop)
            if snap.particle_enabled {
                commands.entity(entity).insert(ParticleEnabled);
            } else {
                commands.entity(entity).remove::<ParticleEnabled>();
            }
            if let Some(ref rzd) = snap.reverb_zone_data {
                commands.entity(entity).insert(rzd.clone());
            } else {
                commands
                    .entity(entity)
                    .remove::<super::reverb_zone::ReverbZoneData>();
            }
            // Restore marker components — insert when enabled, REMOVE when disabled
            // (without remove, components enabled before play but disabled during play
            // would remain enabled after stop, corrupting scene state)
            if snap.reverb_zone_enabled {
                commands
                    .entity(entity)
                    .insert(super::reverb_zone::ReverbZoneEnabled);
            } else {
                commands
                    .entity(entity)
                    .remove::<super::reverb_zone::ReverbZoneEnabled>();
            }
            if let Some(ref sed) = snap.shader_effect_data {
                commands.entity(entity).insert(sed.clone());
            } else {
                commands.entity(entity).remove::<ShaderEffectData>();
            }
            if let Some(ref jd) = snap.joint_data {
                commands.entity(entity).insert(jd.clone());
            } else {
                commands.entity(entity).remove::<JointData>();
            }
            if let Some(ref gc) = snap.game_components {
                commands.entity(entity).insert(gc.clone());
            } else {
                commands
                    .entity(entity)
                    .remove::<super::game_components::GameComponents>();
            }
            if let Some(ref gcd) = snap.game_camera_data {
                commands.entity(entity).insert(gcd.clone());
            } else {
                commands.entity(entity).remove::<GameCameraData>();
            }
            if snap.active_game_camera {
                commands.entity(entity).insert(ActiveGameCamera);
            } else {
                commands.entity(entity).remove::<ActiveGameCamera>();
            }
            if let Some(ref sd) = snap.sprite_data {
                commands.entity(entity).insert(sd.clone());
            } else {
                commands
                    .entity(entity)
                    .remove::<super::sprite::SpriteData>();
            }
            if let Some(ref sheet) = snap.sprite_sheet_data {
                commands.entity(entity).insert(sheet.clone());
            } else {
                commands.entity(entity).remove::<SpriteSheetData>();
            }
            // Inserting these two also starts playback again from the authored
            // values: see `sprite_animation::start_sprite_playback`.
            if let Some(ref animator) = snap.sprite_animator_data {
                commands
                    .entity(entity)
                    .insert((animator.clone(), SpriteAnimationPlayback::default()));
            } else {
                commands
                    .entity(entity)
                    .remove::<(SpriteAnimatorData, SpriteAnimationPlayback)>();
            }
            if let Some(ref machine) = snap.animation_state_machine_data {
                commands.entity(entity).insert(machine.clone());
            } else {
                commands
                    .entity(entity)
                    .remove::<(AnimationStateMachineData, AnimationStateMachineRuntime)>();
            }
            if let Some(ref tmd) = snap.tilemap_data {
                commands.entity(entity).insert(tmd.clone());
            } else {
                commands.entity(entity).remove::<TilemapData>();
            }
            if snap.tilemap_enabled {
                commands.entity(entity).insert(TilemapEnabled);
            } else {
                commands.entity(entity).remove::<TilemapEnabled>();
            }
            if let Some(ref s2d) = snap.skeleton2d_data {
                commands.entity(entity).insert(s2d.clone());
            } else {
                commands
                    .entity(entity)
                    .remove::<super::skeleton2d::SkeletonData2d>();
            }
            if snap.skeleton2d_enabled {
                commands
                    .entity(entity)
                    .insert(super::skeleton2d::SkeletonEnabled2d);
            } else {
                commands
                    .entity(entity)
                    .remove::<super::skeleton2d::SkeletonEnabled2d>();
            }
            // `snapshot_scene` captures `skeletal_animations` above, and every
            // other field materialized from the same query row (tilemap_data,
            // skeleton2d_data, lod_data) is restored here — this one was
            // captured and then dropped, so a rigged 2D entity lost its
            // animation on Play→Stop. Both sibling rebuild paths already carry
            // it (`entity_factory::spawn_from_snapshot`,
            // `component_carry::insert_aux_components`), including the same
            // "the ECS holds at most one, the snapshot stores a Vec to match
            // the file format" contract.
            //
            // Paired with a remove, unlike its sibling data restores above: an
            // animation created during Play (`create_skeletal_animation2d`) on
            // an entity that had none must not survive Stop. The snapshot's
            // `None` here is authoritative — `tilemap_skeleton2d_query` requires
            // only `EntityId`, so every forge entity is in that map and a `None`
            // means "had no animation", never "was not captured".
            if let Some(anim) = snap.skeletal_animations.as_ref().and_then(|a| a.first()) {
                commands.entity(entity).insert(anim.clone());
            } else {
                commands
                    .entity(entity)
                    .remove::<super::skeletal_animation2d::SkeletalAnimation2d>();
            }
            if let Some(ref ld) = snap.lod_data {
                commands.entity(entity).insert(ld.clone());
            } else {
                commands.entity(entity).remove::<LodData>();
            }
            // `terrain_data`, `terrain_mesh_data` and `animation_clip_data` come
            // from the same `tilemap_skeleton2d_query` row as everything above and
            // are written into the snapshot by `snapshot_scene`, but nothing read
            // them back — so a terrain sculpted away during Play stayed away, and
            // an animation clip added during Play leaked into the editor scene.
            // `insert_aux_components` already carries all three on the sibling
            // rebuild path, which is what made the omission here invisible.
            //
            // Paired insert/remove for the same reason as the components above:
            // the query requires only `EntityId`, so every forge entity is in the
            // map and a `None` means "had none", never "was not captured".
            //
            // `TerrainMeshData` is restored after `TerrainData` because terrain
            // regenerates its heightmap mesh whenever `TerrainData` changes; the
            // snapshot's mesh is the authored one and must win.
            if let Some(ref td) = snap.terrain_data {
                commands.entity(entity).insert(td.clone());
            } else {
                commands
                    .entity(entity)
                    .remove::<super::terrain::TerrainData>();
            }
            if let Some(ref tmd) = snap.terrain_mesh_data {
                commands.entity(entity).insert(tmd.clone());
            } else {
                commands
                    .entity(entity)
                    .remove::<super::terrain::TerrainMeshData>();
            }
            if let Some(ref acd) = snap.animation_clip_data {
                commands.entity(entity).insert(acd.clone());
            } else {
                commands
                    .entity(entity)
                    .remove::<super::animation_clip::AnimationClipData>();
            }
            if snap.physics_enabled {
                commands.entity(entity).insert(PhysicsEnabled);
            } else {
                commands.entity(entity).remove::<PhysicsEnabled>();
            }
            // A script can switch the 2D physics (#10616).
            if let Some(ref p2d) = snap.physics2d_data {
                commands.entity(entity).insert(p2d.clone());
            } else {
                commands.entity(entity).remove::<Physics2dData>();
            }
            if snap.physics2d_enabled {
                commands.entity(entity).insert(Physics2dEnabled);
            } else {
                commands.entity(entity).remove::<Physics2dEnabled>();
            }
            if let Some(ref j2d) = snap.joint2d_data {
                commands.entity(entity).insert(j2d.clone());
            } else {
                commands.entity(entity).remove::<PhysicsJoint2d>();
            }
        }
    }

    // 3. Respawn entities that were deleted during play
    for snap in &snapshot.entities {
        if !existing_ids.contains(&snap.entity_id) {
            // `ResyncReport::Each`: these entities were despawned during Play
            // and nothing else on the Stop path tells the browser they are
            // back — `ENGINE_MODE_CHANGED` carries only the mode. The count is
            // bounded by what the running game deleted, and the per-frame drain
            // budget in `PendingCommands::take_component_resyncs` bounds the
            // cost of a game that deleted a great many.
            let entity = super::entity_factory::spawn_from_snapshot(
                commands,
                meshes,
                materials,
                snap,
                crate::core::component_resync::ResyncReport::Each,
            );
            commands.entity(entity).insert(JustRestored::default());
        }
    }

    // 4. Put every object back under its parent, in its order. Transforms are
    // relative to the parent, so this is also what puts it back in its place.
    super::entity_tree::restore_hierarchy(
        commands,
        snapshot.entities.iter().map(|snap| (snap.entity_id.clone(), snap.parent_id.clone())).collect(),
        snapshot.children.clone(),
    );

    // 5. Despawn what the game made, marked as such or not. Last, because step 4
    // has now taken out every authored object. The editor camera can still be under
    // one of these, so those with an id go first: `despawn_recorded` moves it out.
    let snapshot_ids: std::collections::HashSet<&str> = snapshot.entities.iter().map(|s| s.entity_id.as_str()).collect();
    let made_by_the_game = existing_ids.into_iter().filter(|id| !snapshot_ids.contains(id.as_str())).collect();
    super::entity_tree::despawn_recorded(commands, made_by_the_game);
    for entity in runtime_query.iter() {
        commands.entity(entity).try_despawn();
    }
}

#[cfg(test)]
mod scene_round_trip_tests {
    //! Behavioural coverage for the Edit → Play → Stop scene round trip.
    //!
    //! [`snapshot_scene`] captures the scene the instant Play is pressed and
    //! [`restore_scene`] rebuilds it on Stop. Anything the pair drops is silent
    //! user data loss that only surfaces *after* someone plays their game, so
    //! every assertion here is on a restored component VALUE, never on an
    //! entity count alone.
    //!
    //! Fixtures are deliberately built OFF the component defaults. A test whose
    //! expected value happens to equal `Default::default()` is satisfied by a
    //! regression that inserts a blank struct, which is exactly the failure mode
    //! this module exists to catch (same warning as
    //! `entity_factory::physics2d_history_tests`).
    //!
    //! Both functions take `&Query<..>` rather than `SystemParam`s, so the tests
    //! drive them through the two thin wrapper systems below — the same shapes
    //! `bridge::core_systems::apply_mode_change_requests` passes at the real
    //! call site.

    use super::*;
    use crate::core::game_camera::GameCameraMode;
    use crate::core::game_components::{
        GameComponentData, GameComponents, HealthData, WinConditionData, WinConditionType,
    };
    use crate::core::physics::{JointLimits, JointMotor, JointType};
    use crate::core::reverb_zone::{ReverbZoneData, ReverbZoneEnabled};
    use crate::core::skeletal_animation2d::{BoneKeyframe, EasingType2d, SkeletalAnimation2d};
    use crate::core::skeleton2d::{Bone2dDef, SkeletonData2d, SkeletonEnabled2d};
    use crate::core::sprite::{SpriteAnchor, SpriteData};
    use crate::core::tilemap::{CollisionShape, TilemapLayer, TilemapOrigin};
    use std::collections::HashMap;

    // ---------------------------------------------------------------------
    // Harness
    // ---------------------------------------------------------------------

    /// Writes the Play-time snapshot into the `SceneSnapshot` resource, exactly
    /// as the bridge does on `ModeChangeRequest::Play`.
    #[allow(clippy::type_complexity, clippy::too_many_arguments)]
    fn snapshot_system(
        query: Query<(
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
            Option<&Mesh3d>,
            Option<&PointLight>,
            Option<&DirectionalLight>,
            Option<&SpotLight>,
            Option<&AssetRef>,
        )>,
        script_audio_query: Query<(
            &EntityId,
            Option<&ScriptData>,
            Option<&AudioData>,
            Option<&AudioEnabled>,
            Option<&ChildOf>,
            Option<&Children>,
        )>,
        reverb_particle_shader_query: Query<(
            &EntityId,
            Option<&ReverbZoneData>,
            Option<&ReverbZoneEnabled>,
            Option<&ParticleData>,
            Option<&ParticleEnabled>,
            Option<&ShaderEffectData>,
        )>,
        csg_sprite_physics2d_query: Query<(
            &EntityId,
            Option<&CsgMeshData>,
            Option<&SpriteData>,
            Option<&Physics2dData>,
            Option<&Physics2dEnabled>,
            Option<&PhysicsJoint2d>,
            Option<&SpriteSheetData>,
            Option<&SpriteAnimatorData>,
            Option<&AnimationStateMachineData>,
        )>,
        procedural_joint_gc_camera_query: Query<(
            &EntityId,
            Option<&crate::core::procedural_mesh::ProceduralMeshData>,
            Option<&JointData>,
            Option<&GameComponents>,
            Option<&GameCameraData>,
            Option<&ActiveGameCamera>,
        )>,
        tilemap_skeleton2d_query: Query<(
            &EntityId,
            Option<&TilemapData>,
            Option<&TilemapEnabled>,
            Option<&SkeletonData2d>,
            Option<&SkeletonEnabled2d>,
            Option<&SkeletalAnimation2d>,
            Option<&LodData>,
            Option<&crate::core::terrain::TerrainData>,
            Option<&crate::core::terrain::TerrainMeshData>,
            Option<&crate::core::animation_clip::AnimationClipData>,
        )>,
        selection: Res<Selection>,
        mut out: ResMut<SceneSnapshot>,
    ) {
        *out = snapshot_scene(
            &query,
            &script_audio_query,
            &reverb_particle_shader_query,
            &csg_sprite_physics2d_query,
            &procedural_joint_gc_camera_query,
            &tilemap_skeleton2d_query,
            &selection,
            &AudioBusConfig::default(),
        );
    }

    /// Rebuilds the scene from the stored snapshot, as the bridge does on
    /// `ModeChangeRequest::Stop`.
    #[allow(clippy::type_complexity)]
    fn restore_system(
        mut commands: Commands,
        snapshot: Res<SceneSnapshot>,
        mut entity_query: Query<
            (
                Entity,
                &EntityId,
                &mut Transform,
                &mut EntityName,
                &mut EntityVisible,
                Option<&mut MaterialData>,
                Option<&mut LightData>,
                Option<&mut PhysicsData>,
            ),
            Without<Undeletable>,
        >,
        runtime_query: Query<Entity, With<RuntimeEntity>>,
        mut meshes: ResMut<Assets<Mesh>>,
        mut materials: ResMut<Assets<StandardMaterial>>,
    ) {
        restore_scene(
            &mut commands,
            &snapshot,
            &mut entity_query,
            &runtime_query,
            &mut meshes,
            &mut materials,
        );
    }

    fn test_world() -> World {
        let mut world = World::new();
        world.insert_resource(Assets::<Mesh>::default());
        world.insert_resource(Assets::<StandardMaterial>::default());
        world.insert_resource(Selection::default());
        world.insert_resource(SceneSnapshot::default());
        world
    }

    /// Press Play: capture the scene.
    fn press_play(world: &mut World) {
        let mut schedule = Schedule::default();
        schedule.add_systems(snapshot_system);
        schedule.run(world);
    }

    /// Press Stop: rebuild the scene from the captured snapshot.
    fn press_stop(world: &mut World) {
        let mut schedule = Schedule::default();
        schedule.add_systems(restore_system);
        schedule.run(world);
        // `restore_scene` queues respawns and component inserts through
        // `Commands`; the assertions that follow must see them applied.
        world.flush();
    }

    /// Entities are addressed by their string `EntityId`, never their `Entity` —
    /// one deleted during Play comes back with a fresh `Entity` index.
    fn lookup(world: &mut World, id: &str) -> Option<Entity> {
        let mut query = world.query::<(Entity, &EntityId)>();
        query
            .iter(world)
            .find(|(_, eid)| eid.0 == id)
            .map(|(entity, _)| entity)
    }

    fn find(world: &mut World, id: &str) -> Entity {
        lookup(world, id).unwrap_or_else(|| panic!("no entity with EntityId {id}"))
    }

    fn count_with_id(world: &mut World, id: &str) -> usize {
        let mut query = world.query::<&EntityId>();
        query.iter(world).filter(|eid| eid.0 == id).count()
    }

    fn get<T: Component + Clone>(world: &mut World, id: &str) -> Option<T> {
        let entity = find(world, id);
        world.entity(entity).get::<T>().cloned()
    }

    fn has<T: Component>(world: &mut World, id: &str) -> bool {
        let entity = find(world, id);
        world.entity(entity).contains::<T>()
    }

    // ---------------------------------------------------------------------
    // Fixtures — every value below is off its type's Default on purpose.
    // ---------------------------------------------------------------------

    fn authored_transform() -> Transform {
        Transform {
            translation: Vec3::new(1.5, -2.25, 3.75),
            rotation: Quat::from_rotation_y(std::f32::consts::FRAC_PI_3),
            scale: Vec3::new(2.0, 0.5, 4.0),
        }
    }

    fn authored_material() -> MaterialData {
        MaterialData {
            base_color: [0.11, 0.22, 0.33, 0.44],
            metallic: 0.77,
            perceptual_roughness: 0.13,
            emissive: [0.9, 0.1, 0.2, 1.0],
            double_sided: true,
            ..Default::default()
        }
    }

    fn authored_physics() -> PhysicsData {
        PhysicsData {
            restitution: 0.91,
            friction: 0.07,
            density: 4.25,
            gravity_scale: 2.5,
            lock_rotation_y: true,
            is_sensor: true,
            ..Default::default()
        }
    }

    fn authored_script() -> ScriptData {
        ScriptData {
            source: "forge.entity.setPosition(0, 10, 0);".to_string(),
            enabled: true,
            template: Some("patrol".to_string()),
        }
    }

    fn authored_audio() -> AudioData {
        AudioData {
            asset_id: Some("asset-theme".to_string()),
            volume: 0.42,
            pitch: 1.75,
            loop_audio: true,
            spatial: true,
            bus: "music".to_string(),
            ..Default::default()
        }
    }

    fn authored_particles() -> ParticleData {
        ParticleData {
            max_particles: 77,
            lifetime_min: 3.5,
            lifetime_max: 9.5,
            linear_drag: 0.35,
            size_start: 2.5,
            world_space: false,
            ..Default::default()
        }
    }

    fn authored_game_components() -> GameComponents {
        let mut gc = GameComponents::default();
        gc.add(GameComponentData::Health(HealthData {
            max_hp: 55.0,
            current_hp: 55.0,
            invincibility_secs: 1.25,
            respawn_on_death: false,
            respawn_point: [3.0, 4.0, 5.0],
            despawn_on_death: false,
        }));
        gc.add(GameComponentData::WinCondition(WinConditionData {
            condition_type: WinConditionType::Score,
            target_score: Some(37),
            target_entity_id: None,
        }));
        gc
    }

    fn authored_game_camera() -> GameCameraData {
        GameCameraData {
            mode: GameCameraMode::ThirdPersonFollow {
                offset: Vec3::new(1.5, 9.0, -3.25),
                damping: 7.5,
                min_distance: 1.25,
                max_distance: 22.0,
                look_at_target: false,
                collision_avoidance: false,
            },
            target_entity: Some("hero".to_string()),
            ..Default::default()
        }
    }

    fn authored_light() -> LightData {
        LightData {
            intensity: 4_242.0,
            color: [0.25, 0.5, 0.75],
            shadows_enabled: true,
            range: 33.0,
            radius: 1.5,
            ..LightData::point()
        }
    }

    fn authored_skeletal_animation() -> SkeletalAnimation2d {
        let mut tracks = HashMap::new();
        tracks.insert(
            "arm".to_string(),
            vec![BoneKeyframe {
                time: 0.75,
                position: Some([3.0, 4.0]),
                rotation: Some(1.25),
                scale: Some([2.0, 2.0]),
                easing: EasingType2d::EaseInOut,
            }],
        );
        SkeletalAnimation2d {
            name: "wave".to_string(),
            duration: 2.75,
            looping: true,
            tracks,
        }
    }

    fn authored_lod() -> LodData {
        LodData {
            lod_distances: [7.0, 17.0, 27.0],
            auto_generate: true,
            lod_ratios: [0.8, 0.4, 0.2],
            current_lod: 2,
        }
    }

    fn authored_sprite() -> SpriteData {
        SpriteData {
            texture_asset_id: Some("asset-hero-sheet".to_string()),
            color_tint: [0.1, 0.2, 0.3, 0.9],
            flip_x: true,
            flip_y: false,
            custom_size: Some([3.5, 6.5]),
            sorting_layer: "foreground".to_string(),
            sorting_order: 12,
            anchor: SpriteAnchor::TopLeft,
        }
    }

    fn authored_reverb() -> ReverbZoneData {
        ReverbZoneData {
            preset: "cave".to_string(),
            wet_mix: 0.83,
            decay_time: 6.5,
            pre_delay: 45.0,
            blend_radius: 3.25,
            priority: 7,
            ..Default::default()
        }
    }

    fn authored_tilemap() -> TilemapData {
        // `TilemapData::default()` is 32×32 tiles, a 20×15 map, one visible
        // non-collision "Layer 1" and a TopLeft origin — every field below is
        // off that, so an `insert(default())` regression fails.
        TilemapData {
            tileset_asset_id: "asset-dungeon-tiles".to_string(),
            tile_size: [48, 24],
            map_size: [3, 2],
            layers: vec![TilemapLayer {
                name: "Collision".to_string(),
                tiles: vec![Some(7), None, Some(9), None, Some(11), None],
                visible: false,
                opacity: 0.65,
                is_collision: true,
                // Distinctive per-cell shapes so the mode-transition carry test
                // proves collision authoring survives Play/Stop, not only the
                // layer-level flag (OP-04).
                collision_shapes: vec![
                    CollisionShape::Full,
                    CollisionShape::None,
                    CollisionShape::HalfTop,
                    CollisionShape::None,
                    CollisionShape::SlopeLeft,
                    CollisionShape::None,
                ],
            }],
            origin: TilemapOrigin::Center,
        }
    }

    fn authored_skeleton2d() -> SkeletonData2d {
        // The default rig is a single unrotated "root" bone with an "default"
        // active skin; this one shares neither.
        SkeletonData2d {
            bones: vec![Bone2dDef {
                name: "spine".to_string(),
                parent_bone: Some("root".to_string()),
                local_position: [1.0, 2.0, 3.0],
                local_rotation: 42.5,
                local_scale: [1.5, 0.75],
                length: 12.5,
                color: [0.2, 0.4, 0.6, 0.8],
            }],
            slots: vec![],
            skins: HashMap::new(),
            active_skin: "battle-damage".to_string(),
            ik_constraints: vec![],
        }
    }

    fn authored_shader_effect() -> ShaderEffectData {
        ShaderEffectData {
            shader_type: "hologram".to_string(),
            custom_color: [0.15, 0.85, 0.35, 0.65],
            noise_scale: 12.5,
            emission_strength: 3.25,
            dissolve_threshold: 0.45,
            dissolve_edge_width: 0.09,
            scan_line_frequency: 55.0,
            scan_line_speed: 7.25,
            scroll_speed: [0.35, -0.65],
            distortion_strength: 0.85,
            toon_bands: 9,
            fresnel_power: 6.5,
        }
    }

    fn authored_joint() -> JointData {
        // `JointData` has no `Default`, so there is no blank-struct mutant to
        // dodge here — but the values stay distinctive so a mixed-up field
        // still reads clearly in a failure message.
        JointData {
            joint_type: JointType::Prismatic,
            connected_entity_id: "lamp".to_string(),
            anchor_self: [0.5, 1.5, 2.5],
            anchor_other: [-1.0, -2.0, -3.0],
            axis: [0.0, 0.0, 1.0],
            limits: Some(JointLimits {
                min: -2.5,
                max: 7.5,
            }),
            motor: Some(JointMotor {
                target_velocity: 3.5,
                max_force: 22.5,
            }),
        }
    }

    /// The full-fat authored entity: everything the round trip is supposed to
    /// carry, on one `EntityType::Cube`.
    fn spawn_hero(world: &mut World) -> Entity {
        let mesh = world.resource_mut::<Assets<Mesh>>().add(Cuboid::default());
        world
            .spawn((
                // Bevy caps a flat bundle tuple at 15 elements; the nesting is
                // purely to get past that, not a grouping with any meaning.
                (
                    EntityType::Cube,
                    EntityId("hero".to_string()),
                    EntityName::new("Hero"),
                    EntityVisible(false),
                    authored_transform(),
                    Mesh3d(mesh),
                ),
                (
                    authored_material(),
                    authored_physics(),
                    PhysicsEnabled,
                    authored_script(),
                    authored_audio(),
                    AudioEnabled,
                ),
                (
                    authored_particles(),
                    ParticleEnabled,
                    authored_game_components(),
                    authored_game_camera(),
                    ActiveGameCamera,
                    authored_lod(),
                    authored_skeletal_animation(),
                ),
                // The five families whose `restore_scene` arms are otherwise
                // insert-only with nothing damaging them during Play. They are
                // deliberately here rather than on a second fixture: a field
                // captured by `snapshot_scene` and dropped by `restore_scene`
                // is the exact defect this module exists to catch, and it can
                // only be caught by an entity that survives Play.
                (
                    authored_sprite(),
                    authored_tilemap(),
                    authored_skeleton2d(),
                    authored_shader_effect(),
                    authored_joint(),
                ),
            ))
            .id()
    }

    fn spawn_lamp(world: &mut World) -> Entity {
        world
            .spawn((
                EntityType::PointLight,
                EntityId("lamp".to_string()),
                EntityName::new("Lamp"),
                EntityVisible(true),
                Transform::from_xyz(-4.0, 6.0, 8.0),
                authored_light(),
                PointLight::default(),
            ))
            .id()
    }

    // ---------------------------------------------------------------------
    // Full round trip
    // ---------------------------------------------------------------------

    #[test]
    fn a_full_scene_round_trips_every_field_through_play_and_stop() {
        let mut world = test_world();
        let hero = spawn_hero(&mut world);
        let lamp = spawn_lamp(&mut world);

        press_play(&mut world);

        // --- Play wrecks the scene, the way a running game does. ---
        {
            let mut hero_mut = world.entity_mut(hero);
            *hero_mut.get_mut::<Transform>().unwrap() = Transform::from_xyz(99.0, 99.0, 99.0);
            hero_mut.get_mut::<EntityName>().unwrap().0 = "Corpse".to_string();
            hero_mut.get_mut::<EntityVisible>().unwrap().0 = true;
            hero_mut.get_mut::<MaterialData>().unwrap().metallic = 0.0;
            hero_mut.get_mut::<PhysicsData>().unwrap().friction = 0.999;
            // Data components the runtime can drop outright.
            hero_mut.remove::<ScriptData>();
            hero_mut.remove::<AudioData>();
            hero_mut.remove::<AudioEnabled>();
            hero_mut.remove::<ParticleData>();
            hero_mut.remove::<ParticleEnabled>();
            hero_mut.remove::<GameComponents>();
            hero_mut.remove::<GameCameraData>();
            hero_mut.remove::<ActiveGameCamera>();
            hero_mut.remove::<PhysicsEnabled>();
            hero_mut.remove::<LodData>();
            hero_mut.remove::<SkeletalAnimation2d>();
            hero_mut.remove::<SpriteData>();
            hero_mut.remove::<TilemapData>();
            hero_mut.remove::<SkeletonData2d>();
            hero_mut.remove::<ShaderEffectData>();
            hero_mut.remove::<JointData>();
        }
        world
            .entity_mut(lamp)
            .get_mut::<LightData>()
            .unwrap()
            .intensity = 1.0;

        press_stop(&mut world);

        // --- Base component set ---
        let restored_transform = get::<Transform>(&mut world, "hero").unwrap();
        let expected = authored_transform();
        assert_eq!(restored_transform.translation, expected.translation);
        assert_eq!(restored_transform.scale, expected.scale);
        assert!(
            restored_transform
                .rotation
                .abs_diff_eq(expected.rotation, 1e-6),
            "rotation must survive the quaternion round trip, got {:?}",
            restored_transform.rotation
        );
        assert_eq!(get::<EntityName>(&mut world, "hero").unwrap().0, "Hero");
        assert!(
            !get::<EntityVisible>(&mut world, "hero").unwrap().0,
            "an entity hidden in the editor must not come back visible"
        );

        // --- Material / physics (restored in place through the mutable query) ---
        assert_eq!(
            get::<MaterialData>(&mut world, "hero").unwrap().metallic,
            authored_material().metallic
        );
        assert_eq!(
            get::<PhysicsData>(&mut world, "hero").unwrap(),
            authored_physics()
        );
        assert!(has::<PhysicsEnabled>(&mut world, "hero"));

        // --- Light data on the second entity ---
        assert_eq!(
            get::<LightData>(&mut world, "lamp").unwrap().intensity,
            authored_light().intensity
        );

        // --- Data components re-inserted through `Commands` ---
        let script = get::<ScriptData>(&mut world, "hero").expect("ScriptData must be restored");
        assert_eq!(script.source, authored_script().source);
        assert_eq!(script.template, authored_script().template);
        assert!(script.enabled);

        let audio = get::<AudioData>(&mut world, "hero").expect("AudioData must be restored");
        assert_eq!(audio.volume, authored_audio().volume);
        assert_eq!(audio.bus, authored_audio().bus);
        assert_eq!(audio.asset_id, authored_audio().asset_id);
        assert!(has::<AudioEnabled>(&mut world, "hero"));

        let particles =
            get::<ParticleData>(&mut world, "hero").expect("ParticleData must be restored");
        assert_eq!(particles.max_particles, authored_particles().max_particles);
        assert_eq!(particles.lifetime_max, authored_particles().lifetime_max);
        assert!(has::<ParticleEnabled>(&mut world, "hero"));

        let gc =
            get::<GameComponents>(&mut world, "hero").expect("GameComponents must be restored");
        match gc.get("health").expect("health component must be restored") {
            GameComponentData::Health(h) => {
                assert_eq!(h.max_hp, 55.0);
                assert_eq!(h.respawn_point, [3.0, 4.0, 5.0]);
                assert!(!h.despawn_on_death);
            }
            other => panic!("expected health, got {other:?}"),
        }
        match gc
            .get("win_condition")
            .expect("win condition must be restored")
        {
            GameComponentData::WinCondition(w) => assert_eq!(w.target_score, Some(37)),
            other => panic!("expected win_condition, got {other:?}"),
        }

        let camera =
            get::<GameCameraData>(&mut world, "hero").expect("GameCameraData must be restored");
        assert_eq!(camera.mode, authored_game_camera().mode);
        assert_eq!(camera.target_entity, authored_game_camera().target_entity);
        assert!(has::<ActiveGameCamera>(&mut world, "hero"));

        let lod = get::<LodData>(&mut world, "hero").expect("LodData must be restored");
        assert_eq!(lod.lod_distances, authored_lod().lod_distances);
        assert_eq!(lod.current_lod, authored_lod().current_lod);

        let anim = get::<SkeletalAnimation2d>(&mut world, "hero")
            .expect("SkeletalAnimation2d is captured by snapshot_scene, so Stop must put it back");
        assert_eq!(anim.name, "wave");
        assert_eq!(anim.duration, 2.75);
        assert!(anim.looping);
        assert_eq!(anim.tracks["arm"][0].rotation, Some(1.25));

        // --- The 2D / effect / joint families ---
        let sprite = get::<SpriteData>(&mut world, "hero").expect("SpriteData must be restored");
        assert_eq!(sprite.texture_asset_id, authored_sprite().texture_asset_id);
        assert_eq!(sprite.sorting_layer, authored_sprite().sorting_layer);
        assert_eq!(sprite.sorting_order, authored_sprite().sorting_order);
        assert_eq!(sprite.custom_size, authored_sprite().custom_size);
        assert_eq!(sprite.anchor, SpriteAnchor::TopLeft);
        assert!(sprite.flip_x);

        let tilemap = get::<TilemapData>(&mut world, "hero").expect("TilemapData must be restored");
        assert_eq!(
            tilemap.tileset_asset_id,
            authored_tilemap().tileset_asset_id
        );
        assert_eq!(tilemap.tile_size, authored_tilemap().tile_size);
        assert_eq!(tilemap.map_size, authored_tilemap().map_size);
        assert_eq!(tilemap.origin, TilemapOrigin::Center);
        assert_eq!(tilemap.layers.len(), 1);
        assert_eq!(tilemap.layers[0].name, "Collision");
        assert_eq!(tilemap.layers[0].opacity, 0.65);
        assert!(tilemap.layers[0].is_collision);
        assert!(!tilemap.layers[0].visible);
        assert_eq!(tilemap.layers[0].tiles, vec![Some(7), None, Some(9), None, Some(11), None]);
        assert_eq!(
            tilemap.layers[0].collision_shapes,
            vec![
                CollisionShape::Full,
                CollisionShape::None,
                CollisionShape::HalfTop,
                CollisionShape::None,
                CollisionShape::SlopeLeft,
                CollisionShape::None,
            ],
            "per-tile collision shapes must survive the Play/Stop round trip",
        );

        let skeleton =
            get::<SkeletonData2d>(&mut world, "hero").expect("SkeletonData2d must be restored");
        assert_eq!(skeleton.active_skin, "battle-damage");
        assert_eq!(skeleton.bones.len(), 1);
        assert_eq!(skeleton.bones[0].name, "spine");
        assert_eq!(skeleton.bones[0].parent_bone, Some("root".to_string()));
        assert_eq!(skeleton.bones[0].local_rotation, 42.5);
        assert_eq!(skeleton.bones[0].local_scale, [1.5, 0.75]);

        let fx =
            get::<ShaderEffectData>(&mut world, "hero").expect("ShaderEffectData must be restored");
        assert_eq!(fx.shader_type, "hologram");
        assert_eq!(fx.toon_bands, 9);
        assert_eq!(fx.scroll_speed, [0.35, -0.65]);
        assert_eq!(fx.emission_strength, 3.25);
        assert_eq!(fx.custom_color, authored_shader_effect().custom_color);

        let joint = get::<JointData>(&mut world, "hero").expect("JointData must be restored");
        assert!(
            matches!(joint.joint_type, JointType::Prismatic),
            "joint type must survive, got {:?}",
            joint.joint_type
        );
        assert_eq!(joint.connected_entity_id, "lamp");
        assert_eq!(joint.anchor_self, authored_joint().anchor_self);
        assert_eq!(joint.anchor_other, authored_joint().anchor_other);
        assert_eq!(joint.axis, authored_joint().axis);
        let limits = joint.limits.as_ref().expect("joint limits must be restored");
        assert_eq!(limits.min, -2.5);
        assert_eq!(limits.max, 7.5);
        let motor = joint.motor.as_ref().expect("joint motor must be restored");
        assert_eq!(motor.target_velocity, 3.5);
        assert_eq!(motor.max_force, 22.5);
    }

    /// Isolated regression for the field `restore_scene` captured and dropped.
    /// The entity survives Play, so `spawn_from_snapshot` (which does carry the
    /// animation) is never reached — only `restore_scene` can put it back.
    #[test]
    fn a_skeletal_animation_survives_play_on_an_entity_that_was_never_despawned() {
        let mut world = test_world();
        let mesh = world.resource_mut::<Assets<Mesh>>().add(Cuboid::default());
        world.spawn((
            EntityType::Cube,
            EntityId("rig".to_string()),
            EntityName::new("Rig"),
            EntityVisible(true),
            Transform::default(),
            Mesh3d(mesh),
            authored_skeletal_animation(),
        ));

        press_play(&mut world);
        assert_eq!(
            world.resource::<SceneSnapshot>().entities[0]
                .skeletal_animations
                .as_ref()
                .map(|a| a.len()),
            Some(1),
            "snapshot_scene captures the animation, so restore is obliged to return it"
        );

        let rig = find(&mut world, "rig");
        world.entity_mut(rig).remove::<SkeletalAnimation2d>();

        press_stop(&mut world);

        let anim = get::<SkeletalAnimation2d>(&mut world, "rig")
            .expect("the animation must come back on Stop");
        assert_eq!(anim.name, "wave");
        assert_eq!(anim.tracks["arm"][0].position, Some([3.0, 4.0]));
    }

    /// The other half of the same restore. An insert-only restore is only half
    /// a restore: it puts back what was there and keeps whatever Play added.
    /// `create_skeletal_animation2d` is callable at runtime, so an entity that
    /// had no animation before Play must not be holding one after Stop —
    /// otherwise runtime state leaks into the edit scene and gets saved.
    #[test]
    fn a_skeletal_animation_created_during_play_does_not_survive_stop() {
        let mut world = test_world();
        let mesh = world.resource_mut::<Assets<Mesh>>().add(Cuboid::default());
        world.spawn((
            EntityType::Cube,
            EntityId("bare".to_string()),
            EntityName::new("Bare"),
            EntityVisible(true),
            Transform::default(),
            Mesh3d(mesh),
        ));

        press_play(&mut world);
        assert!(
            world.resource::<SceneSnapshot>().entities[0]
                .skeletal_animations
                .is_none(),
            "the entity starts with no animation, so the snapshot must record none"
        );

        let bare = find(&mut world, "bare");
        world.entity_mut(bare).insert(authored_skeletal_animation());
        assert!(get::<SkeletalAnimation2d>(&mut world, "bare").is_some());

        press_stop(&mut world);

        assert!(
            get::<SkeletalAnimation2d>(&mut world, "bare").is_none(),
            "an animation added during Play must be gone after Stop"
        );
    }

    // ---------------------------------------------------------------------
    // script_data specifically
    // ---------------------------------------------------------------------

    #[test]
    fn an_edited_script_source_is_reverted_by_stop() {
        let mut world = test_world();
        spawn_hero(&mut world);
        press_play(&mut world);

        let hero = find(&mut world, "hero");
        world.entity_mut(hero).insert(ScriptData {
            source: "// clobbered by the running game".to_string(),
            enabled: false,
            template: None,
        });

        press_stop(&mut world);

        let script = get::<ScriptData>(&mut world, "hero").expect("ScriptData must survive Stop");
        assert_eq!(script.source, authored_script().source);
        assert!(script.enabled);
        assert_eq!(script.template, Some("patrol".to_string()));
    }

    #[test]
    fn a_script_deleted_during_play_is_reinstated_by_stop() {
        let mut world = test_world();
        spawn_hero(&mut world);
        press_play(&mut world);

        let hero = find(&mut world, "hero");
        world.entity_mut(hero).remove::<ScriptData>();
        assert!(!has::<ScriptData>(&mut world, "hero"));

        press_stop(&mut world);

        assert_eq!(
            get::<ScriptData>(&mut world, "hero").unwrap().source,
            authored_script().source,
            "losing a script to Play → Stop destroys work the user cannot get back"
        );
    }

    #[test]
    fn a_script_survives_a_delete_and_respawn_across_play() {
        // The other path: the entity itself is gone at Stop time, so the script
        // has to come back through `spawn_from_snapshot`, not the in-place
        // restore.
        let mut world = test_world();
        spawn_hero(&mut world);
        press_play(&mut world);

        let hero = find(&mut world, "hero");
        world.entity_mut(hero).despawn();

        press_stop(&mut world);

        assert_eq!(
            get::<ScriptData>(&mut world, "hero").unwrap().source,
            authored_script().source
        );
    }

    // ---------------------------------------------------------------------
    // Spawn / delete during Play
    // ---------------------------------------------------------------------

    #[test]
    fn entities_spawned_during_play_do_not_survive_stop() {
        let mut world = test_world();
        spawn_hero(&mut world);
        press_play(&mut world);

        // A marked runtime spawn that ALSO carries an `EntityId`. Note this is
        // the weaker of the two cases: the "not in the snapshot" sweep of step 5
        // would reach it by itself, so it pins that sweep, not the
        // RuntimeEntity loop.
        world.spawn((
            RuntimeEntity,
            EntityType::Sphere,
            EntityId("bullet".to_string()),
            EntityName::new("Bullet"),
            EntityVisible(true),
            Transform::default(),
        ));
        // The case ONLY that loop can clean up: a runtime spawn with no
        // `EntityId`. The sweep's `entity_query` requires `&EntityId`, so it
        // cannot see this entity at all — delete the `RuntimeEntity` despawn
        // loop and this one leaks into Edit mode forever. Bullets, particles
        // and other spawner output routinely look like this.
        world.spawn((RuntimeEntity, Transform::default()));
        // An UNmarked spawn — caught only by the "not in the snapshot" sweep.
        world.spawn((
            EntityType::Sphere,
            EntityId("stray".to_string()),
            EntityName::new("Stray"),
            EntityVisible(true),
            Transform::default(),
        ));

        press_stop(&mut world);

        assert!(
            lookup(&mut world, "bullet").is_none(),
            "a RuntimeEntity spawn must be despawned on Stop"
        );
        let mut runtime_query = world.query_filtered::<Entity, With<RuntimeEntity>>();
        assert_eq!(
            runtime_query.iter(&world).count(),
            0,
            "step 5 must despawn EVERY RuntimeEntity, including one carrying no \
             EntityId — nothing else in restore_scene can reach it"
        );
        assert!(
            lookup(&mut world, "stray").is_none(),
            "an entity absent from the snapshot must not leak back into Edit mode"
        );
        assert!(lookup(&mut world, "hero").is_some());
    }

    #[test]
    fn an_entity_deleted_during_play_comes_back_with_its_data() {
        let mut world = test_world();
        spawn_hero(&mut world);
        spawn_lamp(&mut world);
        press_play(&mut world);

        let hero = find(&mut world, "hero");
        world.entity_mut(hero).despawn();
        assert!(lookup(&mut world, "hero").is_none());

        press_stop(&mut world);

        assert_eq!(
            count_with_id(&mut world, "hero"),
            1,
            "the entity must be respawned exactly once, not duplicated"
        );
        let transform = get::<Transform>(&mut world, "hero").unwrap();
        assert_eq!(transform.translation, authored_transform().translation);
        assert_eq!(transform.scale, authored_transform().scale);
        assert_eq!(get::<EntityName>(&mut world, "hero").unwrap().0, "Hero");
        assert!(!get::<EntityVisible>(&mut world, "hero").unwrap().0);
        assert_eq!(
            get::<EntityType>(&mut world, "hero").unwrap(),
            EntityType::Cube
        );
        assert_eq!(
            get::<PhysicsData>(&mut world, "hero").unwrap(),
            authored_physics()
        );
        assert!(has::<PhysicsEnabled>(&mut world, "hero"));
        assert_eq!(
            get::<MaterialData>(&mut world, "hero").unwrap().metallic,
            authored_material().metallic
        );
        assert!(has::<AudioEnabled>(&mut world, "hero"));
        assert!(has::<ActiveGameCamera>(&mut world, "hero"));
        assert_eq!(
            get::<SkeletalAnimation2d>(&mut world, "hero").unwrap().name,
            "wave"
        );
        // The lamp was never touched — it must not be duplicated by the respawn pass.
        assert_eq!(count_with_id(&mut world, "lamp"), 1);
    }

    #[test]
    fn a_surviving_entity_is_never_respawned_as_a_duplicate() {
        let mut world = test_world();
        spawn_hero(&mut world);
        press_play(&mut world);
        press_stop(&mut world);
        assert_eq!(count_with_id(&mut world, "hero"), 1);
    }

    // ---------------------------------------------------------------------
    // Enablement markers — both directions
    // ---------------------------------------------------------------------

    #[test]
    fn markers_switched_on_during_play_are_switched_back_off_by_stop() {
        // The insert-only half of a marker restore is the trap PF-1193 fixed:
        // an entity the user had switched OFF must not come back switched ON.
        // Everything here starts DISABLED.
        let mut world = test_world();
        let mesh = world.resource_mut::<Assets<Mesh>>().add(Cuboid::default());
        world.spawn((
            EntityType::Cube,
            EntityId("muted".to_string()),
            EntityName::new("Muted"),
            EntityVisible(true),
            Transform::default(),
            Mesh3d(mesh),
            authored_audio(),
            authored_particles(),
            authored_physics(),
            authored_reverb(),
            TilemapData::default(),
            SkeletonData2d::default(),
            authored_game_camera(),
        ));

        press_play(&mut world);

        let muted = find(&mut world, "muted");
        world
            .entity_mut(muted)
            // The running game switches every marker ON …
            .insert((
                AudioEnabled,
                ParticleEnabled,
                PhysicsEnabled,
                ReverbZoneEnabled,
                TilemapEnabled,
                SkeletonEnabled2d,
                ActiveGameCamera,
            ))
            // … and drops the DATA under two of them. Without this the
            // "data is still restored" assertions below hold whether or not
            // `restore_scene` re-inserts anything, which makes them worthless
            // as regression coverage.
            .remove::<AudioData>()
            .remove::<ReverbZoneData>();
        assert!(get::<AudioData>(&mut world, "muted").is_none());
        assert!(get::<ReverbZoneData>(&mut world, "muted").is_none());

        press_stop(&mut world);

        assert!(!has::<AudioEnabled>(&mut world, "muted"), "audio");
        assert!(!has::<ParticleEnabled>(&mut world, "muted"), "particles");
        assert!(!has::<PhysicsEnabled>(&mut world, "muted"), "physics");
        assert!(!has::<ReverbZoneEnabled>(&mut world, "muted"), "reverb");
        assert!(!has::<TilemapEnabled>(&mut world, "muted"), "tilemap");
        assert!(!has::<SkeletonEnabled2d>(&mut world, "muted"), "skeleton2d");
        assert!(
            !has::<ActiveGameCamera>(&mut world, "muted"),
            "active game camera"
        );
        // The DATA behind each marker is still restored — both components were
        // removed during Play above, so only `restore_scene` can produce them.
        let audio = get::<AudioData>(&mut world, "muted")
            .expect("AudioData removed during Play must be re-inserted on Stop");
        assert_eq!(audio.bus, authored_audio().bus);
        assert_eq!(audio.volume, authored_audio().volume);
        let reverb = get::<ReverbZoneData>(&mut world, "muted")
            .expect("ReverbZoneData removed during Play must be re-inserted on Stop");
        assert_eq!(reverb.preset, "cave");
        assert_eq!(reverb.wet_mix, authored_reverb().wet_mix);
        assert_eq!(reverb.decay_time, authored_reverb().decay_time);
    }

    #[test]
    fn markers_switched_off_during_play_are_switched_back_on_by_stop() {
        let mut world = test_world();
        let mesh = world.resource_mut::<Assets<Mesh>>().add(Cuboid::default());
        world.spawn((
            EntityType::Cube,
            EntityId("loud".to_string()),
            EntityName::new("Loud"),
            EntityVisible(true),
            Transform::default(),
            Mesh3d(mesh),
            authored_audio(),
            AudioEnabled,
            authored_particles(),
            ParticleEnabled,
            authored_reverb(),
            ReverbZoneEnabled,
            authored_physics(),
            PhysicsEnabled,
        ));

        press_play(&mut world);

        let loud = find(&mut world, "loud");
        world
            .entity_mut(loud)
            .remove::<AudioEnabled>()
            .remove::<ParticleEnabled>()
            .remove::<ReverbZoneEnabled>()
            .remove::<PhysicsEnabled>();

        press_stop(&mut world);

        assert!(has::<AudioEnabled>(&mut world, "loud"));
        assert!(has::<ParticleEnabled>(&mut world, "loud"));
        assert!(has::<ReverbZoneEnabled>(&mut world, "loud"));
        assert!(has::<PhysicsEnabled>(&mut world, "loud"));
    }

    #[test]
    fn an_entity_carrying_no_audio_is_not_given_a_bare_audio_enabled_marker() {
        // `EntitySnapshot::new` defaults `audio_enabled` to true for serde
        // back-compat, so an ungated restore would hand every silent entity in
        // the scene a marker with no `AudioData` under it.
        let mut world = test_world();
        let mesh = world.resource_mut::<Assets<Mesh>>().add(Cuboid::default());
        world.spawn((
            EntityType::Cube,
            EntityId("silent".to_string()),
            EntityName::new("Silent"),
            EntityVisible(true),
            Transform::default(),
            Mesh3d(mesh),
        ));

        press_play(&mut world);
        assert!(!world.resource::<SceneSnapshot>().entities[0].audio_enabled);

        press_stop(&mut world);

        assert!(!has::<AudioEnabled>(&mut world, "silent"));
        assert!(get::<AudioData>(&mut world, "silent").is_none());
    }

    // ---------------------------------------------------------------------
    // Boundary cases
    // ---------------------------------------------------------------------

    #[test]
    fn an_empty_scene_snapshots_and_restores_without_panicking() {
        let mut world = test_world();

        press_play(&mut world);
        assert!(world.resource::<SceneSnapshot>().entities.is_empty());
        assert!(world.resource::<SceneSnapshot>().selected_ids.is_empty());
        assert!(world.resource::<SceneSnapshot>().primary_id.is_none());

        press_stop(&mut world);

        let mut query = world.query::<&EntityId>();
        assert_eq!(query.iter(&world).count(), 0);
    }

    #[test]
    fn stopping_into_an_empty_snapshot_clears_a_scene_built_during_play() {
        // Play was pressed on an empty scene, so every entity that exists at
        // Stop time is "not in the snapshot".
        let mut world = test_world();
        press_play(&mut world);
        spawn_hero(&mut world);

        press_stop(&mut world);

        assert!(lookup(&mut world, "hero").is_none());
    }

    #[test]
    fn a_single_entity_scene_round_trips() {
        let mut world = test_world();
        world.spawn((
            EntityType::Sphere,
            EntityId("only".to_string()),
            EntityName::new("Only"),
            EntityVisible(true),
            Transform::from_xyz(6.5, 7.5, 8.5),
        ));

        press_play(&mut world);
        assert_eq!(world.resource::<SceneSnapshot>().entities.len(), 1);

        let only = find(&mut world, "only");
        *world.entity_mut(only).get_mut::<Transform>().unwrap() =
            Transform::from_xyz(0.0, 0.0, 0.0);

        press_stop(&mut world);

        assert_eq!(count_with_id(&mut world, "only"), 1);
        assert_eq!(
            get::<Transform>(&mut world, "only").unwrap().translation,
            Vec3::new(6.5, 7.5, 8.5)
        );
    }

    // ---------------------------------------------------------------------
    // Snapshot shape
    // ---------------------------------------------------------------------

    #[test]
    fn the_snapshot_records_the_selection_and_skips_non_forge_entities() {
        let mut world = test_world();
        let hero = spawn_hero(&mut world);
        // No EntityType, no mesh and no light — the editor-camera shape, which
        // `snapshot_scene` deliberately skips.
        world.spawn((
            EntityId("editor-camera".to_string()),
            EntityName::new("Main Camera"),
            EntityVisible(true),
            Transform::default(),
            Undeletable,
        ));
        world
            .resource_mut::<Selection>()
            .select_one(hero, "hero".to_string());

        press_play(&mut world);

        let snapshot = world.resource::<SceneSnapshot>();
        assert_eq!(snapshot.entities.len(), 1);
        assert_eq!(snapshot.entities[0].entity_id, "hero");
        assert_eq!(snapshot.selected_ids, vec!["hero".to_string()]);
        assert_eq!(snapshot.primary_id, Some("hero".to_string()));
    }

    #[test]
    fn the_snapshot_infers_an_entity_type_from_the_rendering_components() {
        let mut world = test_world();
        let mesh = world.resource_mut::<Assets<Mesh>>().add(Cuboid::default());
        world.spawn((
            EntityId("mesh-only".to_string()),
            EntityName::new("Mesh Only"),
            EntityVisible(true),
            Transform::default(),
            Mesh3d(mesh),
        ));
        world.spawn((
            EntityId("spot-only".to_string()),
            EntityName::new("Spot Only"),
            EntityVisible(true),
            Transform::default(),
            SpotLight::default(),
        ));

        press_play(&mut world);

        let snapshot = world.resource::<SceneSnapshot>();
        let by_id = |id: &str| {
            snapshot
                .entities
                .iter()
                .find(|s| s.entity_id == id)
                .unwrap_or_else(|| panic!("{id} missing from snapshot"))
        };
        assert_eq!(by_id("mesh-only").entity_type, EntityType::Cube);
        assert_eq!(by_id("spot-only").entity_type, EntityType::SpotLight);
    }

    #[test]
    fn the_snapshot_carries_every_component_family_it_queries() {
        // Guards the capture half: a field dropped from `snapshot_scene` cannot
        // be caught by a restore assertion on an entity that never left.
        let mut world = test_world();
        let mesh = world.resource_mut::<Assets<Mesh>>().add(Cuboid::default());
        world.spawn((
            // Nested only to clear Bevy's 15-element bundle-tuple cap.
            (
                EntityType::Cube,
                EntityId("kitchen-sink".to_string()),
                EntityName::new("Kitchen Sink"),
                EntityVisible(false),
                authored_transform(),
                Mesh3d(mesh),
            ),
            (
                authored_material(),
                authored_physics(),
                PhysicsEnabled,
                authored_script(),
                authored_audio(),
                AudioEnabled,
            ),
            (
                authored_particles(),
                ParticleEnabled,
                authored_game_components(),
                authored_game_camera(),
                ActiveGameCamera,
            ),
            (
                authored_sprite(),
                authored_reverb(),
                ReverbZoneEnabled,
                authored_lod(),
                authored_skeletal_animation(),
            ),
        ));

        press_play(&mut world);

        let snap = &world.resource::<SceneSnapshot>().entities[0];
        assert_eq!(snap.entity_id, "kitchen-sink");
        assert_eq!(snap.name, "Kitchen Sink");
        assert!(!snap.visible);
        assert_eq!(snap.transform.position, [1.5, -2.25, 3.75]);
        assert_eq!(snap.transform.scale, [2.0, 0.5, 4.0]);
        assert_eq!(
            snap.material_data.as_ref().unwrap().metallic,
            authored_material().metallic
        );
        assert_eq!(snap.physics_data.as_ref().unwrap(), &authored_physics());
        assert!(snap.physics_enabled);
        assert_eq!(
            snap.script_data.as_ref().unwrap().source,
            authored_script().source
        );
        assert_eq!(snap.audio_data.as_ref().unwrap().bus, authored_audio().bus);
        assert!(snap.audio_enabled);
        assert_eq!(
            snap.particle_data.as_ref().unwrap().max_particles,
            authored_particles().max_particles
        );
        assert!(snap.particle_enabled);
        assert!(snap.game_components.as_ref().unwrap().has("health"));
        assert_eq!(
            snap.game_camera_data.as_ref().unwrap().mode,
            authored_game_camera().mode
        );
        assert!(snap.active_game_camera);
        assert_eq!(
            snap.sprite_data.as_ref().unwrap().sorting_layer,
            authored_sprite().sorting_layer
        );
        assert_eq!(snap.reverb_zone_data.as_ref().unwrap().preset, "cave");
        assert!(snap.reverb_zone_enabled);
        assert_eq!(
            snap.lod_data.as_ref().unwrap().lod_distances,
            authored_lod().lod_distances
        );
        assert_eq!(
            snap.skeletal_animations.as_ref().unwrap()[0].name,
            "wave",
            "the ECS holds one animation; the snapshot stores it as a one-element Vec"
        );
    }

    #[test]
    fn engine_mode_predicates_and_labels_agree() {
        assert!(EngineMode::Edit.is_edit());
        assert!(!EngineMode::Play.is_edit());
        assert!(!EngineMode::Paused.is_edit());
        assert!(EngineMode::Play.is_playing());
        assert!(!EngineMode::Paused.is_playing());
        assert!(!EngineMode::Edit.is_playing());
        assert_eq!(EngineMode::Edit.as_str(), "edit");
        assert_eq!(EngineMode::Play.as_str(), "play");
        assert_eq!(EngineMode::Paused.as_str(), "paused");
        assert_eq!(EngineMode::default(), EngineMode::Edit);
    }
}

#[cfg(test)]
#[path = "engine_mode_tests.rs"]
mod engine_mode_tests;
