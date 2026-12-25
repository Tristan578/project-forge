//! Physics system using bevy_rapier3d.
//!
//! Manages physics lifecycle: configuration in Edit mode, simulation in Play mode.
//! `PhysicsData` stores persistent config; Rapier components are attached/detached
//! on Play/Stop transitions.

use std::collections::HashMap;

use bevy::prelude::*;
use bevy_rapier3d::prelude::*;
use serde::{Deserialize, Serialize};

use super::engine_mode::EngineMode;
use super::component_resync::ComponentResync;
use super::entity_id::EntityId;
use super::history::{HistoryStack, UndoableAction};
use super::pending_commands::{EntityType, PendingCommands};
use super::teleport::TeleportWatch;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/// Collider shape for physics entities.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ColliderShape {
    Cuboid,
    Ball,
    Cylinder,
    Capsule,
    #[default]
    Auto,
}

/// Rigid body type.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RigidBodyKind {
    #[default]
    Dynamic,
    Fixed,
    KinematicPosition,
    KinematicVelocity,
}

/// Physics configuration component (stored persistently on entities).
/// This is the serializable, bridge-friendly representation of physics properties.
///
/// **Every field here MUST have a matching `Option<_>` field on [`PhysicsPatch`]**,
/// which is the only way a partial `update_physics` can write physics properties.
/// A field added here but not mirrored there is permanently unsettable through
/// that path — silently, because the patch simply never carries it. The
/// `physics_data_and_patch_expose_the_same_field_set` test compares the two
/// serialized key sets and fails on any unmirrored addition, removal, or rename.
#[derive(Component, Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PhysicsData {
    pub body_type: RigidBodyKind,
    pub collider_shape: ColliderShape,
    pub restitution: f32,
    pub friction: f32,
    pub density: f32,
    pub gravity_scale: f32,
    pub lock_translation_x: bool,
    pub lock_translation_y: bool,
    pub lock_translation_z: bool,
    pub lock_rotation_x: bool,
    pub lock_rotation_y: bool,
    pub lock_rotation_z: bool,
    pub is_sensor: bool,
}

impl PhysicsData {
    /// The physics an object gets when the box is ticked for the first time.
    ///
    /// A ground stays where it is. As a body that falls, it left the player without a
    /// floor in the first game a beginner makes (#10666). The size decides, not what
    /// lies on it, because the ground is usually the first object. Anything else falls,
    /// and the creator can change either. `scale` is the scale in the world, so that a floor
    /// inside a stretched parent counts too.
    pub fn for_object(entity_type: Option<EntityType>, scale: Vec3) -> Self {
        let size = scale.abs();
        let width = size.x.min(size.z);
        let is_ground = match entity_type {
            Some(EntityType::Plane) => true,
            Some(EntityType::Cube | EntityType::Cylinder) => width >= 3.0 && size.y * 4.0 <= width,
            _ => false,
        };
        Self { body_type: if is_ground { RigidBodyKind::Fixed } else { RigidBodyKind::Dynamic }, ..Self::default() }
    }
}

impl Default for PhysicsData {
    fn default() -> Self {
        Self {
            body_type: RigidBodyKind::Dynamic,
            collider_shape: ColliderShape::Auto,
            restitution: 0.3,
            friction: 0.5,
            density: 1.0,
            gravity_scale: 1.0,
            lock_translation_x: false,
            lock_translation_y: false,
            lock_translation_z: false,
            lock_rotation_x: false,
            lock_rotation_y: false,
            lock_rotation_z: false,
            is_sensor: false,
        }
    }
}

/// Partial [`PhysicsData`] update.
///
/// Every field is optional so a caller can change one property without having
/// to know (or resend) the other twelve. A missing field means "leave the
/// current value alone" — it never means "reset to the default".
///
/// **This is a shadow struct of [`PhysicsData`] and must stay field-for-field in
/// sync with it** — see that type's doc comment and the
/// `physics_data_and_patch_expose_the_same_field_set` drift test.
///
/// This exists because the web store keeps physics config only for the
/// *selected* entity, so it cannot reconstruct a complete 13-field payload for
/// an arbitrary entity without inventing the other twelve from defaults — which
/// would, for example, flip a Fixed platform to Dynamic.
///
/// Trade-off: because nothing is required, a misspelled key (`gravtiyScale`)
/// silently no-ops instead of erroring, and the engine cannot detect it —
/// `deny_unknown_fields` is incompatible with the `#[serde(flatten)]` that the
/// `update_physics` payload uses. The web client closes that gap on its side by
/// building every payload through `buildPhysicsPatch`
/// (`web/src/lib/physics/updatePhysicsPayload.ts`), which copies only
/// allowlisted keys, so an unknown key cannot reach the wire in the first place.
/// Note that a type annotation alone would NOT be enough there: TypeScript's
/// excess-property check does not apply to spread-in properties, so the
/// allowlist has to be enforced by construction rather than by a `satisfies`.
///
/// `Serialize` is derived purely so the drift test can enumerate the field names
/// serde actually emits; nothing on the wire ever sends a `PhysicsPatch` back out.
/// Do NOT add `skip_serializing_if` here — that would erase the very keys the
/// drift test compares.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PhysicsPatch {
    pub body_type: Option<RigidBodyKind>,
    pub collider_shape: Option<ColliderShape>,
    pub restitution: Option<f32>,
    pub friction: Option<f32>,
    pub density: Option<f32>,
    pub gravity_scale: Option<f32>,
    pub lock_translation_x: Option<bool>,
    pub lock_translation_y: Option<bool>,
    pub lock_translation_z: Option<bool>,
    pub lock_rotation_x: Option<bool>,
    pub lock_rotation_y: Option<bool>,
    pub lock_rotation_z: Option<bool>,
    pub is_sensor: Option<bool>,
}

impl PhysicsPatch {
    /// Merge this patch into `target`, overwriting only the fields it carries.
    ///
    /// A patch carrying all 13 fields is equivalent to a whole-struct
    /// assignment, so pre-existing full-payload callers are unaffected.
    pub fn apply_to(&self, target: &mut PhysicsData) {
        if let Some(body_type) = self.body_type.clone() {
            target.body_type = body_type;
        }
        if let Some(collider_shape) = self.collider_shape.clone() {
            target.collider_shape = collider_shape;
        }
        if let Some(restitution) = self.restitution {
            target.restitution = restitution;
        }
        if let Some(friction) = self.friction {
            target.friction = friction;
        }
        if let Some(density) = self.density {
            target.density = density;
        }
        if let Some(gravity_scale) = self.gravity_scale {
            target.gravity_scale = gravity_scale;
        }
        if let Some(lock_translation_x) = self.lock_translation_x {
            target.lock_translation_x = lock_translation_x;
        }
        if let Some(lock_translation_y) = self.lock_translation_y {
            target.lock_translation_y = lock_translation_y;
        }
        if let Some(lock_translation_z) = self.lock_translation_z {
            target.lock_translation_z = lock_translation_z;
        }
        if let Some(lock_rotation_x) = self.lock_rotation_x {
            target.lock_rotation_x = lock_rotation_x;
        }
        if let Some(lock_rotation_y) = self.lock_rotation_y {
            target.lock_rotation_y = lock_rotation_y;
        }
        if let Some(lock_rotation_z) = self.lock_rotation_z {
            target.lock_rotation_z = lock_rotation_z;
        }
        if let Some(is_sensor) = self.is_sensor {
            target.is_sensor = is_sensor;
        }
    }

    /// Merge this patch into `target` and return `(old, new)` — the value before
    /// the merge and the value after it.
    ///
    /// This exists so the ORDER of the three steps (snapshot, merge, report) is
    /// testable natively. The bridge's `apply_physics_updates` records
    /// `UndoableAction::PhysicsChange` and emits the JS event from the returned
    /// pair; if the snapshot were taken after the merge, `old == new` and every
    /// undo would silently restore nothing. The bridge is wasm-only, so that
    /// ordering cannot be unit-tested there — keep the sequence here.
    ///
    /// `old == new` means the patch was a no-op (all-`None`, or every field
    /// already at the requested value). Callers must not push history or emit a
    /// change event in that case: `HistoryStack::push` clears the redo stack, so
    /// a no-op patch would destroy the user's redo history.
    pub fn apply_recording(&self, target: &mut PhysicsData) -> (PhysicsData, PhysicsData) {
        let old = target.clone();
        self.apply_to(target);
        let new = target.clone();
        (old, new)
    }
}

/// Marker component: entity has active physics simulation enabled.
/// Separate from PhysicsData to allow toggling physics on/off without losing config.
#[derive(Component, Debug, Clone)]
pub struct PhysicsEnabled;

/// Resource controlling debug physics wireframe rendering.
#[derive(Resource, Debug, Clone, Default)]
pub struct DebugPhysicsEnabled(pub bool);

/// Joint type for connecting physics bodies.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum JointType {
    Fixed,
    Revolute,
    Spherical,
    Prismatic,
    Rope,
    Spring,
}

/// Joint limits for constrained motion.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JointLimits {
    pub min: f32,
    pub max: f32,
}

/// Joint motor configuration.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JointMotor {
    pub target_velocity: f32,
    pub max_force: f32,
}

/// Physics joint component (stored persistently on entities).
/// Connects this entity to another entity with physics constraints.
#[derive(Component, Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JointData {
    pub joint_type: JointType,
    pub connected_entity_id: String,
    pub anchor_self: [f32; 3],
    pub anchor_other: [f32; 3],
    pub axis: [f32; 3],  // For revolute/prismatic
    pub limits: Option<JointLimits>,
    pub motor: Option<JointMotor>,
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/// Convert our RigidBodyKind to Rapier's RigidBody component.
fn to_rapier_body(kind: &RigidBodyKind) -> RigidBody {
    match kind {
        RigidBodyKind::Dynamic => RigidBody::Dynamic,
        RigidBodyKind::Fixed => RigidBody::Fixed,
        RigidBodyKind::KinematicPosition => RigidBody::KinematicPositionBased,
        RigidBodyKind::KinematicVelocity => RigidBody::KinematicVelocityBased,
    }
}

/// Build LockedAxes bitflags from PhysicsData booleans.
fn build_locked_axes(data: &PhysicsData) -> LockedAxes {
    let mut axes = LockedAxes::empty();
    if data.lock_translation_x { axes |= LockedAxes::TRANSLATION_LOCKED_X; }
    if data.lock_translation_y { axes |= LockedAxes::TRANSLATION_LOCKED_Y; }
    if data.lock_translation_z { axes |= LockedAxes::TRANSLATION_LOCKED_Z; }
    if data.lock_rotation_x { axes |= LockedAxes::ROTATION_LOCKED_X; }
    if data.lock_rotation_y { axes |= LockedAxes::ROTATION_LOCKED_Y; }
    if data.lock_rotation_z { axes |= LockedAxes::ROTATION_LOCKED_Z; }
    axes
}

/// How far the collider of a flat Plane reaches below its surface, in world units.
///
/// A player that starts partly inside the ground is found inside the collider, and not
/// already below it.
pub const PLANE_COLLIDER_DEPTH: f32 = 0.2;

/// Half the side of the Plane mesh, before scaling (`Plane3d` of 2 x 2 in `entity_factory`).
const PLANE_HALF_SIZE: f32 = 1.0;

/// Half the size of an object's mesh in each direction, before scaling. The meshes are made
/// in `entity_factory`. A model and a built mesh have no fixed size, and count as a cube.
fn mesh_half_size(entity_type: Option<EntityType>) -> Vec3 {
    match entity_type {
        // `Capsule3d::new(0.25, 1.0)`: the round ends come on top of the length.
        Some(EntityType::Capsule) => Vec3::new(0.25, 0.75, 0.25),
        // `Torus::new(0.15, 0.5)`: the inner and the outer radius.
        Some(EntityType::Torus) => Vec3::new(0.5, 0.175, 0.5),
        _ => Vec3::splat(0.5),
    }
}

/// Create a Rapier collider for an object, as large as its mesh, before scaling.
///
/// Rapier multiplies a collider with the scale of its object (`apply_scale` in
/// bevy_rapier). A size that already holds the scale is scaled twice: a floor stretched
/// to 10 got a collider of 100, and one of thickness 0.2 let the player sink into it.
///
/// Auto is the shape of the object itself where Rapier has it, and a box otherwise. For a
/// flat Plane, the box lies under its visible surface. `world_scale_y` is only for that box.
pub fn make_collider(shape: &ColliderShape, entity_type: Option<EntityType>, world_scale_y: f32) -> Collider {
    let half = mesh_half_size(entity_type);
    let radius = half.x.max(half.z);
    match (shape, entity_type) {
        (ColliderShape::Cuboid | ColliderShape::Auto, Some(EntityType::Plane)) => plane_collider(world_scale_y),
        (ColliderShape::Ball, _) | (ColliderShape::Auto, Some(EntityType::Sphere)) => Collider::ball(half.max_element()),
        (ColliderShape::Cylinder, _) | (ColliderShape::Auto, Some(EntityType::Cylinder)) => {
            Collider::cylinder(half.y, radius)
        }
        (ColliderShape::Capsule, _) | (ColliderShape::Auto, Some(EntityType::Capsule)) => {
            // At most half as wide as high, or nothing is left between the round ends.
            let radius = radius.min(half.y * 0.5);
            Collider::capsule_y(half.y - radius, radius)
        }
        (ColliderShape::Auto, Some(EntityType::Cone)) => Collider::cone(half.y, radius),
        (ColliderShape::Cuboid | ColliderShape::Auto, _) => Collider::cuboid(half.x, half.y, half.z),
    }
}

/// A slab with its top on the surface of the Plane, [`PLANE_COLLIDER_DEPTH`] deep in the
/// world however the Plane is stretched.
fn plane_collider(scale_y: f32) -> Collider {
    let depth = PLANE_COLLIDER_DEPTH / scale_y.abs().max(1e-3);
    let corners: Vec<Vec3> = [0.0, -depth]
        .into_iter()
        .flat_map(|y| {
            [(-1.0, -1.0), (-1.0, 1.0), (1.0, -1.0), (1.0, 1.0)]
                .map(|(x, z)| Vec3::new(x * PLANE_HALF_SIZE, y, z * PLANE_HALF_SIZE))
        })
        .collect();
    Collider::convex_hull(&corners).unwrap_or_else(|| Collider::cuboid(PLANE_HALF_SIZE, 1e-3, PLANE_HALF_SIZE))
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/// System that switches physics on or off for objects (always-active).
///
/// Switched on for the first time, an object gets the physics of [`PhysicsData::for_object`].
/// Switched off, it keeps its data for the next time.
pub fn apply_physics_toggles(
    mut pending: ResMut<PendingCommands>,
    mut commands: Commands,
    query: Query<(Entity, &EntityId, Option<&EntityType>, Option<&PhysicsData>, Has<PhysicsEnabled>)>,
    transforms: TransformHelper,
    mut history: ResMut<HistoryStack>,
) {
    // Inserts are queued, so a second toggle in this frame has to be told of the first.
    let mut changed: HashMap<Entity, (PhysicsData, bool)> = HashMap::new();
    let toggles: Vec<_> = pending.physics_toggles.drain(..).collect();
    for toggle in toggles {
        let Some((entity, _, entity_type, data, enabled)) =
            query.iter().find(|row| row.1 .0 == toggle.entity_id)
        else {
            // Entities are created through deferred `Commands`, so a toggle in the frame
            // of its `spawn_entity` can find nothing (PF-1213). Without this line the loss
            // is silent, and shows much later as a game whose objects never collide.
            tracing::warn!(
                "toggle_physics ignored: no entity with id '{}' (it may not have been spawned yet)",
                toggle.entity_id
            );
            continue;
        };
        let (old_physics, old_enabled) = match changed.get(&entity) {
            Some((data, enabled)) => (Some(data.clone()), *enabled),
            None => (data.cloned(), enabled),
        };
        if old_physics.is_none() && !toggle.enabled {
            continue;
        }
        let new_physics = old_physics
            .clone()
            .unwrap_or_else(|| {
                let scale = transforms
                    .compute_global_transform(entity)
                    .map_or(Vec3::ONE, |global| global.to_scale_rotation_translation().0);
                PhysicsData::for_object(entity_type.copied(), scale)
            });
        if old_physics.is_none() {
            // `try_`: the object can be deleted in this very frame.
            commands.entity(entity).try_insert(new_physics.clone());
        }
        if toggle.enabled {
            commands.entity(entity).try_insert(PhysicsEnabled);
        } else {
            commands.entity(entity).remove::<PhysicsEnabled>();
        }
        changed.insert(entity, (new_physics.clone(), toggle.enabled));
        if old_enabled != toggle.enabled || old_physics.is_none() {
            history.push(UndoableAction::PhysicsToggle {
                entity_id: toggle.entity_id.clone(),
                old_physics,
                new_physics: new_physics.clone(),
                old_enabled,
                new_enabled: toggle.enabled,
            });
        }
        pending.queue_component_resync(ComponentResync::Physics {
            entity_id: toggle.entity_id,
            data: new_physics,
            enabled: toggle.enabled,
        });
    }
}

/// System that applies pending physics updates (always-active — edit physics in any mode).
///
/// `update.patch` is a PARTIAL update, so it is merged into the entity's live
/// `PhysicsData`. History and the JS event must both receive the MERGED result —
/// the patch alone describes only the changed subset, and `PhysicsChange` stores
/// full `PhysicsData` on both sides (undo overwrites the component wholesale).
/// That ordered snapshot→merge→report sequence lives in [`PhysicsPatch::apply_recording`].
///
/// REQUIREMENT: the target entity must already carry a `PhysicsData` component.
/// `update_physics` does NOT create one — use `toggle_physics` (which inserts a
/// default `PhysicsData`) first. Callers that select entities by `RigidBody` or
/// `Collider` can hold ids that have no `PhysicsData`; those updates cannot be
/// applied and are logged as a warning rather than applied to nothing.
///
/// A patch that changes nothing (all-`None`, or every field already at the
/// requested value) pushes NO history entry and emits NO event —
/// `HistoryStack::push` clears the redo stack, so a no-op update would otherwise
/// destroy the user's redo history and add an undo entry that restores nothing.
pub fn apply_physics_updates(
    mut pending: ResMut<PendingCommands>,
    mut query: Query<(&EntityId, &mut PhysicsData)>,
    phys_enabled_query: Query<&EntityId, With<PhysicsEnabled>>,
    mut history: ResMut<HistoryStack>,
) {
    let updates: Vec<_> = pending.physics_updates.drain(..).collect();
    for update in updates {
        let mut matched = false;
        for (entity_id, mut current_physics) in query.iter_mut() {
            if entity_id.0 != update.entity_id {
                continue;
            }
            matched = true;

            // Snapshot → merge → report, in that order (see apply_recording).
            // bypass_change_detection so a no-op patch does not mark the
            // component Changed and re-trigger the selection emit system.
            let (old_physics, new_physics) = update
                .patch
                .apply_recording(current_physics.bypass_change_detection());

            if new_physics != old_physics {
                current_physics.set_changed();

                // Record for undo
                history.push(UndoableAction::PhysicsChange {
                    entity_id: update.entity_id.clone(),
                    old_physics,
                    new_physics: new_physics.clone(),
                });

                // Emit change event
                let enabled = phys_enabled_query.iter().any(|eid| eid.0 == update.entity_id);
                pending.queue_component_resync(ComponentResync::Physics {
                    entity_id: update.entity_id.clone(),
                    data: new_physics,
                    enabled,
                });
            }
            break;
        }

        if !matched {
            tracing::warn!(
                "update_physics ignored: entity '{}' has no PhysicsData component \
                 (enable physics on it first)",
                update.entity_id
            );
        }
    }
}

/// Create a Rapier collider for an object, as large as its mesh, before scaling.
///
/// Rapier multiplies a collider with the scale of its object (`apply_scale` in
/// bevy_rapier). A size that already holds the scale is scaled twice: a floor stretched
/// to 10 got a collider of 100, and one of thickness 0.2 let the player sink into it.
///
/// Auto is the shape of the object itself where Rapier has it, and a box otherwise. For a
/// flat Plane, the box lies under its visible surface. `world_scale_y` is only for that box.
pub fn make_collider(shape: &ColliderShape, entity_type: Option<EntityType>, world_scale_y: f32) -> Collider {
    let half = mesh_half_size(entity_type);
    let radius = half.x.max(half.z);
    match (shape, entity_type) {
        (ColliderShape::Cuboid | ColliderShape::Auto, Some(EntityType::Plane)) => plane_collider(world_scale_y),
        (ColliderShape::Ball, _) | (ColliderShape::Auto, Some(EntityType::Sphere)) => Collider::ball(half.max_element()),
        (ColliderShape::Cylinder, _) | (ColliderShape::Auto, Some(EntityType::Cylinder)) => {
            Collider::cylinder(half.y, radius)
        }
        (ColliderShape::Capsule, _) | (ColliderShape::Auto, Some(EntityType::Capsule)) => {
            // At most half as wide as high, or nothing is left between the round ends.
            let radius = radius.min(half.y * 0.5);
            Collider::capsule_y(half.y - radius, radius)
        }
        (ColliderShape::Auto, Some(EntityType::Cone)) => Collider::cone(half.y, radius),
        (ColliderShape::Cuboid | ColliderShape::Auto, _) => Collider::cuboid(half.x, half.y, half.z),
    }
}

/// A slab with its top on the surface of the Plane, [`PLANE_COLLIDER_DEPTH`] deep in the
/// world however the Plane is stretched.
fn plane_collider(scale_y: f32) -> Collider {
    let depth = PLANE_COLLIDER_DEPTH / scale_y.abs().max(1e-3);
    let corners: Vec<Vec3> = [0.0, -depth]
        .into_iter()
        .flat_map(|y| {
            [(-1.0, -1.0), (-1.0, 1.0), (1.0, -1.0), (1.0, 1.0)]
                .map(|(x, z)| Vec3::new(x * PLANE_HALF_SIZE, y, z * PLANE_HALF_SIZE))
        })
        .collect();
    Collider::convex_hull(&corners).unwrap_or_else(|| Collider::cuboid(PLANE_HALF_SIZE, 1e-3, PLANE_HALF_SIZE))
}

// ---------------------------------------------------------------------------
// Lifecycle systems
// ---------------------------------------------------------------------------

/// Entities that have physics enabled but no Rapier body attached yet.
type PhysicsAttachQuery<'w, 's> = Query<
    'w,
    's,
    (Entity, &'static PhysicsData, Option<&'static EntityType>),
    (With<PhysicsEnabled>, Without<RigidBody>),
>;

/// Unified system managing the physics simulation lifecycle.
/// Handles Play (attach), Play→Edit (detach), and Paused states.
///
/// `pub(crate)` only so the ordering edge against
/// `manage_character_controller_lifecycle` can be exercised by a test that
/// registers BOTH systems — see `the_character_lifecycle_sees_the_collider_the_physics_lifecycle_inserts`.
pub(crate) fn manage_physics_lifecycle(
    engine_mode: Res<EngineMode>,
    mut commands: Commands,
    to_attach: PhysicsAttachQuery,
    transforms: TransformHelper,
    to_detach: Query<Entity, With<RigidBody>>,
    mut rapier_config: Query<&mut RapierConfiguration>,
    mut prev_mode: Local<Option<EngineMode>>,
) {
    let current = *engine_mode;
    let prev = *prev_mode;
    *prev_mode = Some(current);

    // Sync the physics pipeline active flag:
    // Active only during Play (not Edit, not Paused).
    let should_be_active = current == EngineMode::Play;
    if let Ok(mut config) = rapier_config.single_mut() {
        if config.physics_pipeline_active != should_be_active {
            config.physics_pipeline_active = should_be_active;
        }
    }

    // While playing, attach Rapier components to every object that has none, not only in
    // the frame Play starts (#10666). The mode can change after this system and before the
    // character lifecycle of the same frame, which then found no collider and never looked
    // again. That happened in every start of a WebGL2 build. An object can also arrive after
    // Play has started.
    if current == EngineMode::Play && !to_attach.is_empty() {
        for (entity, physics_data, entity_type) in to_attach.iter() {
            // Not `GlobalTransform`, which is not yet set for an object that was just loaded.
            let world_scale_y = transforms
                .compute_global_transform(entity)
                .map_or(1.0, |global| global.to_scale_rotation_translation().0.y);
            let collider = make_collider(&physics_data.collider_shape, entity_type.copied(), world_scale_y);
            let rigid_body = to_rapier_body(&physics_data.body_type);
            let locked_axes = build_locked_axes(physics_data);

            // `try_`: an object can be deleted in this very frame, and a plain insert into
            // it ends the engine.
            let mut ec = commands.entity(entity);
            ec.try_insert(rigid_body)
              .try_insert(collider)
              .try_insert(Restitution::coefficient(physics_data.restitution))
              .try_insert(Friction::coefficient(physics_data.friction))
              .try_insert(ColliderMassProperties::Density(physics_data.density))
              .try_insert(GravityScale(physics_data.gravity_scale))
              .try_insert(locked_axes)
              .try_insert(ActiveEvents::COLLISION_EVENTS);

            // A small, fast object would pass through a floor between two steps.
            if physics_data.body_type == RigidBodyKind::Dynamic {
                ec.try_insert(Ccd::enabled());
            }
            if physics_data.is_sensor {
                ec.try_insert(Sensor);
            }
        }
        tracing::info!("Physics attached: {} entities", to_attach.iter().count());
    }

    // Transition: Play/Paused → Edit (Stop) — remove all Rapier components
    let entering_edit = current == EngineMode::Edit
        && prev.is_some_and(|p| p != EngineMode::Edit);
    if entering_edit {
        for entity in to_detach.iter() {
            commands.entity(entity)
                .remove::<RigidBody>()
                .remove::<Collider>()
                .remove::<Velocity>()
                .remove::<Restitution>()
                .remove::<Friction>()
                .remove::<ColliderMassProperties>()
                .remove::<GravityScale>()
                .remove::<LockedAxes>()
                .remove::<Sensor>()
                .remove::<Ccd>()
                .remove::<ExternalForce>()
                .remove::<ExternalImpulse>()
                .remove::<ActiveEvents>();
        }
        tracing::info!("Physics detached");
    }
}

/// Stop a body that something other than Rapier has put somewhere else: see
/// [`TeleportWatch`]. Runs before Rapier takes over the new place.
pub(crate) fn stop_teleported_bodies(
    time: Res<Time>,
    mut watch: Local<TeleportWatch>,
    mut contexts: Query<&mut RapierRigidBodySet>,
    mut bodies: Query<(
        Entity,
        &RapierContextEntityLink,
        &RapierRigidBodyHandle,
        Option<&mut Velocity>,
    )>,
    transforms: TransformHelper,
) {
    let now = time.elapsed_secs();
    for (entity, context, body, velocity) in &mut bodies {
        let Ok(mut raw_bodies) = contexts.get_mut(context.0) else { continue };
        let Some(raw) = raw_bodies.bodies.get_mut(body.0).filter(|raw| raw.is_dynamic()) else { continue };
        let Ok(there) = transforms.compute_global_transform(entity) else { continue };
        let there = there.translation();
        if !watch.is_teleport(entity, raw.translation().distance(there), now) {
            continue;
        }
        // A velocity that differs from the body's own was set by a script for the new place.
        match velocity {
            Some(velocity) if velocity.linear != raw.linvel() || velocity.angular != raw.angvel() => {}
            Some(mut velocity) => *velocity = Velocity::zero(),
            None => {}
        }
        raw.set_linvel(Vec3::ZERO, true);
        raw.set_angvel(Vec3::ZERO, true);
    }
}

/// System that syncs the debug render toggle.
fn sync_debug_physics(
    debug_enabled: Res<DebugPhysicsEnabled>,
    mut debug_context: Option<ResMut<DebugRenderContext>>,
) {
    if debug_enabled.is_changed() {
        if let Some(ref mut ctx) = debug_context {
            ctx.enabled = debug_enabled.0;
        }
    }
}

/// Unified system managing the joint lifecycle.
/// Handles Edit→Play (attach), Play→Edit (detach).
fn manage_joint_lifecycle(
    engine_mode: Res<EngineMode>,
    mut commands: Commands,
    to_attach: Query<(Entity, &JointData), (Without<ImpulseJoint>,)>,
    to_detach: Query<Entity, With<ImpulseJoint>>,
    entity_id_query: Query<(Entity, &super::entity_id::EntityId)>,
    arrived: Query<(), Added<super::entity_id::EntityId>>,
    mut prev_mode: Local<Option<EngineMode>>,
) {
    let current = *engine_mode;
    let prev = *prev_mode;
    *prev_mode = Some(current);

    // Transition: Edit → Play — attach Rapier joints
    let entering_play = current == EngineMode::Play
        && prev.is_none_or(|p| p == EngineMode::Edit);
    if current == EngineMode::Play && (entering_play || !arrived.is_empty()) && !to_attach.is_empty() {
        let mut attached = 0usize;
        for (entity, joint_data) in to_attach.iter() {
            // Resolve connected entity ID to Bevy Entity
            let connected_entity = entity_id_query
                .iter()
                .find(|(_, eid)| eid.0 == joint_data.connected_entity_id)
                .map(|(e, _)| e);

            let Some(connected_entity) = connected_entity else {
                // Once, not in every frame that it stays missing.
                if entering_play {
                    tracing::warn!(
                        "Joint connected entity not found: {}",
                        joint_data.connected_entity_id
                    );
                }
                continue;
            };

            // Build the appropriate Rapier joint
            let anchor1 = Vec3::from(joint_data.anchor_self);
            let anchor2 = Vec3::from(joint_data.anchor_other);
            let axis = Vec3::from(joint_data.axis);

            let joint: TypedJoint = match &joint_data.joint_type {
                JointType::Fixed => {
                    FixedJointBuilder::new()
                        .local_anchor1(anchor1)
                        .local_anchor2(anchor2)
                        .build()
                        .into()
                }
                JointType::Revolute => {
                    let mut builder = RevoluteJointBuilder::new(axis)
                        .local_anchor1(anchor1)
                        .local_anchor2(anchor2);
                    if let Some(limits) = &joint_data.limits {
                        builder = builder.limits([limits.min, limits.max]);
                    }
                    if let Some(motor) = &joint_data.motor {
                        builder = builder
                            .motor_velocity(motor.target_velocity, 0.5)
                            .motor_max_force(motor.max_force);
                    }
                    builder.build().into()
                }
                JointType::Spherical => {
                    SphericalJointBuilder::new()
                        .local_anchor1(anchor1)
                        .local_anchor2(anchor2)
                        .build()
                        .into()
                }
                JointType::Prismatic => {
                    let mut builder = PrismaticJointBuilder::new(axis)
                        .local_anchor1(anchor1)
                        .local_anchor2(anchor2);
                    if let Some(limits) = &joint_data.limits {
                        builder = builder.limits([limits.min, limits.max]);
                    }
                    if let Some(motor) = &joint_data.motor {
                        builder = builder
                            .motor_velocity(motor.target_velocity, 0.5)
                            .motor_max_force(motor.max_force);
                    }
                    builder.build().into()
                }
                JointType::Rope => {
                    let max_distance = joint_data.limits.as_ref().map(|l| l.max).unwrap_or(1.0);
                    RopeJointBuilder::new(max_distance)
                        .local_anchor1(anchor1)
                        .local_anchor2(anchor2)
                        .build()
                        .into()
                }
                JointType::Spring => {
                    let rest_length = joint_data.limits.as_ref().map(|l| l.min).unwrap_or(1.0);
                    let stiffness = joint_data.motor.as_ref().map(|m| m.target_velocity).unwrap_or(1.0);
                    let damping = joint_data.motor.as_ref().map(|m| m.max_force).unwrap_or(0.1);
                    SpringJointBuilder::new(rest_length, stiffness, damping)
                        .local_anchor1(anchor1)
                        .local_anchor2(anchor2)
                        .build()
                        .into()
                }
            };

            commands.entity(entity).try_insert(ImpulseJoint::new(connected_entity, joint));
            attached += 1;
        }
        if attached > 0 {
            tracing::info!("Joints attached: {attached} joints");
        }
    }

    // Transition: Play/Paused → Edit (Stop) — remove all ImpulseJoint components
    let entering_edit = current == EngineMode::Edit
        && prev.is_some_and(|p| p != EngineMode::Edit);
    if entering_edit {
        for entity in to_detach.iter() {
            commands.entity(entity).remove::<ImpulseJoint>();
        }
        tracing::info!("Joints detached");
    }
}

// ---------------------------------------------------------------------------
// Plugin
// ---------------------------------------------------------------------------

/// Physics plugin that integrates bevy_rapier3d with the editor's mode system.
pub struct PhysicsPlugin;

/// Register the systems that follow a change of mode. All of them must see Stop, so
/// none may be in `PlaySystemSet`: joints were, and only the first Play had them (#10658).
///
/// Lives in its own function so a test can register the REAL configuration
/// against a bare `App` instead of restating it. Restating it would pin a copy
/// of the ordering rather than the ordering the engine actually runs, and the
/// `.chain()` below could then be deleted with every test still green — which
/// is the exact hole this exists to close (PF-1214).
///
/// `.chain()` is load-bearing, not cosmetic. It inserts an `ApplyDeferred`
/// between the two, which is what lets the character lifecycle's
/// `With<Collider>` filter see the collider `manage_physics_lifecycle` inserts
/// on the same Edit->Play frame — and it makes the character lifecycle's
/// `RigidBody`/`LockedAxes` inserts the ones that survive, which a kinematic
/// character requires.
pub(crate) fn add_lifecycle_systems(app: &mut App) {
    app.add_systems(
        Update,
        (
            manage_physics_lifecycle,
            super::character_controller::manage_character_controller_lifecycle,
            manage_joint_lifecycle,
        )
            .chain()
            .in_set(super::engine_mode::ModeFollowSet),
    );
}

impl Plugin for PhysicsPlugin {
    fn build(&self, app: &mut App) {
        app.add_plugins(RapierPhysicsPlugin::<NoUserData>::default())
            .add_plugins(RapierDebugRenderPlugin::default())
            .init_resource::<DebugPhysicsEnabled>()
            .add_systems(Update, sync_debug_physics);

        add_lifecycle_systems(app);
        super::character_controller::add_separation_system(app);
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::character_controller::CharacterMotionState;
    use crate::core::game_components::{
        CharacterControllerData, GameComponentData, GameComponents,
    };
    use serde_json::json;
    use std::collections::BTreeSet;

    /// The two physics enums get their `Default` from a `#[default]` variant
    /// attribute rather than a hand-written `impl`. That is terser but positional:
    /// moving the attribute to another variant silently changes what every
    /// `..Default::default()` in the codebase produces. Pin the values.
    #[test]
    fn enum_defaults_are_auto_and_dynamic() {
        assert_eq!(ColliderShape::default(), ColliderShape::Auto);
        assert_eq!(RigidBodyKind::default(), RigidBodyKind::Dynamic);
    }

    #[test]
    fn a_ground_does_not_fall_when_physics_is_ticked() {
        let body = |entity_type, scale| PhysicsData::for_object(Some(entity_type), scale).body_type;
        assert_eq!(body(EntityType::Plane, Vec3::ONE), RigidBodyKind::Fixed);
        assert_eq!(body(EntityType::Cube, Vec3::new(10.0, 1.0, 10.0)), RigidBodyKind::Fixed);
        assert_eq!(body(EntityType::Cube, Vec3::new(10.0, 0.2, 4.0)), RigidBodyKind::Fixed);
        // A crate, a plank, a tower, a big box and a model of unknown size are not a ground.
        assert_eq!(body(EntityType::Cube, Vec3::ONE), RigidBodyKind::Dynamic);
        assert_eq!(body(EntityType::Cube, Vec3::new(4.0, 0.1, 0.5)), RigidBodyKind::Dynamic);
        assert_eq!(body(EntityType::Cube, Vec3::new(3.0, 9.0, 3.0)), RigidBodyKind::Dynamic);
        assert_eq!(body(EntityType::Cube, Vec3::splat(10.0)), RigidBodyKind::Dynamic);
        assert_eq!(body(EntityType::GltfModel, Vec3::new(10.0, 1.0, 10.0)), RigidBodyKind::Dynamic);
        assert_eq!(PhysicsData::for_object(None, Vec3::ONE), PhysicsData::default());
    }

    /// A `PhysicsData` whose every field differs from `PhysicsData::default()`,
    /// so a test that accidentally resets a field cannot pass by coincidence.
    fn seeded() -> PhysicsData {
        PhysicsData {
            body_type: RigidBodyKind::Fixed,
            collider_shape: ColliderShape::Capsule,
            restitution: 0.77,
            friction: 0.11,
            density: 4.25,
            gravity_scale: 2.5,
            lock_translation_x: true,
            lock_translation_y: true,
            lock_translation_z: true,
            lock_rotation_x: true,
            lock_rotation_y: true,
            lock_rotation_z: true,
            is_sensor: true,
        }
    }

    #[test]
    fn seeded_fixture_differs_from_default_in_every_field() {
        // Guards the other tests: if this ever overlaps with the defaults, a
        // "field untouched" assertion could pass for the wrong reason.
        let s = seeded();
        let d = PhysicsData::default();
        assert_ne!(s.body_type, d.body_type);
        assert_ne!(s.collider_shape, d.collider_shape);
        assert_ne!(s.restitution, d.restitution);
        assert_ne!(s.friction, d.friction);
        assert_ne!(s.density, d.density);
        assert_ne!(s.gravity_scale, d.gravity_scale);
        assert_ne!(s.lock_translation_x, d.lock_translation_x);
        assert_ne!(s.lock_translation_y, d.lock_translation_y);
        assert_ne!(s.lock_translation_z, d.lock_translation_z);
        assert_ne!(s.lock_rotation_x, d.lock_rotation_x);
        assert_ne!(s.lock_rotation_y, d.lock_rotation_y);
        assert_ne!(s.lock_rotation_z, d.lock_rotation_z);
        assert_ne!(s.is_sensor, d.is_sensor);
    }

    // === 1. Empty patch is a no-op ===

    #[test]
    fn empty_patch_leaves_every_field_untouched() {
        let mut target = seeded();
        PhysicsPatch::default().apply_to(&mut target);
        assert_eq!(target, seeded());
    }

    #[test]
    fn empty_json_object_deserializes_to_an_all_none_patch() {
        let patch: PhysicsPatch = serde_json::from_value(json!({})).expect("empty object must parse");
        let mut target = seeded();
        patch.apply_to(&mut target);
        assert_eq!(target, seeded());
    }

    // === 2. Single-field patches touch exactly one field ===

    #[test]
    fn single_field_patch_changes_only_that_field() {
        // gravityScale is the field `applyPhysicsProfile` actually sends.
        let mut target = seeded();
        let patch = PhysicsPatch {
            gravity_scale: Some(0.25),
            ..Default::default()
        };
        patch.apply_to(&mut target);

        let mut expected = seeded();
        expected.gravity_scale = 0.25;
        assert_eq!(target, expected);
    }

    #[test]
    fn single_field_patch_never_resets_body_type_to_default() {
        // The regression that made a web-side "fill in the other 12 from
        // defaults" workaround unacceptable: a Fixed platform must stay Fixed.
        let mut target = seeded();
        assert_eq!(target.body_type, RigidBodyKind::Fixed);
        PhysicsPatch { friction: Some(0.9), ..Default::default() }.apply_to(&mut target);
        assert_eq!(target.body_type, RigidBodyKind::Fixed);
        assert_ne!(target.body_type, PhysicsData::default().body_type);
    }

    #[test]
    fn every_single_field_patch_changes_exactly_its_own_field() {
        // One case per field — a patch that writes the DEFAULT value over the
        // seeded value, so an accidental cross-field write is visible.
        let d = PhysicsData::default();

        macro_rules! case {
            ($field:ident, $patch:expr) => {{
                let mut target = seeded();
                let patch: PhysicsPatch = $patch;
                patch.apply_to(&mut target);
                let mut expected = seeded();
                expected.$field = d.$field.clone();
                assert_eq!(
                    target,
                    expected,
                    concat!("patching ", stringify!($field), " changed another field")
                );
            }};
        }

        case!(body_type, PhysicsPatch { body_type: Some(d.body_type.clone()), ..Default::default() });
        case!(collider_shape, PhysicsPatch { collider_shape: Some(d.collider_shape.clone()), ..Default::default() });
        case!(restitution, PhysicsPatch { restitution: Some(d.restitution), ..Default::default() });
        case!(friction, PhysicsPatch { friction: Some(d.friction), ..Default::default() });
        case!(density, PhysicsPatch { density: Some(d.density), ..Default::default() });
        case!(gravity_scale, PhysicsPatch { gravity_scale: Some(d.gravity_scale), ..Default::default() });
        case!(lock_translation_x, PhysicsPatch { lock_translation_x: Some(d.lock_translation_x), ..Default::default() });
        case!(lock_translation_y, PhysicsPatch { lock_translation_y: Some(d.lock_translation_y), ..Default::default() });
        case!(lock_translation_z, PhysicsPatch { lock_translation_z: Some(d.lock_translation_z), ..Default::default() });
        case!(lock_rotation_x, PhysicsPatch { lock_rotation_x: Some(d.lock_rotation_x), ..Default::default() });
        case!(lock_rotation_y, PhysicsPatch { lock_rotation_y: Some(d.lock_rotation_y), ..Default::default() });
        case!(lock_rotation_z, PhysicsPatch { lock_rotation_z: Some(d.lock_rotation_z), ..Default::default() });
        case!(is_sensor, PhysicsPatch { is_sensor: Some(d.is_sensor), ..Default::default() });
    }

    // === 3. A full 13-field patch still sets all 13 (existing-caller guarantee) ===

    #[test]
    fn full_patch_sets_all_thirteen_fields() {
        let mut target = PhysicsData::default();
        let s = seeded();
        let patch = PhysicsPatch {
            body_type: Some(s.body_type.clone()),
            collider_shape: Some(s.collider_shape.clone()),
            restitution: Some(s.restitution),
            friction: Some(s.friction),
            density: Some(s.density),
            gravity_scale: Some(s.gravity_scale),
            lock_translation_x: Some(s.lock_translation_x),
            lock_translation_y: Some(s.lock_translation_y),
            lock_translation_z: Some(s.lock_translation_z),
            lock_rotation_x: Some(s.lock_rotation_x),
            lock_rotation_y: Some(s.lock_rotation_y),
            lock_rotation_z: Some(s.lock_rotation_z),
            is_sensor: Some(s.is_sensor),
        };
        patch.apply_to(&mut target);
        assert_eq!(target, seeded());
    }

    #[test]
    fn full_camel_case_json_payload_sets_all_thirteen_fields() {
        // The wire shape every pre-existing caller sends — must be unaffected.
        let patch: PhysicsPatch = serde_json::from_value(json!({
            "bodyType": "fixed",
            "colliderShape": "capsule",
            "restitution": 0.77,
            "friction": 0.11,
            "density": 4.25,
            "gravityScale": 2.5,
            "lockTranslationX": true,
            "lockTranslationY": true,
            "lockTranslationZ": true,
            "lockRotationX": true,
            "lockRotationY": true,
            "lockRotationZ": true,
            "isSensor": true
        }))
        .expect("full camelCase payload must parse");

        let mut target = PhysicsData::default();
        patch.apply_to(&mut target);
        assert_eq!(target, seeded());
    }

    // === 4. Partial camelCase JSON — the case that used to be a hard error ===

    #[test]
    fn partial_camel_case_json_yields_some_for_exactly_those_fields() {
        let patch: PhysicsPatch =
            serde_json::from_value(json!({ "gravityScale": 0.5, "friction": 0.9 }))
                .expect("partial payload must parse (this used to be a hard error)");

        assert_eq!(patch.gravity_scale, Some(0.5));
        assert_eq!(patch.friction, Some(0.9));

        assert!(patch.body_type.is_none());
        assert!(patch.collider_shape.is_none());
        assert!(patch.restitution.is_none());
        assert!(patch.density.is_none());
        assert!(patch.lock_translation_x.is_none());
        assert!(patch.lock_translation_y.is_none());
        assert!(patch.lock_translation_z.is_none());
        assert!(patch.lock_rotation_x.is_none());
        assert!(patch.lock_rotation_y.is_none());
        assert!(patch.lock_rotation_z.is_none());
        assert!(patch.is_sensor.is_none());
    }

    #[test]
    fn applying_the_physics_feel_profile_shape_preserves_the_other_ten_fields() {
        // Exactly what `applyPhysicsProfile` sends: gravityScale + friction + restitution.
        let patch: PhysicsPatch = serde_json::from_value(json!({
            "gravityScale": 0.5,
            "friction": 0.9,
            "restitution": 0.2
        }))
        .expect("physics-feel payload must parse");

        let mut target = seeded();
        patch.apply_to(&mut target);

        let mut expected = seeded();
        expected.gravity_scale = 0.5;
        expected.friction = 0.9;
        expected.restitution = 0.2;
        assert_eq!(target, expected);
    }

    // === 5. Enum fields round-trip through their snake_case serde form ===

    #[test]
    fn body_type_round_trips_through_snake_case() {
        for (wire, expected) in [
            ("dynamic", RigidBodyKind::Dynamic),
            ("fixed", RigidBodyKind::Fixed),
            ("kinematic_position", RigidBodyKind::KinematicPosition),
            ("kinematic_velocity", RigidBodyKind::KinematicVelocity),
        ] {
            let patch: PhysicsPatch = serde_json::from_value(json!({ "bodyType": wire }))
                .unwrap_or_else(|e| panic!("bodyType {wire} must parse: {e}"));
            assert_eq!(patch.body_type, Some(expected.clone()), "bodyType {wire}");

            let mut target = seeded();
            patch.apply_to(&mut target);
            assert_eq!(target.body_type, expected);

            // Serializing PhysicsData must emit the same wire token back.
            assert_eq!(
                serde_json::to_value(&target).expect("PhysicsData serializes")["bodyType"],
                json!(wire)
            );
        }
    }

    #[test]
    fn collider_shape_round_trips_through_snake_case() {
        for (wire, expected) in [
            ("cuboid", ColliderShape::Cuboid),
            ("ball", ColliderShape::Ball),
            ("cylinder", ColliderShape::Cylinder),
            ("capsule", ColliderShape::Capsule),
            ("auto", ColliderShape::Auto),
        ] {
            let patch: PhysicsPatch = serde_json::from_value(json!({ "colliderShape": wire }))
                .unwrap_or_else(|e| panic!("colliderShape {wire} must parse: {e}"));
            assert_eq!(patch.collider_shape, Some(expected.clone()), "colliderShape {wire}");

            let mut target = seeded();
            patch.apply_to(&mut target);
            assert_eq!(target.collider_shape, expected);

            assert_eq!(
                serde_json::to_value(&target).expect("PhysicsData serializes")["colliderShape"],
                json!(wire)
            );
        }
    }

    #[test]
    fn unknown_enum_token_is_still_rejected() {
        // All-Option fields relax MISSING keys, not INVALID values.
        let err = serde_json::from_value::<PhysicsPatch>(json!({ "bodyType": "not_a_body_type" }));
        assert!(err.is_err(), "an unknown bodyType token must not silently parse");
    }

    #[test]
    fn wrong_typed_value_is_still_rejected() {
        let err = serde_json::from_value::<PhysicsPatch>(json!({ "friction": "slippery" }));
        assert!(err.is_err(), "a non-numeric friction must not silently parse");
    }

    #[test]
    fn explicit_null_is_treated_as_absent() {
        // `Option<T>` accepts JSON null as None; that must mean "leave alone",
        // never "reset to default".
        let patch: PhysicsPatch = serde_json::from_value(json!({ "friction": null }))
            .expect("explicit null must parse");
        assert!(patch.friction.is_none());

        let mut target = seeded();
        patch.apply_to(&mut target);
        assert_eq!(target, seeded());
    }

    #[test]
    fn unknown_key_is_ignored_and_other_fields_still_apply() {
        // The all-Option design is justified by callers going through a typed
        // wrapper; the engine's half of that contract is that an unknown key is
        // absorbed (never an error, never a write). `deny_unknown_fields` is not
        // available here — it is incompatible with the `#[serde(flatten)]` the
        // `update_physics` payload uses — so pin the accepted behaviour: a typo'd
        // key writes NOTHING, and the correctly-spelled siblings in the SAME
        // payload still apply.
        let patch: PhysicsPatch = serde_json::from_value(json!({
            "gravtiyScale": 99.0,   // typo — must be ignored, not applied
            "totallyUnknownKey": { "nested": [1, 2, 3] },
            "friction": 0.9
        }))
        .expect("an unknown key must be ignored, not rejected");

        assert!(patch.gravity_scale.is_none(), "a typo'd key must not populate its intended field");
        assert_eq!(patch.friction, Some(0.9));

        let mut target = seeded();
        patch.apply_recording(&mut target);

        let mut expected = seeded();
        expected.friction = 0.9;
        assert_eq!(target, expected, "the unknown key must write nothing");
    }

    // === 6. PhysicsData / PhysicsPatch field-set drift ===

    #[test]
    fn physics_data_and_patch_expose_the_same_field_set() {
        // PhysicsPatch is a shadow struct of PhysicsData, and nothing in the type
        // system ties the two field lists together. Adding `angular_damping` to
        // PhysicsData without mirroring it here would make the field permanently
        // unsettable through the partial-update path — the exact class of bug
        // PF-1118 fixed, one level down. Enumerate the keys serde emits rather
        // than hand-listing them, so a 14th field cannot slip past.
        let data = serde_json::to_value(PhysicsData::default())
            .expect("PhysicsData serializes");
        let patch = serde_json::to_value(PhysicsPatch::default())
            .expect("PhysicsPatch serializes");

        let data_keys: BTreeSet<String> = data
            .as_object()
            .expect("PhysicsData serializes to an object")
            .keys()
            .cloned()
            .collect();
        let patch_keys: BTreeSet<String> = patch
            .as_object()
            .expect("PhysicsPatch serializes to an object")
            .keys()
            .cloned()
            .collect();

        assert_eq!(
            data_keys, patch_keys,
            "PhysicsData and PhysicsPatch field sets have drifted — every PhysicsData \
             field needs a matching Option<_> on PhysicsPatch (and vice versa)"
        );
    }

    // === 7. apply_recording — the ordered sequence the wasm-only bridge relies on ===

    #[test]
    fn apply_recording_returns_the_pre_merge_value_as_old() {
        // If the snapshot were taken AFTER the merge, old would equal new and
        // every undo would silently restore nothing.
        let mut target = seeded();
        let (old, new) = PhysicsPatch { friction: Some(0.9), ..Default::default() }
            .apply_recording(&mut target);

        assert_eq!(old, seeded(), "old must be the value from BEFORE the merge");
        assert_ne!(old, new, "a non-identity patch must produce old != new");
        assert_eq!(old.friction, seeded().friction);
        assert_eq!(new.friction, 0.9);
    }

    #[test]
    fn apply_recording_returns_the_merged_value_as_new() {
        // `new` is what history stores as the redo side and what the JS event
        // carries — it must be the MERGED struct, not the patch's subset.
        let mut target = seeded();
        let (_, new) = PhysicsPatch { friction: Some(0.9), ..Default::default() }
            .apply_recording(&mut target);

        assert_eq!(new, target, "new must equal the merged target");

        let mut expected = seeded();
        expected.friction = 0.9;
        assert_eq!(new, expected, "new must carry the other twelve fields too");
    }

    #[test]
    fn apply_recording_yields_old_equal_to_new_for_an_identity_patch() {
        // The signal callers gate history + emit on. An all-None patch, and a
        // patch that re-sends values already in place, are both no-ops.
        let mut target = seeded();
        let (old, new) = PhysicsPatch::default().apply_recording(&mut target);
        assert_eq!(old, new, "an all-None patch must be reported as a no-op");
        assert_eq!(target, seeded());

        let mut target = seeded();
        let (old, new) = PhysicsPatch {
            friction: Some(seeded().friction),
            body_type: Some(seeded().body_type),
            ..Default::default()
        }
        .apply_recording(&mut target);
        assert_eq!(old, new, "re-sending the current values must be reported as a no-op");
        assert_eq!(target, seeded());
    }

    // -----------------------------------------------------------------------
    // Lifecycle ordering (PF-1214)
    // -----------------------------------------------------------------------

    /// A 3D character exactly as the pipeline builds one: physics enabled, but
    /// no Rapier components yet — those are what the Edit->Play transition
    /// attaches.
    fn character_awaiting_physics(world: &mut World) -> Entity {
        let mut gc = GameComponents::default();
        gc.components.push(GameComponentData::CharacterController(
            CharacterControllerData::default(),
        ));
        world.insert_resource(EngineMode::Play);
        world.spawn((gc, PhysicsData::default(), PhysicsEnabled, Transform::default())).id()
    }

    /// The `.chain()` in `PhysicsPlugin` is load-bearing, and nothing else
    /// proves it: every lifecycle test in `character_controller.rs` runs that
    /// system ALONE against a hand-spawned collider, so the dependency is never
    /// exercised there.
    ///
    /// Two things ride on the edge, both asserted here:
    ///
    /// * `manage_character_controller_lifecycle` filters on `With<Collider>`,
    ///   and the collider is a DEFERRED insert from this system. `.chain()` is
    ///   what puts the `ApplyDeferred` between them; without it the character
    ///   system sees an entity with no collider on the Edit->Play frame and the
    ///   player never gains a controller at all.
    /// * Both systems insert `RigidBody` and `LockedAxes`. A character must end
    ///   up `KinematicPositionBased` and rotation-locked — a dynamic body would
    ///   be simulated and fight the controller for the transform — so running
    ///   second is what makes those values the ones that survive.
    ///
    /// Verify by mutation: replacing `.chain()` with a plain tuple, or
    /// reversing the two entries, must turn this red.
    #[test]
    fn the_character_lifecycle_sees_the_collider_the_physics_lifecycle_inserts() {
        let mut app = App::new();
        let entity = character_awaiting_physics(app.world_mut());
        // The REAL registration, not a restatement of it — deleting the
        // `.chain()` in `add_lifecycle_systems` is what must turn this red.
        add_lifecycle_systems(&mut app);
        app.update();
        let world = app.world();

        assert!(
            world.get::<Collider>(entity).is_some(),
            "the physics lifecycle must have attached a collider"
        );
        assert!(
            world.get::<KinematicCharacterController>(entity).is_some(),
            "the character lifecycle must see that collider on the SAME frame"
        );
        assert!(
            world.get::<CharacterMotionState>(entity).is_some(),
            "motion state is attached alongside the controller"
        );
        assert!(
            matches!(world.get::<RigidBody>(entity), Some(RigidBody::KinematicPositionBased)),
            "the character's kinematic body must win over the physics default, got {:?}",
            world.get::<RigidBody>(entity)
        );
        assert_eq!(
            world.get::<LockedAxes>(entity).copied(),
            Some(LockedAxes::ROTATION_LOCKED),
            "the character's rotation lock must win over the physics default"
        );
        // The physics lifecycle inserts `ActiveEvents::COLLISION_EVENTS`, but a
        // kinematic body still reports nothing against static or kinematic
        // geometry unless the collision PAIRS are widened too. Both halves have
        // to survive the same frame, which is only observable here where both
        // lifecycles actually run.
        assert!(
            world.get::<ActiveEvents>(entity).is_some(),
            "the physics lifecycle must have enabled collision events"
        );
        let types = world
            .get::<ActiveCollisionTypes>(entity)
            .copied()
            .expect("the character lifecycle must widen the collision pairs");
        assert!(types.contains(ActiveCollisionTypes::KINEMATIC_STATIC));
        assert!(types.contains(ActiveCollisionTypes::KINEMATIC_KINEMATIC));
    }

    #[test]
    fn a_joint_waits_for_an_object_that_arrives_after_play_started() {
        let mut app = App::new();
        app.insert_resource(EngineMode::Play).add_systems(Update, manage_joint_lifecycle);
        let door = app
            .world_mut()
            .spawn(JointData {
                joint_type: JointType::Fixed,
                connected_entity_id: "frame".into(),
                anchor_self: [0.0; 3],
                anchor_other: [0.0; 3],
                axis: [0.0, 1.0, 0.0],
                limits: None,
                motor: None,
            })
            .id();
        app.update();
        app.update();
        assert!(app.world().get::<ImpulseJoint>(door).is_none());
        app.world_mut().spawn(crate::core::entity_id::EntityId("frame".into()));
        app.update();
        assert!(app.world().get::<ImpulseJoint>(door).is_some());
    }

    /// The control for the test above: with the edge removed the character
    /// system runs against an entity whose collider insert has not been flushed
    /// yet, so it attaches nothing. Written as an explicit assertion rather
    /// than left to a mutation run, because "no ordering edge" is the state a
    /// future refactor drifts back into by accident.
    #[test]
    fn without_the_ordering_edge_the_character_lifecycle_misses_the_collider() {
        let mut app = App::new();
        let entity = character_awaiting_physics(app.world_mut());
        // Deliberately NOT `.chain()`ed — this is the shape the fix replaced.
        app.add_systems(
            Update,
            (
                manage_physics_lifecycle,
                super::super::character_controller::manage_character_controller_lifecycle,
            ),
        );
        app.update();
        let world = app.world();

        assert!(
            world.get::<Collider>(entity).is_some(),
            "the collider still lands, just too late to be seen this frame"
        );
        assert!(
            world.get::<KinematicCharacterController>(entity).is_none(),
            "unchained, the character lifecycle cannot have seen the collider"
        );
    }
}
