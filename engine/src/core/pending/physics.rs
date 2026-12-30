//! Physics 3D and 2D pending commands.

use super::PendingCommands;
use crate::core::physics::{JointData, JointLimits, JointMotor, JointType, PhysicsPatch};
use crate::core::physics_2d::{Physics2dPatch, PhysicsJoint2d};

// === 3D Physics Request Structs ===

/// A partial physics update: only the fields the caller actually sent.
/// The drain site merges it into the entity's live `PhysicsData`.
#[derive(Debug, Clone)]
pub struct PhysicsUpdate {
    pub entity_id: String,
    pub patch: PhysicsPatch,
}

#[derive(Debug, Clone)]
pub struct PhysicsToggle {
    pub entity_id: String,
    pub enabled: bool,
}

/// Request to change the physics debug rendering state.
/// `enabled = None` means toggle the current state.
/// `enabled = Some(true/false)` sets the state explicitly.
#[derive(Debug, Clone)]
pub struct DebugPhysicsToggle {
    pub enabled: Option<bool>,
}

#[derive(Debug, Clone)]
pub struct CreateJointRequest {
    pub entity_id: String,
    pub joint_data: JointData,
}

#[derive(Debug, Clone)]
pub struct UpdateJointRequest {
    pub entity_id: String,
    pub joint_type: Option<JointType>,
    pub connected_entity_id: Option<String>,
    pub anchor_self: Option<[f32; 3]>,
    pub anchor_other: Option<[f32; 3]>,
    pub axis: Option<[f32; 3]>,
    pub limits: Option<Option<JointLimits>>,
    pub motor: Option<Option<JointMotor>>,
}

#[derive(Debug, Clone)]
pub struct RemoveJointRequest {
    pub entity_id: String,
}

/// One queue for all kinds, so that the last one sent counts (#10832).
#[derive(Debug, Clone)]
pub enum JointChange {
    Create(CreateJointRequest),
    Update(UpdateJointRequest),
    Remove(RemoveJointRequest),
}

#[derive(Debug, Clone)]
pub struct ForceApplication {
    pub entity_id: String,
    pub force: [f32; 3],
    pub torque: [f32; 3],
    pub is_impulse: bool,
}

#[derive(Debug, Clone)]
pub struct RaycastRequest {
    pub request_id: String,
    pub origin: [f32; 3],
    pub direction: [f32; 3],
    pub max_distance: f32,
}

// === 2D Physics Request Structs ===

/// A queued change to an entity's 2D physics.
///
/// Carries a `Physics2dPatch` rather than a whole `Physics2dData` so a command
/// that means "change the collider shape" cannot also reset the thirteen fields
/// it never mentioned (PF-1167). `set_physics2d` keeps its full-replace meaning
/// by queueing `Physics2dPatch::full(..)`.
#[derive(Debug, Clone)]
pub struct Physics2dUpdate {
    pub entity_id: String,
    pub patch: Physics2dPatch,
}

#[derive(Debug, Clone)]
pub struct Physics2dToggle {
    pub entity_id: String,
    pub enabled: bool,
}

#[derive(Debug, Clone)]
pub struct CreateJoint2dRequest {
    pub entity_id: String,
    pub joint_data: PhysicsJoint2d,
}

#[derive(Debug, Clone)]
pub struct UpdateJoint2dRequest {
    pub entity_id: String,
    pub joint_data: PhysicsJoint2d,
}

#[derive(Debug, Clone)]
pub struct RemoveJoint2dRequest {
    pub entity_id: String,
}

/// One queue for all kinds, so that the last one sent counts (#10832).
#[derive(Debug, Clone)]
pub enum Joint2dChange {
    Create(CreateJoint2dRequest),
    Update(UpdateJoint2dRequest),
    Remove(RemoveJoint2dRequest),
}

#[derive(Debug, Clone)]
pub struct ForceApplication2d {
    pub entity_id: String,
    pub force_x: f32,
    pub force_y: f32,
}

#[derive(Debug, Clone)]
pub struct ImpulseApplication2d {
    pub entity_id: String,
    pub impulse_x: f32,
    pub impulse_y: f32,
}

/// A partial write of a 2D body's linear velocity.
///
/// BOTH AXES ARE OPTIONAL, AND THAT IS THE POINT. A platformer controller sets
/// horizontal speed every frame and must leave the vertical component alone, or
/// it cancels gravity and the jump it just applied. Expressing that as a
/// read-modify-write from a script needs the CURRENT velocity, which the browser
/// does not have (the mirror it reads is populated with an empty map), and would
/// be a frame stale even if it did. So the partial update is expressed on the
/// wire and applied against the live component here.
#[derive(Debug, Clone)]
pub struct LinearVelocity2dSet {
    pub entity_id: String,
    /// New horizontal velocity, or `None` to leave it as it is.
    pub x: Option<f32>,
    /// New vertical velocity, or `None` to leave it as it is.
    pub y: Option<f32>,
}

/// A write of a 2D body's angular velocity, in radians per second.
#[derive(Debug, Clone)]
pub struct AngularVelocity2dSet {
    pub entity_id: String,
    pub omega: f32,
}

#[derive(Debug, Clone)]
pub struct Raycast2dRequest {
    pub origin_x: f32,
    pub origin_y: f32,
    pub dir_x: f32,
    pub dir_y: f32,
    pub max_distance: f32,
    /// Entity whose collider the ray must ignore, by `EntityId`.
    ///
    /// `cast_ray` is called with `solid: true` and no filter, so a ray starting
    /// INSIDE a collider reports that collider at `toi = 0`. A ground check
    /// starts at the caster's own centre, so without this it can only ever
    /// answer "you are standing on yourself" and never sees the ground.
    pub exclude_entity_id: Option<String>,
}

#[derive(Debug, Clone)]
pub struct Gravity2dUpdate {
    pub gravity_x: f32,
    pub gravity_y: f32,
}

#[derive(Debug, Clone)]
pub struct DebugPhysics2dToggle {
    pub enabled: bool,
}

// === Queue Methods ===

impl PendingCommands {
    pub fn queue_physics_update(&mut self, update: PhysicsUpdate) {
        self.physics_updates.push(update);
    }

    pub fn queue_physics_toggle(&mut self, toggle: PhysicsToggle) {
        self.physics_toggles.push(toggle);
    }

    pub fn queue_debug_physics_toggle(&mut self, toggle: DebugPhysicsToggle) {
        self.debug_physics_toggles.push(toggle);
    }

    pub fn queue_create_joint(&mut self, request: CreateJointRequest) {
        self.joint_changes.push(JointChange::Create(request));
    }

    pub fn queue_update_joint(&mut self, request: UpdateJointRequest) {
        self.joint_changes.push(JointChange::Update(request));
    }

    pub fn queue_remove_joint(&mut self, request: RemoveJointRequest) {
        self.joint_changes.push(JointChange::Remove(request));
    }

    pub fn queue_force_application(&mut self, application: ForceApplication) {
        self.force_applications.push(application);
    }

    pub fn queue_raycast(&mut self, request: RaycastRequest) {
        self.raycast_requests.push(request);
    }

    pub fn queue_physics2d_update(&mut self, update: Physics2dUpdate) {
        self.physics2d_updates.push(update);
    }

    pub fn queue_physics2d_toggle(&mut self, toggle: Physics2dToggle) {
        self.physics2d_toggles.push(toggle);
    }

    pub fn queue_create_joint2d(&mut self, request: CreateJoint2dRequest) {
        self.joint2d_changes.push(Joint2dChange::Create(request));
    }

    pub fn queue_update_joint2d(&mut self, request: UpdateJoint2dRequest) {
        self.joint2d_changes.push(Joint2dChange::Update(request));
    }

    pub fn queue_remove_joint2d(&mut self, request: RemoveJoint2dRequest) {
        self.joint2d_changes.push(Joint2dChange::Remove(request));
    }

    pub fn queue_force_application2d(&mut self, application: ForceApplication2d) {
        self.force_applications2d.push(application);
    }

    pub fn queue_impulse_application2d(&mut self, application: ImpulseApplication2d) {
        self.impulse_applications2d.push(application);
    }

    pub fn queue_linear_velocity2d_set(&mut self, request: LinearVelocity2dSet) {
        self.linear_velocity2d_sets.push(request);
    }

    pub fn queue_angular_velocity2d_set(&mut self, request: AngularVelocity2dSet) {
        self.angular_velocity2d_sets.push(request);
    }

    pub fn queue_raycast2d(&mut self, request: Raycast2dRequest) {
        self.raycast2d_requests.push(request);
    }

    pub fn queue_gravity2d_update(&mut self, update: Gravity2dUpdate) {
        self.gravity2d_updates.push(update);
    }

    pub fn queue_debug_physics2d_toggle(&mut self, toggle: DebugPhysics2dToggle) {
        self.debug_physics2d_toggles.push(toggle);
    }
}

// === Bridge Functions ===

pub fn queue_physics_update_from_bridge(update: PhysicsUpdate) -> bool {
    super::with_pending(|pc| pc.queue_physics_update(update)).is_some()
}

pub fn queue_physics_toggle_from_bridge(toggle: PhysicsToggle) -> bool {
    super::with_pending(|pc| pc.queue_physics_toggle(toggle)).is_some()
}

pub fn queue_debug_physics_toggle_from_bridge(toggle: DebugPhysicsToggle) -> bool {
    super::with_pending(|pc| pc.queue_debug_physics_toggle(toggle)).is_some()
}

pub fn queue_create_joint_from_bridge(request: CreateJointRequest) -> bool {
    super::with_pending(|pc| pc.queue_create_joint(request)).is_some()
}

pub fn queue_update_joint_from_bridge(request: UpdateJointRequest) -> bool {
    super::with_pending(|pc| pc.queue_update_joint(request)).is_some()
}

pub fn queue_remove_joint_from_bridge(request: RemoveJointRequest) -> bool {
    super::with_pending(|pc| pc.queue_remove_joint(request)).is_some()
}

pub fn queue_force_application_from_bridge(application: ForceApplication) -> bool {
    super::with_pending(|pc| pc.queue_force_application(application)).is_some()
}

pub fn queue_raycast_from_bridge(request: RaycastRequest) -> bool {
    super::with_pending(|pc| pc.queue_raycast(request)).is_some()
}

pub fn queue_physics2d_update_from_bridge(update: Physics2dUpdate) -> bool {
    super::with_pending(|pc| pc.queue_physics2d_update(update)).is_some()
}

pub fn queue_physics2d_toggle_from_bridge(toggle: Physics2dToggle) -> bool {
    super::with_pending(|pc| pc.queue_physics2d_toggle(toggle)).is_some()
}

pub fn queue_create_joint2d_from_bridge(request: CreateJoint2dRequest) -> bool {
    super::with_pending(|pc| pc.queue_create_joint2d(request)).is_some()
}

pub fn queue_update_joint2d_from_bridge(request: UpdateJoint2dRequest) -> bool {
    super::with_pending(|pc| pc.queue_update_joint2d(request)).is_some()
}

pub fn queue_remove_joint2d_from_bridge(request: RemoveJoint2dRequest) -> bool {
    super::with_pending(|pc| pc.queue_remove_joint2d(request)).is_some()
}

pub fn queue_force_application2d_from_bridge(application: ForceApplication2d) -> bool {
    super::with_pending(|pc| pc.queue_force_application2d(application)).is_some()
}

pub fn queue_impulse_application2d_from_bridge(application: ImpulseApplication2d) -> bool {
    super::with_pending(|pc| pc.queue_impulse_application2d(application)).is_some()
}

pub fn queue_linear_velocity2d_set_from_bridge(request: LinearVelocity2dSet) -> bool {
    super::with_pending(|pc| pc.queue_linear_velocity2d_set(request)).is_some()
}

pub fn queue_angular_velocity2d_set_from_bridge(request: AngularVelocity2dSet) -> bool {
    super::with_pending(|pc| pc.queue_angular_velocity2d_set(request)).is_some()
}

pub fn queue_raycast2d_from_bridge(request: Raycast2dRequest) -> bool {
    super::with_pending(|pc| pc.queue_raycast2d(request)).is_some()
}

pub fn queue_gravity2d_update_from_bridge(update: Gravity2dUpdate) -> bool {
    super::with_pending(|pc| pc.queue_gravity2d_update(update)).is_some()
}

pub fn queue_debug_physics2d_toggle_from_bridge(toggle: DebugPhysics2dToggle) -> bool {
    super::with_pending(|pc| pc.queue_debug_physics2d_toggle(toggle)).is_some()
}
