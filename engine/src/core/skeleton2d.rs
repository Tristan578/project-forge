//! 2D Skeleton system for skeletal animation.
//!
//! This module provides the core data structures for 2D skeletal animation,
//! including bones, slots, skins, and IK constraints.

use bevy::prelude::*;
use bevy::sprite_render::{ColorMaterial, MeshMaterial2d};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// Component containing skeleton definition data.
#[derive(Component, Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkeletonData2d {
    pub bones: Vec<Bone2dDef>,
    pub slots: Vec<SlotDef>,
    pub skins: HashMap<String, SkinData>,
    pub active_skin: String,
    pub ik_constraints: Vec<IkConstraint2d>,
}

/// Definition of a bone in the skeleton hierarchy.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bone2dDef {
    pub name: String,
    pub parent_bone: Option<String>,
    /// XY position used for 2D rendering; Z is preserved for round-trip fidelity with 3D rigs.
    pub local_position: [f32; 3],
    pub local_rotation: f32, // degrees
    pub local_scale: [f32; 2],
    pub length: f32,
    pub color: [f32; 4],
}

/// A slot connects a bone to a visual attachment.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SlotDef {
    pub name: String,
    pub bone_name: String,
    pub sprite_part: String, // References EntityId or child entity
    pub blend_mode: BlendMode2d,
    pub attachment: Option<String>, // skin attachment name
}

/// Blend mode for rendering slots.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum BlendMode2d {
    Normal,
    Additive,
    Multiply,
    Screen,
}

/// A skin contains multiple attachments for different slots.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkinData {
    pub name: String,
    pub attachments: HashMap<String, AttachmentData>, // slot_name -> attachment
}

/// An attachment defines visual content for a slot.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum AttachmentData {
    #[serde(rename = "sprite")]
    Sprite {
        texture_id: String,
        offset: [f32; 2],
        rotation: f32,
        scale: [f32; 2],
    },
    #[serde(rename = "mesh")]
    Mesh {
        texture_id: String,
        vertices: Vec<[f32; 2]>,
        uvs: Vec<[f32; 2]>,
        triangles: Vec<u16>,
        weights: Vec<VertexWeights>,
    },
}

/// Vertex weights for smooth skinning.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VertexWeights {
    pub bones: Vec<String>,   // bone names
    pub weights: Vec<f32>,    // normalized weights (sum = 1.0)
}

/// An IK constraint for inverse kinematics.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IkConstraint2d {
    pub name: String,
    pub bone_chain: Vec<String>, // 2 bones (e.g., ["upper_arm", "forearm"])
    pub target_entity_id: String, // EntityId of target (UUID string)
    pub bend_direction: f32,     // +1.0 or -1.0
    pub mix: f32,                // 0.0 = FK, 1.0 = IK
}

/// Marker component indicating skeleton is enabled.
#[derive(Component)]
pub struct SkeletonEnabled2d;

/// Marker component inserted after `init_skinned_meshes_2d` completes for a given entity.
/// Prevents re-initialization every frame when animation mutates `SkeletonData2d`.
/// Removed when the active skin changes so that the init system re-runs for the new skin.
#[derive(Component)]
pub struct SkinnedMeshInitialized;

/// Runtime component for CPU-skinned 2D meshes.
/// Created once when a skeleton with mesh attachments is enabled.
/// NOT serialized in scene files — derived from SkeletonData2d on load.
#[derive(Component)]
pub struct SkinnedMesh2d {
    /// Bind-pose vertex positions (never modified after creation).
    pub bind_positions: Vec<[f32; 2]>,
    /// Bind-pose UVs (copied to mesh once at init).
    pub bind_uvs: Vec<[f32; 2]>,
    /// Triangle indices (copied to mesh once at init).
    pub triangles: Vec<u16>,
    /// Pre-resolved bone indices per vertex (index into SkeletonData2d.bones).
    /// Replaces per-frame string-based HashMap lookups.
    pub vertex_bone_indices: Vec<Vec<usize>>,
    /// Corresponding weights per vertex (parallel to vertex_bone_indices).
    pub vertex_bone_weights: Vec<Vec<f32>>,
    /// Bind-pose world transforms per bone: (position, rotation_deg, scale).
    /// The inverse operation is applied analytically during skinning.
    pub bind_pose_transforms: Vec<(Vec2, f32, Vec2)>,
    /// Name of the source attachment (for skin-switch detection).
    pub source_attachment: String,
}

/// Cached per-frame world transforms for skeleton bones.
/// Computed once after animation + IK, reused by skinning and gizmo systems.
#[derive(Component)]
pub struct BoneWorldTransforms2d {
    /// Per-bone: (world_position, world_rotation_deg, world_scale).
    /// Indexed by bone order in SkeletonData2d.bones.
    pub transforms: Vec<(Vec2, f32, Vec2)>,
}

/// Stop drawing the mesh of a skeleton that is gone, whoever took it: the command, undo,
/// redo, or Stop. `H` is the bridge's component with the handles of what was drawn.
pub fn remove_meshes_without_skeleton<H: Component>(
    mut commands: Commands,
    orphans: Query<Entity, (With<SkinnedMesh2d>, Without<SkeletonData2d>)>,
) {
    for entity in &orphans {
        // `SkinnedMeshInitialized` too, or a skeleton that comes back is never drawn.
        commands.entity(entity).try_remove::<(
            SkinnedMesh2d,
            SkinnedMeshInitialized,
            BoneWorldTransforms2d,
            Mesh2d,
            MeshMaterial2d<ColorMaterial>,
            H,
        )>();
    }
}

#[cfg(test)]
mod orphan_mesh_tests {
    use super::*;

    #[derive(Component)]
    struct Handles;

    #[test]
    fn a_mesh_goes_with_its_skeleton_and_not_before() {
        let mut app = App::new();
        app.add_systems(Update, remove_meshes_without_skeleton::<Handles>);
        let rig = app.world_mut().spawn((
            SkeletonData2d::default(),
            SkeletonEnabled2d,
            SkinnedMeshInitialized,
            SkinnedMesh2d {
                bind_positions: vec![],
                bind_uvs: vec![],
                triangles: vec![],
                vertex_bone_indices: vec![],
                vertex_bone_weights: vec![],
                bind_pose_transforms: vec![],
                source_attachment: "cloak".into(),
            },
            Mesh2d(Handle::default()),
            MeshMaterial2d::<ColorMaterial>(Handle::default()),
            Handles,
        )).id();
        // A 2D mesh of its own, such as that of a sprite, is no business of this system.
        let other = app.world_mut().spawn(Mesh2d(Handle::default())).id();

        app.update();
        assert!(app.world().entity(rig).contains::<Mesh2d>());

        app.world_mut().entity_mut(rig).remove::<SkeletonData2d>();
        app.update();
        let gone = app.world().entity(rig);
        assert!(!gone.contains::<Mesh2d>() && !gone.contains::<MeshMaterial2d<ColorMaterial>>());
        assert!(!gone.contains::<SkinnedMesh2d>() && !gone.contains::<Handles>());
        assert!(!gone.contains::<SkinnedMeshInitialized>(), "a skeleton that comes back is drawn again");
        assert!(app.world().entity(other).contains::<Mesh2d>());
    }
}

impl Default for SkeletonData2d {
    fn default() -> Self {
        Self {
            bones: vec![Bone2dDef {
                name: "root".to_string(),
                parent_bone: None,
                local_position: [0.0, 0.0, 0.0],
                local_rotation: 0.0,
                local_scale: [1.0, 1.0],
                length: 50.0,
                color: [1.0, 1.0, 1.0, 1.0],
            }],
            slots: vec![],
            skins: HashMap::from([(
                "default".to_string(),
                SkinData {
                    name: "default".to_string(),
                    attachments: HashMap::new(),
                },
            )]),
            active_skin: "default".to_string(),
            ik_constraints: vec![],
        }
    }
}

impl Default for BlendMode2d {
    fn default() -> Self {
        Self::Normal
    }
}

/// Compute world-space positions for each bone by traversing the parent hierarchy.
///
/// Lives in `core/` rather than beside its one caller in `bridge/` because `bridge/`
/// is compiled only for wasm32 — a native `cargo test` never sees it, so a guard
/// written there could not be tested at all.
pub fn compute_bone_world_positions(bones: &[Bone2dDef]) -> HashMap<String, [f32; 2]> {
    let mut positions = HashMap::new();
    // Build name -> index lookup
    let name_to_idx: HashMap<&str, usize> = bones
        .iter()
        .enumerate()
        .map(|(i, b)| (b.name.as_str(), i))
        .collect();

    for bone in bones {
        // Use only XY for 2D world-position accumulation; Z is stored but not used here.
        let mut pos_x = bone.local_position[0];
        let mut pos_y = bone.local_position[1];
        let mut current = bone.parent_bone.as_deref();
        // Walk up the hierarchy, accumulating positions.
        //
        // `parent_bone` is data, not structure: it arrives from an imported rig or a
        // loaded `.forge` scene, neither of which the engine authored, so a cycle
        // (a -> b -> a) is representable here. An unbounded walk over one would never
        // return, and the caller runs inside a Bevy system on wasm32 — a single hung
        // frame is the whole editor, with no error and no way back but a reload.
        // Visiting a bone twice means a cycle by definition, so the seen-set ends the
        // walk at the repeat and every other bone still gets a position.
        let mut seen: std::collections::HashSet<&str> = std::collections::HashSet::new();
        seen.insert(bone.name.as_str());
        while let Some(parent_name) = current {
            if !seen.insert(parent_name) {
                break;
            }
            if let Some(&idx) = name_to_idx.get(parent_name) {
                pos_x += bones[idx].local_position[0];
                pos_y += bones[idx].local_position[1];
                current = bones[idx].parent_bone.as_deref();
            } else {
                break;
            }
        }
        positions.insert(bone.name.clone(), [pos_x, pos_y]);
    }
    positions
}

/// A state re-report for one entity whose skeleton changed *without* a command —
/// undo and redo, whose arms live in `core/` and so cannot emit.
///
/// It carries the skeleton the arm WROTE rather than an entity id to be re-read:
/// `apply_undo_requests` and the skeleton applicator are separate systems in the
/// same unordered tuple and both write through a deferred `Commands`, so a
/// re-query in the same frame can still observe pre-undo data.
///
#[derive(Debug, Clone)]
pub struct Skeleton2dResync {
    pub entity_id: String,
    /// `Some` — the rig that was restored. `None` — the rig was removed.
    pub data: Option<SkeletonData2d>,
    /// The exact marker state written by undo/redo. Carrying it avoids racing
    /// the deferred ECS commands when the bridge drains this queue.
    pub enabled: bool,
}

#[cfg(test)]
mod bone_world_position_tests {
    use super::*;

    fn bone(name: &str, parent: Option<&str>, x: f32, y: f32) -> Bone2dDef {
        Bone2dDef {
            name: name.to_string(),
            parent_bone: parent.map(|p| p.to_string()),
            local_position: [x, y, 0.0],
            local_rotation: 0.0,
            local_scale: [1.0, 1.0],
            length: 1.0,
            color: [1.0, 1.0, 1.0, 1.0],
        }
    }

    #[test]
    fn accumulates_positions_up_a_chain() {
        let bones = vec![
            bone("root", None, 1.0, 2.0),
            bone("spine", Some("root"), 10.0, 20.0),
            bone("head", Some("spine"), 100.0, 200.0),
        ];
        let positions = compute_bone_world_positions(&bones);
        assert_eq!(positions["root"], [1.0, 2.0]);
        assert_eq!(positions["spine"], [11.0, 22.0]);
        assert_eq!(positions["head"], [111.0, 222.0]);
    }

    #[test]
    fn a_two_bone_cycle_terminates_instead_of_hanging() {
        // Neither bone is reachable from a root, so nothing in the editor would draw
        // them — but this walk starts from EVERY bone, including the ones inside the
        // cycle, so it is reached regardless. Without the seen-set this test does not
        // fail, it never returns.
        let bones = vec![bone("a", Some("b"), 1.0, 0.0), bone("b", Some("a"), 2.0, 0.0)];
        let positions = compute_bone_world_positions(&bones);
        // Each bone adds its own position, then its parent's, then stops on the repeat.
        assert_eq!(positions["a"], [3.0, 0.0]);
        assert_eq!(positions["b"], [3.0, 0.0]);
    }

    #[test]
    fn a_self_parented_bone_terminates() {
        let bones = vec![bone("only", Some("only"), 5.0, 7.0)];
        let positions = compute_bone_world_positions(&bones);
        // The seed insert of the bone's own name is what stops this one on step one,
        // so it contributes its position exactly once rather than twice.
        assert_eq!(positions["only"], [5.0, 7.0]);
    }

    #[test]
    fn a_cycle_does_not_disturb_the_bones_outside_it() {
        let bones = vec![
            bone("root", None, 1.0, 1.0),
            bone("child", Some("root"), 2.0, 2.0),
            bone("a", Some("b"), 100.0, 0.0),
            bone("b", Some("a"), 200.0, 0.0),
        ];
        let positions = compute_bone_world_positions(&bones);
        assert_eq!(positions["root"], [1.0, 1.0]);
        assert_eq!(positions["child"], [3.0, 3.0]);
        assert_eq!(positions.len(), 4);
    }

    #[test]
    fn an_unknown_parent_name_stops_the_walk() {
        let bones = vec![bone("orphan", Some("ghost"), 4.0, 4.0)];
        let positions = compute_bone_world_positions(&bones);
        assert_eq!(positions["orphan"], [4.0, 4.0]);
    }
}
