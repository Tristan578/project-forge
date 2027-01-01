//! Undo/Redo history system.
//!
//! This module provides a command history for undoing and redoing editor actions.
//! All undoable actions are stored in a stack with their reverse operations.

use std::time::Duration;

use bevy::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

use super::animation_clip::AnimationClipData;
use super::asset_manager::AssetRef;
use super::audio::AudioData;
use super::csg::CsgMeshData;
use super::engine_mode::EngineMode;
use super::game_camera::GameCameraData;
use super::game_components::GameComponents;
use super::lighting::LightData;
use super::material::MaterialData;
use super::particles::ParticleData;
use super::pending_commands::EntityType;
use super::physics::{JointData, PhysicsData};
use super::physics_2d::{PhysicsJoint2d, Physics2dData};
use super::quality::QualitySettings;
use super::scene_settings::SceneSettings;
use super::scripting::ScriptData;
use super::shader_effects::ShaderEffectData;
use super::lod::LodData;
use super::skeletal_animation2d::SkeletalAnimation2d;
use super::skeleton2d::SkeletonData2d;
use super::sprite::SpriteData;
use super::terrain::{TerrainData, TerrainMeshData};
use super::tilemap::TilemapData;

/// Snapshot of transform data for undo/redo.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransformSnapshot {
    pub position: [f32; 3],
    pub rotation: [f32; 4], // Quaternion
    pub scale: [f32; 3],
}

impl From<&Transform> for TransformSnapshot {
    fn from(t: &Transform) -> Self {
        Self {
            position: [t.translation.x, t.translation.y, t.translation.z],
            rotation: [t.rotation.x, t.rotation.y, t.rotation.z, t.rotation.w],
            scale: [t.scale.x, t.scale.y, t.scale.z],
        }
    }
}

impl TransformSnapshot {
    pub fn to_transform(&self) -> Transform {
        Transform {
            translation: Vec3::new(self.position[0], self.position[1], self.position[2]),
            rotation: Quat::from_xyzw(
                self.rotation[0],
                self.rotation[1],
                self.rotation[2],
                self.rotation[3],
            ),
            scale: Vec3::new(self.scale[0], self.scale[1], self.scale[2]),
        }
    }
}


/// Serde default for [`EntitySnapshot::audio_enabled`] — see that field.
fn default_audio_enabled() -> bool {
    true
}

/// Complete snapshot of an entity for perfect restoration.
/// Stores the original entity_id so it can be reused on restore.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntitySnapshot {
    /// Original entity ID - reused when restoring to preserve references
    pub entity_id: String,
    /// Type of entity (cube, sphere, light, etc.)
    pub entity_type: EntityType,
    /// Display name
    pub name: String,
    /// Transform state
    pub transform: TransformSnapshot,
    /// Parent entity ID (for hierarchy preservation)
    pub parent_id: Option<String>,
    /// Visibility state
    pub visible: bool,
    /// Material data (for mesh entities)
    pub material_data: Option<MaterialData>,
    /// Light data (for light entities)
    pub light_data: Option<LightData>,
    /// Physics data (if entity has physics configured)
    pub physics_data: Option<PhysicsData>,
    /// Whether physics is enabled on this entity
    pub physics_enabled: bool,
    /// Asset reference (for imported glTF models)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asset_ref: Option<AssetRef>,
    /// Script data (if entity has a script)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub script_data: Option<ScriptData>,
    /// Audio data (if entity has audio)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audio_data: Option<AudioData>,
    /// Whether audio playback is enabled on this entity.
    ///
    /// Defaults to `true` when absent so snapshots serialized before this field
    /// existed keep their old behaviour (audio data implied audio enabled).
    #[serde(default = "default_audio_enabled")]
    pub audio_enabled: bool,
    /// Reverb zone data (if entity has reverb zone)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reverb_zone_data: Option<super::reverb_zone::ReverbZoneData>,
    /// Whether reverb zone is enabled on this entity
    #[serde(default)]
    pub reverb_zone_enabled: bool,
    /// Particle data (if entity has particles configured)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub particle_data: Option<ParticleData>,
    /// Whether particle emission is enabled on this entity
    #[serde(default)]
    pub particle_enabled: bool,
    /// Shader effect data (if entity has custom shader)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shader_effect_data: Option<ShaderEffectData>,
    /// CSG mesh vertex/index data (for CsgResult entities, needed for undo restore)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub csg_mesh_data: Option<CsgMeshData>,
    /// Terrain data (if entity is a terrain)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub terrain_data: Option<TerrainData>,
    /// Terrain mesh (heightmap) data for reconstruction
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub terrain_mesh_data: Option<TerrainMeshData>,
    /// Procedural mesh data (for extrude/lathe/combine results)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub procedural_mesh_data: Option<super::procedural_mesh::ProceduralMeshData>,
    /// Joint data (if entity has a physics joint)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub joint_data: Option<JointData>,
    /// Game components (pre-built behaviors)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub game_components: Option<GameComponents>,
    /// Animation clip data (keyframe property animation)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub animation_clip_data: Option<AnimationClipData>,
    /// Game camera configuration (if entity has a game camera)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub game_camera_data: Option<GameCameraData>,
    /// Whether this entity is the active game camera
    #[serde(default)]
    pub active_game_camera: bool,
    /// Sprite data (if entity is a 2D sprite)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sprite_data: Option<SpriteData>,
    /// 2D physics data (if entity has 2D physics configured)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub physics2d_data: Option<Physics2dData>,
    /// Whether 2D physics is enabled on this entity
    #[serde(default)]
    pub physics2d_enabled: bool,
    /// 2D joint data (if entity has a 2D physics joint)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub joint2d_data: Option<PhysicsJoint2d>,
    /// Tilemap data (if entity is a tilemap)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tilemap_data: Option<TilemapData>,
    /// Whether tilemap rendering is enabled
    #[serde(default)]
    pub tilemap_enabled: bool,
    /// Skeleton 2D data (if entity has a skeleton)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skeleton2d_data: Option<SkeletonData2d>,
    /// Whether skeleton 2D is enabled
    #[serde(default)]
    pub skeleton2d_enabled: bool,
    /// Skeletal animations (if entity has skeletal animations)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skeletal_animations: Option<Vec<SkeletalAnimation2d>>,
    /// LOD configuration (if entity has LOD data)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lod_data: Option<LodData>,
}

impl EntitySnapshot {
    /// Create a new snapshot with required fields; all optional fields default to None/false.
    pub fn new(
        entity_id: String,
        entity_type: EntityType,
        name: String,
        transform: TransformSnapshot,
    ) -> Self {
        Self {
            entity_id,
            entity_type,
            name,
            transform,
            parent_id: None,
            visible: true,
            material_data: None,
            light_data: None,
            physics_data: None,
            physics_enabled: false,
            asset_ref: None,
            script_data: None,
            audio_data: None,
            audio_enabled: true,
            reverb_zone_data: None,
            reverb_zone_enabled: false,
            particle_data: None,
            particle_enabled: false,
            shader_effect_data: None,
            csg_mesh_data: None,
            terrain_data: None,
            terrain_mesh_data: None,
            procedural_mesh_data: None,
            joint_data: None,
            game_components: None,
            animation_clip_data: None,
            game_camera_data: None,
            active_game_camera: false,
            sprite_data: None,
            physics2d_data: None,
            physics2d_enabled: false,
            joint2d_data: None,
            tilemap_data: None,
            tilemap_enabled: false,
            skeleton2d_data: None,
            skeleton2d_enabled: false,
            skeletal_animations: None,
            lod_data: None,
        }
    }
}

/// Where an object is in the hierarchy.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HierarchyPlace {
    /// `None` is the top level, which has no order.
    pub parent_id: Option<String>,
    /// The place among the children that the hierarchy shows, which have an `EntityId`. The
    /// hidden children of a tilemap or an effect are made anew, so counting them would mislead.
    pub index: usize,
}

/// One object that moved in the hierarchy.
#[derive(Debug, Clone)]
pub struct HierarchyMove {
    pub entity_id: String,
    /// For the Undo button.
    pub name: String,
    pub from: HierarchyPlace,
    pub to: HierarchyPlace,
}

/// One object of a delete, with what undo needs to put it back in its place.
#[derive(Debug, Clone)]
pub struct DeletedEntity {
    /// `snapshot.parent_id` names the parent it had, deleted with it or not.
    pub snapshot: EntitySnapshot,
    /// Place among the siblings that have an `EntityId`, for an object whose parent was not deleted.
    pub sibling_index: Option<usize>,
    /// Its pose in the world, for the same objects, in case that parent is gone
    /// when they come back.
    pub world_transform: Option<TransformSnapshot>,
}

/// What a merge or a cut took out of the scene to make its result (#10607).
/// Empty when the person kept the source objects.
#[derive(Debug, Clone, Default)]
pub struct ReplacedSources {
    /// The source objects. Each has its place, also under another source.
    pub deleted: Vec<DeletedEntity>,
    /// The children that moved from a source to the result.
    pub moved: Vec<MovedChild>,
}

/// Where a child was before it moved to the result of a merge or a cut.
#[derive(Debug, Clone)]
pub struct MovedChild {
    pub entity_id: String,
    pub parent_id: String,
    pub sibling_index: usize,
    pub transform: TransformSnapshot,
}

/// An action that can be undone/redone.
#[derive(Debug, Clone)]
pub enum UndoableAction {
    /// Transform changed (stores old and new values)
    TransformChange {
        entity_id: String,
        old_transform: TransformSnapshot,
        new_transform: TransformSnapshot,
    },

    /// Multiple entities transformed together (for multi-select transforms)
    MultiTransformChange {
        /// Vec of (entity_id, old_transform, new_transform)
        transforms: Vec<(String, TransformSnapshot, TransformSnapshot)>,
    },

    /// Entity was renamed
    Rename {
        entity_id: String,
        old_name: String,
        new_name: String,
    },

    /// Objects were moved in the hierarchy, in this order
    Reparent {
        moves: Vec<HierarchyMove>,
    },

    /// Entity was spawned (stores snapshot for deletion on undo)
    Spawn {
        snapshot: EntitySnapshot,
    },

    /// Objects were deleted together, with everything under them (#10579).
    /// Parents come before their children. See `core::entity_tree`.
    Delete {
        deleted: Vec<DeletedEntity>,
    },

    /// Entity was duplicated
    Duplicate {
        source_entity_id: String,
        snapshot: EntitySnapshot, // Snapshot of the new entity
    },

    /// Visibility was toggled
    VisibilityChange {
        entity_id: String,
        old_visible: bool,
        new_visible: bool,
    },

    /// Material was changed
    MaterialChange {
        entity_id: String,
        old_material: MaterialData,
        new_material: MaterialData,
    },

    /// Light properties were changed
    LightChange {
        entity_id: String,
        old_light: LightData,
        new_light: LightData,
    },

    /// Physics properties were changed
    PhysicsChange {
        entity_id: String,
        old_physics: PhysicsData,
        new_physics: PhysicsData,
    },

    /// Script was changed
    ScriptChange {
        entity_id: String,
        old_script: Option<ScriptData>,
        new_script: Option<ScriptData>,
    },

    /// Audio configuration changed. The marker is independent of the data:
    /// an imported/restored object can have configured audio that is disabled.
    AudioChange {
        entity_id: String,
        old_audio: Option<AudioData>,
        new_audio: Option<AudioData>,
        old_enabled: bool,
        new_enabled: bool,
    },

    /// Reverb zone configuration changed
    ///
    /// Enablement is a separate marker component (`ReverbZoneEnabled`), and a
    /// reverb zone can be authored, enabled, disabled and removed all through
    /// this one action — so the flag is recorded here rather than left to the
    /// undo arm to guess. Guessing is what PF-1173 was: the arms used to insert
    /// the marker unconditionally, silently enabling a zone the user had turned
    /// off.
    ReverbZoneChange {
        entity_id: String,
        old_reverb: Option<super::reverb_zone::ReverbZoneData>,
        new_reverb: Option<super::reverb_zone::ReverbZoneData>,
        old_enabled: bool,
        new_enabled: bool,
    },

    /// Particle configuration changed
    ///
    /// The flags say whether the effect played (`ParticleEnabled`) before and after. Undo
    /// and redo use them only when they differ: starting and stopping an effect is no
    /// step, so otherwise it stays as it is now (#10841).
    ParticleChange {
        entity_id: String,
        old_particle: Option<ParticleData>,
        new_particle: Option<ParticleData>,
        old_enabled: bool,
        new_enabled: bool,
    },

    /// Shader effect configuration changed
    ShaderChange {
        entity_id: String,
        old_shader: Option<ShaderEffectData>,
        new_shader: Option<ShaderEffectData>,
    },

    /// CSG boolean operation performed
    CsgOperation {
        replaced: ReplacedSources,
        /// Snapshot of the result entity (for delete on undo)
        result_snapshot: EntitySnapshot,
    },

    /// Terrain noise parameters or sculpt operation changed
    TerrainChange {
        entity_id: String,
        old_terrain: TerrainData,
        new_terrain: TerrainData,
        old_mesh_data: TerrainMeshData,
        new_mesh_data: TerrainMeshData,
    },

    /// Extrude operation performed
    ExtrudeShape {
        snapshot: EntitySnapshot,
    },

    /// Lathe operation performed
    LatheShape {
        snapshot: EntitySnapshot,
    },

    /// Array operation performed
    ArrayEntity {
        source_id: String,
        created_snapshots: Vec<EntitySnapshot>,
    },

    /// Combine operation performed
    CombineMeshes {
        replaced: ReplacedSources,
        result_snapshot: EntitySnapshot,
    },

    /// Joint configuration changed
    JointChange {
        entity_id: String,
        old_joint: Option<JointData>,
        new_joint: Option<JointData>,
    },

    /// Game component added, updated, or removed
    GameComponentChange {
        entity_id: String,
        old_components: Option<GameComponents>,  // None = no GameComponents existed
        new_components: Option<GameComponents>,  // None = GameComponents removed
    },

    /// Animation clip configuration changed (keyframe animation)
    AnimationClipChange {
        entity_id: String,
        old_clip: Option<AnimationClipData>,
        new_clip: Option<AnimationClipData>,
    },

    /// Sprite configuration changed
    SpriteChange {
        entity_id: String,
        old_sprite: Option<SpriteData>,
        new_sprite: Option<SpriteData>,
    },

    /// 2D Physics properties were changed
    Physics2dChange {
        entity_id: String,
        old_physics: Option<Physics2dData>,
        new_physics: Option<Physics2dData>,
    },

    /// 2D Physics enablement was toggled. Unlike `Physics2dChange`, this action
    /// owns both the data and marker state because enabling a fresh body creates
    /// default data as part of the same user operation.
    Physics2dToggle {
        entity_id: String,
        old_physics: Option<Physics2dData>,
        new_physics: Option<Physics2dData>,
        old_enabled: bool,
        new_enabled: bool,
    },

    /// 2D Joint configuration changed
    Joint2dChange {
        entity_id: String,
        old_joint: Option<PhysicsJoint2d>,
        new_joint: Option<PhysicsJoint2d>,
    },

    /// Tilemap configuration changed
    TilemapChange {
        entity_id: String,
        old_tilemap: Option<TilemapData>,
        new_tilemap: Option<TilemapData>,
    },

    /// Skeleton 2D configuration changed
    SkeletonChange {
        entity_id: String,
        old_skeleton: Option<SkeletonData2d>,
        old_enabled: bool,
        new_skeleton: Option<SkeletonData2d>,
        new_enabled: bool,
    },

    /// The game camera of an object was set, changed or removed.
    GameCameraChange {
        entity_id: String,
        old_camera: Option<GameCameraData>,
        new_camera: Option<GameCameraData>,
        /// Removing a camera also takes the active flag. Undo gives it back.
        removed_active: bool,
    },

    /// Another camera, or none, became the active game camera.
    ActiveGameCameraChange {
        old_id: Option<String>,
        new_id: Option<String>,
    },

    /// Global rendering quality profile changed.
    ///
    /// Unlike every other action here this one targets a global `Resource`
    /// (`QualitySettings`), not an entity — so the whole settings struct is
    /// stored on both sides rather than a per-entity delta. A preset change
    /// rewrites MSAA, shadows, post-processing and particle density together;
    /// storing the two full snapshots makes reverting exact regardless of which
    /// fields the preset touched. Applied by `apply_undo_requests` /
    /// `apply_redo_requests`, which hold `ResMut<QualitySettings>`.
    QualityChange {
        old_settings: QualitySettings,
        new_settings: QualitySettings,
    },
    /// Settings of the whole scene changed. See [`super::scene_settings`].
    SettingsChange {
        old: Box<SceneSettings>,
        new: Box<SceneSettings>,
    },
    /// Physics was switched on or off. `None`: the object had no physics data yet.
    PhysicsToggle {
        entity_id: String,
        old_physics: Option<PhysicsData>,
        new_physics: PhysicsData,
        old_enabled: bool,
        new_enabled: bool,
    },
    /// Several steps that the person sees as one. See [`HistoryStack::begin_group`].
    Group {
        label: String,
        actions: Vec<UndoableAction>,
    },
}

impl UndoableAction {
    /// Get a human-readable description of this action.
    pub fn description(&self) -> String {
        match self {
            UndoableAction::TransformChange { .. } => "Transform".to_string(),
            UndoableAction::MultiTransformChange { transforms } => {
                format!("Transform {} objects", transforms.len())
            }
            UndoableAction::Reparent { moves } => match moves.as_slice() {
                [only] => format!("Move '{}' in the hierarchy", only.name),
                _ => format!("Move {} objects in the hierarchy", moves.len()),
            },
            UndoableAction::Rename { new_name, .. } => format!("Rename to '{}'", new_name),
            UndoableAction::Spawn { snapshot } => format!("Create '{}'", snapshot.name),
            UndoableAction::Delete { deleted } => {
                // What the person deleted, not what came along under it.
                let ids: HashSet<&str> = deleted.iter().map(|d| d.snapshot.entity_id.as_str()).collect();
                let is_top = |d: &&DeletedEntity| !d.snapshot.parent_id.as_deref().is_some_and(|p| ids.contains(p));
                match deleted.iter().filter(is_top).collect::<Vec<_>>().as_slice() {
                    [only] => format!("Delete '{}'", only.snapshot.name),
                    several => format!("Delete {} objects", several.len()),
                }
            }
            UndoableAction::Duplicate { snapshot, .. } => format!("Duplicate '{}'", snapshot.name),
            UndoableAction::VisibilityChange { new_visible, .. } => {
                if *new_visible {
                    "Show".to_string()
                } else {
                    "Hide".to_string()
                }
            }
            UndoableAction::MaterialChange { .. } => "Material Change".to_string(),
            UndoableAction::LightChange { .. } => "Light Change".to_string(),
            UndoableAction::PhysicsChange { .. } => "Physics Change".to_string(),
            UndoableAction::ScriptChange { .. } => "Script Change".to_string(),
            UndoableAction::AudioChange { .. } => "Audio Change".to_string(),
            UndoableAction::ParticleChange { .. } => "Particle Change".to_string(),
            UndoableAction::ShaderChange { .. } => "Shader Effect Change".to_string(),
            UndoableAction::CsgOperation { result_snapshot, .. } => {
                format!("CSG '{}'", result_snapshot.name)
            }
            UndoableAction::TerrainChange { .. } => "Terrain Change".to_string(),
            UndoableAction::ExtrudeShape { snapshot } => {
                format!("Extrude '{}'", snapshot.name)
            }
            UndoableAction::LatheShape { snapshot } => {
                format!("Lathe '{}'", snapshot.name)
            }
            UndoableAction::ArrayEntity { created_snapshots, .. } => {
                format!("Array {} copies", created_snapshots.len())
            }
            UndoableAction::CombineMeshes { result_snapshot, .. } => {
                format!("Combine '{}'", result_snapshot.name)
            }
            UndoableAction::JointChange { .. } => "Joint Change".to_string(),
            UndoableAction::GameComponentChange { .. } => "Game Component Change".to_string(),
            UndoableAction::AnimationClipChange { .. } => "Animation Clip Change".to_string(),
            UndoableAction::ReverbZoneChange { .. } => "Reverb Zone Change".to_string(),
            UndoableAction::SpriteChange { .. } => "Sprite Change".to_string(),
            UndoableAction::Physics2dChange { .. } => "2D Physics Change".to_string(),
            UndoableAction::Physics2dToggle { .. } => "Toggle 2D Physics".to_string(),
            UndoableAction::Joint2dChange { .. } => "2D Joint Change".to_string(),
            UndoableAction::TilemapChange { .. } => "Tilemap Change".to_string(),
            UndoableAction::SkeletonChange { .. } => "Skeleton 2D Change".to_string(),
            UndoableAction::GameCameraChange { new_camera: Some(_), .. } => "Game Camera Change".to_string(),
            UndoableAction::GameCameraChange { new_camera: None, .. } => "Remove Game Camera".to_string(),
            UndoableAction::ActiveGameCameraChange { .. } => "Active Camera Change".to_string(),
            UndoableAction::QualityChange { .. } => "Quality Change".to_string(),
            UndoableAction::SettingsChange { old, new } => SceneSettings::name_of_change(old, new).to_string(),
            UndoableAction::PhysicsToggle { new_enabled: true, .. } => "Turn Physics On".to_string(),
            UndoableAction::PhysicsToggle { new_enabled: false, .. } => "Turn Physics Off".to_string(),
            UndoableAction::Group { label, .. } => label.clone(),
        }
    }
}

/// Resource that manages undo/redo history.
#[derive(Resource)]
pub struct HistoryStack {
    /// Actions that can be undone (most recent last)
    undo_stack: Vec<UndoableAction>,
    /// Actions that can be redone (most recent last)
    redo_stack: Vec<UndoableAction>,
    /// Maximum history size
    max_size: usize,
    /// Flag to indicate history changed (for UI update)
    pub dirty: bool,
    /// A game is running. See [`follow_engine_mode`].
    playing: bool,
    /// Collects what is pushed until the group ends.
    open_group: Option<OpenGroup>,
    /// The settings of the scene as of the newest step. `None` right after a scene was opened.
    pub(super) known_settings: Option<SceneSettings>,
}

/// A group that has begun and not ended.
#[derive(Default)]
struct OpenGroup {
    label: String,
    actions: Vec<UndoableAction>,
    open_for: Duration,
}

/// A group that nobody ends is ended after this time. Without it, a page that failed between
/// begin and end would fold everything that follows into one step. The browser gives a change
/// up after the same time (`UNDO_STEP_LIMIT_MS` in `timeouts.ts`).
const GROUP_TIME_LIMIT: Duration = Duration::from_secs(10);

impl Default for HistoryStack {
    fn default() -> Self {
        Self {
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
            max_size: 100,
            dirty: false,
            playing: false,
            open_group: None,
            known_settings: None,
        }
    }
}

impl HistoryStack {
    /// Whether a game runs, or has stopped in this frame.
    pub fn is_playing(&self) -> bool {
        self.playing
    }

    /// Push a new action onto the undo stack.
    /// Clears the redo stack (you can't redo after a new action).
    ///
    /// While a game runs this does nothing. Stop puts the scene back, so the step
    /// would describe a change that is not there: redoing the delete of a script
    /// would delete the authored object (#10608). Stop leaves the quality profile and
    /// the settings of the scene as they are, so those steps are kept.
    pub fn push(&mut self, action: UndoableAction) {
        if self.playing && !matches!(action, UndoableAction::QualityChange { .. } | UndoableAction::SettingsChange { .. }) {
            return;
        }
        self.redo_stack.clear();
        self.dirty = true;
        if let Some(group) = &mut self.open_group {
            group.actions.push(action);
            return;
        }
        self.undo_stack.push(action);

        // Enforce max size
        while self.undo_stack.len() > self.max_size {
            self.undo_stack.remove(0);
        }
    }

    /// Fold a new camera setting into the step that already changes this camera.
    ///
    /// A slider drag or a cutscene preview sets a camera on every frame. One step
    /// per frame would push the rest of the person's history out of the stack.
    /// Only the unbroken run of camera changes on top is searched, because a
    /// preview can move several cameras in turn. Returns `false` when there is no
    /// such step, or when it is not the newest one because of an undo.
    pub fn extend_camera_change(&mut self, entity_id: &str, camera: &GameCameraData) -> bool {
        if !self.redo_stack.is_empty() {
            return false;
        }
        let newest = match &mut self.open_group {
            Some(group) => &mut group.actions,
            None => &mut self.undo_stack,
        };
        for action in newest.iter_mut().rev() {
            match action {
                UndoableAction::GameCameraChange { entity_id: id, new_camera: Some(new_camera), .. } => {
                    if id == entity_id {
                        *new_camera = camera.clone();
                        return true;
                    }
                }
                _ => return false,
            }
        }
        false
    }

    /// Make one step of everything that is pushed until [`HistoryStack::end_group`].
    ///
    /// Groups do not nest: a group that begins inside another belongs to the outer one.
    /// Nothing is recorded while a game runs, so no group begins either.
    pub fn begin_group(&mut self, label: String) {
        if !self.playing && self.open_group.is_none() {
            self.open_group = Some(OpenGroup { label, ..OpenGroup::default() });
        }
    }

    /// End the open group. One in which nothing happened leaves no step.
    pub fn end_group(&mut self) {
        if let Some(OpenGroup { label, actions, .. }) = self.open_group.take() {
            if !actions.is_empty() {
                self.push_undo_only(UndoableAction::Group { label, actions });
            }
        }
    }

    /// Pop the most recent action for undo. Ends an open group, which is then that action.
    pub fn pop_undo(&mut self) -> Option<UndoableAction> {
        self.end_group();
        let action = self.undo_stack.pop();
        if action.is_some() {
            self.dirty = true;
        }
        action
    }

    /// Pop the most recent action for redo.
    pub fn pop_redo(&mut self) -> Option<UndoableAction> {
        self.end_group();
        let action = self.redo_stack.pop();
        if action.is_some() {
            self.dirty = true;
        }
        action
    }

    /// Forget every step, because another scene takes the place of this one.
    /// A game that is running keeps running, so its steps stay out of the history.
    ///
    /// An open group stays open, without what it has collected: the assistant clears the scene
    /// and builds the new one in one step.
    pub fn clear(&mut self) {
        let open_group = self.open_group.take().map(|group| OpenGroup { actions: Vec::new(), ..group });
        *self = Self { dirty: true, playing: self.playing, open_group, ..Self::default() };
    }

    /// Push an action onto the redo stack (after undo).
    pub fn push_redo(&mut self, action: UndoableAction) {
        self.redo_stack.push(action);
        self.dirty = true;

        // Enforce max size — same invariant as push() and push_undo_only().
        // In the in-flight undo flow this is bounded by undo_stack <= max_size,
        // but enforcing it here makes the cap an explicit invariant of the type
        // rather than a property of the caller.
        while self.redo_stack.len() > self.max_size {
            self.redo_stack.remove(0);
        }
    }

    /// Push an action onto the undo stack without clearing the redo stack.
    /// Used during redo operations.
    pub fn push_undo_only(&mut self, action: UndoableAction) {
        self.undo_stack.push(action);
        self.dirty = true;

        // Enforce max size
        while self.undo_stack.len() > self.max_size {
            self.undo_stack.remove(0);
        }
    }

    /// Check if undo is available.
    pub fn can_undo(&self) -> bool {
        !self.undo_stack.is_empty() || self.open_group.as_ref().is_some_and(|group| !group.actions.is_empty())
    }

    /// Check if redo is available.
    pub fn can_redo(&self) -> bool {
        !self.redo_stack.is_empty()
    }

    /// Get the description of the next undo action.
    pub fn undo_description(&self) -> Option<String> {
        match &self.open_group {
            Some(group) if !group.actions.is_empty() => Some(group.label.clone()),
            _ => self.undo_stack.last().map(|a| a.description()),
        }
    }

    /// Get the description of the next redo action.
    pub fn redo_description(&self) -> Option<String> {
        self.redo_stack.last().map(|a| a.description())
    }
}

/// Tell the history whether a game is running. Runs in `First`.
///
/// `First` and not next to the mode change: a script command that is drained in
/// the frame of Stop, after the restore, still belongs to the game. An undo that is
/// asked for during Play is dropped, because the undo systems only run in Edit mode
/// and it would otherwise happen after Stop.
pub fn follow_engine_mode(mode: Res<EngineMode>, mut history: ResMut<HistoryStack>) {
    let playing = !mode.is_edit();
    if history.playing != playing {
        history.playing = playing;
    }
    if playing {
        history.end_group();
        take_undo_request();
        take_redo_request();
        take_group_requests();
    }
}

/// Begin the group that was asked for, before any command of this frame is applied.
///
/// Runs in `First`, and [`close_history_group`] in `Last`, because the commands that belong
/// to a group are applied by many systems in between. So everything that one frame applies
/// is in the same group, whatever the order in which begin, edits and end were sent.
pub fn open_history_group(mut history: ResMut<HistoryStack>) {
    let label = PENDING_HISTORY.with(|ph| {
        ph.borrow().group_requests.iter().find_map(|request| match request {
            GroupRequest::Begin(label) => Some(label.clone()),
            GroupRequest::End => None,
        })
    });
    if let Some(label) = label {
        history.begin_group(label);
    }
}

/// End the group when that was asked for, after every command of this frame.
pub fn close_history_group(time: Option<Res<Time<Real>>>, mut history: ResMut<HistoryStack>) {
    let requests = take_group_requests();
    let Some(group) = &mut history.bypass_change_detection().open_group else { return };
    group.open_for += time.map_or(Duration::ZERO, |time| time.delta());
    if group.open_for > GROUP_TIME_LIMIT {
        tracing::warn!("Undo group '{}' was never ended", group.label);
        history.end_group();
        return;
    }
    let Some(end) = requests.iter().position(|request| *request == GroupRequest::End) else { return };
    history.end_group();
    // Another one that was begun after it, and has not ended.
    if let Some(GroupRequest::Begin(label)) = requests[end..].last() {
        history.begin_group(label.clone());
    }
}

/// A begin or an end of a group, as the browser sent it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GroupRequest {
    Begin(String),
    End,
}

/// Pending undo/redo requests from the bridge.
#[derive(Default)]
pub struct PendingHistoryCommands {
    pub undo_requested: bool,
    pub redo_requested: bool,
    pub group_requests: Vec<GroupRequest>,
}

// Global instance for bridge access (WASM is single-threaded)
use std::cell::RefCell;

thread_local! {
    static HISTORY_STACK: RefCell<Option<*mut HistoryStack>> = const { RefCell::new(None) };
    static PENDING_HISTORY: RefCell<PendingHistoryCommands> = const { RefCell::new(PendingHistoryCommands { undo_requested: false, redo_requested: false, group_requests: Vec::new() }) };
}

/// Register the HistoryStack resource pointer for bridge access.
pub fn register_history_stack(history: *mut HistoryStack) {
    HISTORY_STACK.with(|h| {
        *h.borrow_mut() = Some(history);
    });
}

/// Queue an undo request from the bridge layer.
pub fn queue_undo_from_bridge() -> bool {
    PENDING_HISTORY.with(|ph| {
        ph.borrow_mut().undo_requested = true;
    });
    true
}

/// Queue a redo request from the bridge layer.
pub fn queue_redo_from_bridge() -> bool {
    PENDING_HISTORY.with(|ph| {
        ph.borrow_mut().redo_requested = true;
    });
    true
}

/// Queue a begin or an end of a group from the bridge layer.
pub fn queue_group_request_from_bridge(request: GroupRequest) {
    PENDING_HISTORY.with(|ph| ph.borrow_mut().group_requests.push(request));
}

fn take_group_requests() -> Vec<GroupRequest> {
    PENDING_HISTORY.with(|ph| std::mem::take(&mut ph.borrow_mut().group_requests))
}

/// Take pending undo request (clears it).
pub fn take_undo_request() -> bool {
    PENDING_HISTORY.with(|ph| {
        let requested = ph.borrow().undo_requested;
        ph.borrow_mut().undo_requested = false;
        requested
    })
}

/// Take pending redo request (clears it).
pub fn take_redo_request() -> bool {
    PENDING_HISTORY.with(|ph| {
        let requested = ph.borrow().redo_requested;
        ph.borrow_mut().redo_requested = false;
        requested
    })
}

/// Push an action to history from the bridge layer.
pub fn push_action_from_bridge(action: UndoableAction) -> bool {
    HISTORY_STACK.with(|h| {
        if let Some(ptr) = *h.borrow() {
            // SAFETY: WASM is single-threaded and we control the lifetime
            unsafe {
                (*ptr).push(action);
            }
            true
        } else {
            false
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rename_action(suffix: usize) -> UndoableAction {
        UndoableAction::Rename {
            entity_id: format!("e{suffix}"),
            old_name: "old".into(),
            new_name: format!("new{suffix}"),
        }
    }

    #[test]
    fn push_redo_sets_dirty() {
        let mut history = HistoryStack::default();
        history.dirty = false;

        history.push_redo(rename_action(0));

        assert!(history.dirty, "push_redo must mark history dirty");
    }

    #[test]
    fn push_redo_caps_at_max_size() {
        let mut history = HistoryStack::default();
        history.max_size = 3;

        for i in 0..5 {
            history.push_redo(rename_action(i));
        }

        assert_eq!(history.redo_stack.len(), 3, "redo stack must respect max_size");
        // Oldest entries dropped — newest survive.
        let last = history.redo_stack.last().expect("non-empty");
        match last {
            UndoableAction::Rename { entity_id, .. } => assert_eq!(entity_id, "e4"),
            other => panic!("unexpected action: {other:?}"),
        }
    }

    #[test]
    fn push_clears_redo_after_new_action() {
        // Regression guard: enforcing max_size on push_redo must not break the
        // invariant that any new action wipes the redo stack.
        let mut history = HistoryStack::default();
        history.push_redo(rename_action(0));
        history.push_redo(rename_action(1));

        history.push(rename_action(2));

        assert!(history.redo_stack.is_empty(), "push() must clear redo_stack");
        assert_eq!(history.undo_stack.len(), 1);
    }

    fn app() -> App {
        let mut app = App::new();
        app.insert_resource(HistoryStack::default())
            .insert_resource(EngineMode::Edit)
            .add_systems(First, follow_engine_mode);
        app
    }

    #[test]
    fn a_running_game_leaves_the_history_alone() {
        let mut app = app();
        app.update();
        app.world_mut().resource_mut::<HistoryStack>().push(rename_action(0));
        app.world_mut().resource_mut::<HistoryStack>().push_redo(rename_action(1));
        for mode in [EngineMode::Play, EngineMode::Paused] {
            app.insert_resource(mode);
            app.update();
            app.world_mut().resource_mut::<HistoryStack>().push(rename_action(2));
        }
        // The frame of Stop: `First` ran while the game was still running.
        app.insert_resource(EngineMode::Edit);
        app.world_mut().resource_mut::<HistoryStack>().push(rename_action(3));
        let history = app.world().resource::<HistoryStack>();
        assert_eq!((history.undo_stack.len(), history.redo_stack.len()), (1, 1));

        app.update();
        app.world_mut().resource_mut::<HistoryStack>().push(rename_action(4));
        assert_eq!(app.world().resource::<HistoryStack>().undo_stack.len(), 2);
    }

    #[test]
    fn a_scene_loaded_by_a_running_game_does_not_open_the_history() {
        let mut app = app();
        app.world_mut().resource_mut::<HistoryStack>().push(rename_action(0));
        app.world_mut().resource_mut::<HistoryStack>().push_redo(rename_action(1));
        app.insert_resource(EngineMode::Play);
        app.update();
        let mut history = app.world_mut().resource_mut::<HistoryStack>();
        history.dirty = false;
        history.clear();
        assert!(history.dirty, "the editor would keep offering an undo");
        // Later in the same frame, before `First` runs again.
        history.push(rename_action(2));
        assert_eq!((history.undo_stack.len(), history.redo_stack.len()), (0, 0));
    }

    #[test]
    fn the_quality_profile_can_be_undone_after_a_game() {
        let mut app = app();
        app.insert_resource(EngineMode::Play);
        app.update();
        app.world_mut().resource_mut::<HistoryStack>().push(UndoableAction::QualityChange {
            old_settings: QualitySettings::default(),
            new_settings: QualitySettings::default(),
        });
        assert!(app.world().resource::<HistoryStack>().can_undo());
    }

    #[test]
    fn an_undo_asked_for_during_play_does_not_happen_after_stop() {
        let mut app = app();
        app.insert_resource(EngineMode::Play);
        queue_undo_from_bridge();
        queue_redo_from_bridge();
        app.update();
        assert!(!take_undo_request() && !take_redo_request());
        // In Edit mode the request waits for the undo system.
        app.insert_resource(EngineMode::Edit);
        queue_undo_from_bridge();
        app.update();
        assert!(take_undo_request());
    }
}
