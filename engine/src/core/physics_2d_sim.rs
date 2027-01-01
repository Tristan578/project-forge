//! 2D Physics simulation using bevy_rapier2d.
//!
//! Manages 2D physics lifecycle: configuration in Edit mode, simulation in Play mode.
//! `Physics2dData` stores persistent config; Rapier 2D components are attached/detached
//! on Play/Stop transitions.
//!
//! Architecture mirrors `physics.rs` (3D) for consistency.

use bevy::prelude::*;
use bevy_rapier2d::prelude::*;

use super::component_resync::ComponentResync;
use super::engine_mode::{ComponentResyncSet, EngineMode, ModeFollowSet, ModeRestoreSet};
use super::entity_id::EntityId;
use super::pending_commands::PendingCommands;
use super::physics_2d::{BodyType2d, ColliderShape2d, JointType2d, Physics2dData, Physics2dEnabled, PhysicsJoint2d};

// ---------------------------------------------------------------------------
// Resource: 2D Gravity (configurable from bridge)
// ---------------------------------------------------------------------------

/// Resource holding the desired 2D gravity vector.
/// Updated by bridge `apply_gravity2d_updates` system.
#[derive(Resource, Debug, Clone)]
pub struct Gravity2d {
    pub x: f32,
    pub y: f32,
}

impl Default for Gravity2d {
    fn default() -> Self {
        Self { x: 0.0, y: -9.81 }
    }
}

/// Resource controlling 2D debug physics wireframe rendering.
#[derive(Resource, Debug, Clone)]
pub struct DebugPhysics2dEnabled(pub bool);

impl Default for DebugPhysics2dEnabled {
    fn default() -> Self {
        Self(false)
    }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/// Convert our BodyType2d to Rapier's RigidBody component.
fn to_rapier_body_2d(kind: &BodyType2d) -> RigidBody {
    match kind {
        BodyType2d::Dynamic => RigidBody::Dynamic,
        BodyType2d::Static => RigidBody::Fixed,
        BodyType2d::Kinematic => RigidBody::KinematicPositionBased,
    }
}

/// Create a Rapier 2D Collider based on shape and Physics2dData dimensions.
pub fn make_collider_2d(data: &Physics2dData) -> Collider {
    match data.collider_shape {
        ColliderShape2d::Box | ColliderShape2d::Auto => {
            Collider::cuboid(data.size[0] * 0.5, data.size[1] * 0.5)
        }
        ColliderShape2d::Circle => {
            Collider::ball(data.radius)
        }
        ColliderShape2d::Capsule => {
            // Capsule along Y axis: half_height from size[1], radius from radius field
            let half_height = (data.size[1] * 0.5 - data.radius).max(0.0);
            Collider::capsule_y(half_height, data.radius)
        }
        ColliderShape2d::ConvexPolygon => {
            // Build convex hull from vertices
            if data.vertices.len() >= 3 {
                let points: Vec<Vect> = data.vertices
                    .iter()
                    .map(|v| Vect::new(v[0], v[1]))
                    .collect();
                Collider::convex_hull(&points)
                    .unwrap_or_else(|| Collider::cuboid(data.size[0] * 0.5, data.size[1] * 0.5))
            } else {
                // Fallback to box if not enough vertices
                Collider::cuboid(data.size[0] * 0.5, data.size[1] * 0.5)
            }
        }
        ColliderShape2d::Edge => {
            // Edge collider: horizontal line segment based on size[0]
            let half_x = data.size[0] * 0.5;
            Collider::segment(Vect::new(-half_x, 0.0), Vect::new(half_x, 0.0))
        }
    }
}

// ---------------------------------------------------------------------------
// Lifecycle systems
// ---------------------------------------------------------------------------

/// Unified system managing the 2D physics simulation lifecycle.
/// Handles Edit->Play (attach), Play->Edit (detach), and Paused states.
fn manage_physics2d_lifecycle(
    engine_mode: Res<EngineMode>,
    mut commands: Commands,
    to_attach: Query<(Entity, &Physics2dData, &Transform), (With<Physics2dEnabled>, Without<RigidBody>)>,
    // Not only those that are enabled now: a script can have disabled one.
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

    // Transition: Edit -> Play -- attach Rapier 2D components
    let entering_play = current == EngineMode::Play
        && prev.map_or(true, |p| p == EngineMode::Edit);
    if entering_play {
        for (entity, physics_data, _transform) in to_attach.iter() {
            let collider = make_collider_2d(physics_data);
            let rigid_body = to_rapier_body_2d(&physics_data.body_type);

            let mut locked_axes = LockedAxes::empty();
            if physics_data.lock_rotation {
                locked_axes |= LockedAxes::ROTATION_LOCKED;
            }

            let mut ec = commands.entity(entity);
            ec.insert(rigid_body)
              .insert(collider)
              // ATTACHED SO IT CAN BE READ AND WRITTEN. Without a `Velocity`
              // component rapier still simulates the body, but nothing outside
              // the solver can see or set its velocity — which is why
              // `set_linear_velocity_2d` was a stub and `forge.physics2d.getVelocity`
              // reads a mirror that is never populated. The Play->Edit branch
              // below has always removed one; this is the insert that makes
              // that removal symmetric.
              .insert(bevy_rapier2d::prelude::Velocity::zero())
              .insert(Restitution::coefficient(physics_data.restitution))
              .insert(Friction::coefficient(physics_data.friction))
              .insert(ColliderMassProperties::Density(physics_data.mass))
              .insert(GravityScale(physics_data.gravity_scale))
              .insert(locked_axes)
              .insert(ActiveEvents::COLLISION_EVENTS);

            // Rapier's DEFAULT `ActiveCollisionTypes` covers dynamic-vs-anything
            // only. A kinematic body — the 2D player, in every fixture and in
            // what the pipeline builds — therefore reports NO contact against the
            // fixed sensors and kinematic bodies that collectibles, goals, zones
            // and checkpoints are built on, so `CollisionEvent` (2D) never fires
            // for them and the reader added for #10194 has nothing to read.
            // Opted in explicitly, keeping the defaults so dynamic props keep
            // their own contacts. Mirrors the 3D character lifecycle in
            // `character_controller.rs`.
            if matches!(physics_data.body_type, BodyType2d::Kinematic) {
                ec.insert(
                    ActiveCollisionTypes::default()
                        | ActiveCollisionTypes::KINEMATIC_STATIC
                        | ActiveCollisionTypes::KINEMATIC_KINEMATIC,
                );
            }

            if physics_data.is_sensor {
                ec.insert(Sensor);
            }

            if physics_data.continuous_detection {
                ec.insert(Ccd::enabled());
            }
        }
        tracing::info!("Physics2D attached: {} entities", to_attach.iter().count());
    }

    // Transition: Play/Paused -> Edit (Stop) -- remove all Rapier 2D components
    let entering_edit = current == EngineMode::Edit
        && prev.map_or(false, |p| p != EngineMode::Edit);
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
                .remove::<ActiveEvents>()
                .remove::<ActiveCollisionTypes>()
                .remove::<ImpulseJoint>();
        }
        tracing::info!("Physics2D detached");
    }
}

#[cfg(test)]
mod kinematic_contact_types {
    //! The Edit->Play transition must widen the collision PAIRS of a kinematic
    //! 2D body, or Rapier computes no contact between it and fixed / kinematic
    //! geometry and no `CollisionEvent` is ever written for the 2D player
    //! (Devin review on #10212; the 3D precedent is `physics.rs`'s lifecycle
    //! ordering test). Runs the real lifecycle system against a hand-spawned
    //! entity; a Rapier step is not needed to observe what it configures.
    use super::*;

    fn enter_play_with(body_type: BodyType2d) -> (App, Entity) {
        let mut app = App::new();
        app.world_mut().insert_resource(EngineMode::Play);
        let entity = app
            .world_mut()
            .spawn((
                Physics2dData { body_type, ..Default::default() },
                Physics2dEnabled,
                Transform::default(),
            ))
            .id();
        app.add_systems(Update, manage_physics2d_lifecycle);
        app.update();
        (app, entity)
    }

    #[test]
    fn a_kinematic_body_opts_into_the_static_and_kinematic_pairs_and_keeps_the_defaults() {
        let (app, entity) = enter_play_with(BodyType2d::Kinematic);
        let world = app.world();
        assert!(
            matches!(world.get::<RigidBody>(entity), Some(RigidBody::KinematicPositionBased)),
            "the fixture's player is a kinematic body"
        );
        assert!(world.get::<ActiveEvents>(entity).is_some(), "collision events are enabled");
        let types = world
            .get::<ActiveCollisionTypes>(entity)
            .copied()
            .expect("a kinematic 2D body must widen its collision pairs");
        assert!(types.contains(ActiveCollisionTypes::KINEMATIC_STATIC), "kinematic vs fixed sensor (a coin)");
        assert!(types.contains(ActiveCollisionTypes::KINEMATIC_KINEMATIC), "kinematic vs kinematic (a moving platform)");
        assert!(
            types.contains(ActiveCollisionTypes::default()),
            "the defaults survive, so dynamic props keep their contacts"
        );
    }

    /// The size is that of the object before stretching, and Rapier applies the stretch.
    #[test]
    fn a_2d_collider_stretched_to_four_is_four_times_as_large_for_each_shape_also_by_its_parent() {
        use bevy_rapier2d::plugin::context::RapierContextColliders;
        use ColliderShape2d::{Auto, Box, Capsule, Circle, ConvexPolygon, Edge};
        let shapes = [
            (Auto, [4.0, 8.0]),
            (Box, [4.0, 8.0]),
            (Circle, [2.0, 2.0]),
            (Capsule, [2.0, 8.0]),
            (ConvexPolygon, [4.0, 4.0]),
            (Edge, [4.0, 0.0]),
        ];
        for (own, parent) in [(4.0, 1.0), (1.0, 4.0), (2.0, 2.0)] {
            for (shape, expected) in &shapes {
                let mut app = App::new();
                app.add_plugins((MinimalPlugins, TransformPlugin))
                    .add_plugins(RapierPhysicsPlugin::<NoUserData>::default())
                    .insert_resource(EngineMode::Play)
                    .add_systems(Update, manage_physics2d_lifecycle);
                let group = app.world_mut().spawn(Transform::from_scale(Vec3::splat(parent))).id();
                let object = app
                    .world_mut()
                    .spawn((
                        ChildOf(group),
                        Transform::from_scale(Vec3::splat(own)),
                        Physics2dData {
                            body_type: BodyType2d::Static,
                            collider_shape: shape.clone(),
                            size: [1.0, 2.0],
                            radius: 0.25,
                            vertices: vec![[-0.5, -0.5], [0.5, -0.5], [0.0, 0.5]],
                            ..Default::default()
                        },
                        Physics2dEnabled,
                    ))
                    .id();
                app.finish();
                app.cleanup();
                for _ in 0..3 {
                    app.update();
                }
                let handle = app.world().get::<RapierColliderHandle>(object).expect("no collider").0;
                let world = app.world_mut();
                let colliders = world.query::<&RapierContextColliders>().single(world).unwrap();
                let aabb = colliders.colliders.get(handle).unwrap().compute_aabb();
                let size = aabb.maxs - aabb.mins;
                assert!(
                    (size.x - expected[0]).abs() < 0.02 && (size.y - expected[1]).abs() < 0.02,
                    "{shape:?}, own {own}, parent {parent}: {size}, not {expected:?}",
                );
            }
        }
    }

    /// Where a body is after half a second, that flew off and was then put at 0, 0. `after`
    /// is the velocity that a script gives it in the same frame.
    fn put_back(after: Option<Vec2>) -> Vec2 {
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, TransformPlugin))
            .add_plugins(RapierPhysicsPlugin::<NoUserData>::default())
            .insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(std::time::Duration::from_millis(16)))
            .insert_resource(EngineMode::Play)
            .add_systems(Update, manage_physics2d_lifecycle)
            .add_systems(PostUpdate, stop_teleported_bodies_2d.before(PhysicsSet::SyncBackend));
        let body = app
            .world_mut()
            .spawn((Transform::default(), Physics2dData { gravity_scale: 0.0, ..Default::default() }, Physics2dEnabled))
            .id();
        app.finish();
        app.cleanup();
        app.update();
        app.world_mut().get_mut::<Velocity>(body).unwrap().linear = Vec2::new(5.0, 0.0);
        for _ in 0..30 {
            app.update();
        }
        assert!(app.world().get::<Transform>(body).unwrap().translation.x > 1.0, "it flies");
        app.world_mut().get_mut::<Transform>(body).unwrap().translation = Vec3::ZERO;
        if let Some(after) = after {
            app.world_mut().get_mut::<Velocity>(body).unwrap().linear = after;
        }
        for _ in 0..30 {
            app.update();
        }
        app.world().get::<Transform>(body).unwrap().translation.truncate()
    }

    #[test]
    fn a_2d_body_that_is_put_back_stays_there_unless_it_gets_a_new_velocity() {
        let at = put_back(None);
        assert!(at.length() < 0.01, "{at}");
        let at = put_back(Some(Vec2::new(0.0, 2.0)));
        assert!(at.x.abs() < 0.01 && at.y > 0.8, "{at}");
    }

    #[test]
    fn a_dynamic_body_keeps_rapier_defaults() {
        let (app, entity) = enter_play_with(BodyType2d::Dynamic);
        assert!(
            app.world().get::<ActiveCollisionTypes>(entity).is_none(),
            "only kinematic bodies need the widened pairs"
        );
    }

    #[test]
    fn stop_removes_the_widened_pairs_with_the_rest_of_the_rapier_components() {
        let (mut app, entity) = enter_play_with(BodyType2d::Kinematic);
        app.world_mut().insert_resource(EngineMode::Edit);
        app.update();
        let world = app.world();
        assert!(world.get::<RigidBody>(entity).is_none());
        assert!(world.get::<ActiveEvents>(entity).is_none());
        assert!(world.get::<ActiveCollisionTypes>(entity).is_none());
    }
}

/// Stop a body that something other than Rapier has put somewhere else: see
/// [`super::teleport::TeleportWatch`]. Runs before Rapier takes over the new place.
fn stop_teleported_bodies_2d(
    time: Res<Time>,
    mut watch: Local<super::teleport::TeleportWatch>,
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
        let there = there.translation().truncate();
        if !watch.is_teleport(entity, raw.translation().distance(there), now) {
            continue;
        }
        // A velocity that differs from the body's own was set by a script for the new place.
        match velocity {
            Some(velocity) if velocity.linear != raw.linvel() || velocity.angular != raw.angvel() => {}
            Some(mut velocity) => *velocity = Velocity::zero(),
            None => {}
        }
        raw.set_linvel(Vec2::ZERO, true);
        raw.set_angvel(0.0, true);
    }
}

/// System that syncs the 2D debug render toggle.
fn sync_debug_physics2d(
    debug_enabled: Res<DebugPhysics2dEnabled>,
    mut debug_context: Option<ResMut<DebugRenderContext>>,
) {
    if debug_enabled.is_changed() {
        if let Some(ref mut ctx) = debug_context {
            ctx.enabled = debug_enabled.0;
        }
    }
}

/// System that syncs the 2D gravity resource to the Rapier configuration.
fn sync_gravity2d(
    gravity: Res<Gravity2d>,
    mut rapier_config: Query<&mut RapierConfiguration>,
) {
    if gravity.is_changed() {
        if let Ok(mut config) = rapier_config.single_mut() {
            config.gravity = Vect::new(gravity.x, gravity.y);
        }
    }
}

/// A script can change the gravity, and the scene does not hold it. So Stop puts back the
/// one from before Play.
fn restore_gravity2d_after_stop(
    mode: Res<EngineMode>,
    mut gravity: ResMut<Gravity2d>,
    mut authored: Local<Option<Gravity2d>>,
) {
    if !mode.is_edit() {
        authored.get_or_insert_with(|| gravity.clone());
    } else if let Some(authored) = authored.take() {
        *gravity = authored;
    }
}

// ---------------------------------------------------------------------------
// Joint lifecycle
// ---------------------------------------------------------------------------

/// Unified system managing the 2D joint lifecycle.
/// Handles Edit→Play (attach ImpulseJoint), Play→Edit (detach).
/// Mirrors `manage_joint_lifecycle` from `physics.rs` (3D).
fn manage_joint2d_lifecycle(
    engine_mode: Res<EngineMode>,
    mut commands: Commands,
    to_attach: Query<(Entity, &PhysicsJoint2d), Without<ImpulseJoint>>,
    to_detach: Query<Entity, With<ImpulseJoint>>,
    entity_id_query: Query<(Entity, &EntityId)>,
    mut prev_mode: Local<Option<EngineMode>>,
) {
    let current = *engine_mode;
    let prev = *prev_mode;
    *prev_mode = Some(current);

    // Transition: Edit → Play — attach Rapier2D joints
    let entering_play = current == EngineMode::Play
        && prev.map_or(true, |p| p == EngineMode::Edit);
    if entering_play {
        for (entity, joint_data) in to_attach.iter() {
            // Resolve target entity ID to Bevy Entity
            let connected_entity = entity_id_query
                .iter()
                .find(|(_, eid)| eid.0 == joint_data.target_entity_id)
                .map(|(e, _)| e);

            let Some(connected_entity) = connected_entity else {
                tracing::warn!(
                    "2D Joint connected entity not found: {}",
                    joint_data.target_entity_id
                );
                continue;
            };

            let anchor1 = Vec2::new(joint_data.local_anchor1[0], joint_data.local_anchor1[1]);
            let anchor2 = Vec2::new(joint_data.local_anchor2[0], joint_data.local_anchor2[1]);

            let joint: TypedJoint = match &joint_data.joint_type {
                JointType2d::Revolute { limits, motor_velocity, motor_max_force } => {
                    let mut builder = RevoluteJointBuilder::new()
                        .local_anchor1(anchor1)
                        .local_anchor2(anchor2);
                    if let Some((min, max)) = limits {
                        builder = builder.limits([*min, *max]);
                    }
                    if *motor_max_force > 0.0 {
                        builder = builder
                            .motor_velocity(*motor_velocity, 0.5)
                            .motor_max_force(*motor_max_force);
                    }
                    builder.build().into()
                }
                JointType2d::Prismatic { axis, limits, motor_velocity, motor_max_force } => {
                    let axis_vec = Vec2::new(axis[0], axis[1]);
                    let mut builder = PrismaticJointBuilder::new(axis_vec)
                        .local_anchor1(anchor1)
                        .local_anchor2(anchor2);
                    if let Some((min, max)) = limits {
                        builder = builder.limits([*min, *max]);
                    }
                    if *motor_max_force > 0.0 {
                        builder = builder
                            .motor_velocity(*motor_velocity, 0.5)
                            .motor_max_force(*motor_max_force);
                    }
                    builder.build().into()
                }
                JointType2d::Rope { max_distance } => {
                    RopeJointBuilder::new(*max_distance)
                        .local_anchor1(anchor1)
                        .local_anchor2(anchor2)
                        .build()
                        .into()
                }
                JointType2d::Spring { rest_length, stiffness, damping } => {
                    SpringJointBuilder::new(*rest_length, *stiffness, *damping)
                        .local_anchor1(anchor1)
                        .local_anchor2(anchor2)
                        .build()
                        .into()
                }
            };

            commands.entity(entity).insert(ImpulseJoint::new(connected_entity, joint));
        }
        tracing::info!("2D joints attached: {} joints", to_attach.iter().count());
    }

    // Transition: Play/Paused → Edit (Stop) — remove all ImpulseJoint components
    let entering_edit = current == EngineMode::Edit
        && prev.map_or(false, |p| p != EngineMode::Edit);
    if entering_edit {
        for entity in to_detach.iter() {
            commands.entity(entity).remove::<ImpulseJoint>();
        }
        tracing::info!("2D joints detached");
    }
}

/// Tell the browser the 2D physics of the scene after Stop. A script can switch it, and
/// the browser heard of that. The next edit in the inspector would send it as the
/// author's. 2D joints need no report: a script has no command that changes them.
fn report_physics2d_after_stop(
    mode: Res<EngineMode>,
    mut was_playing: Local<bool>,
    bodies: Query<(&EntityId, &Physics2dData, Has<Physics2dEnabled>)>,
    mut removed: RemovedComponents<Physics2dData>,
    ids: Query<&EntityId, Without<Physics2dData>>,
    mut pending: ResMut<PendingCommands>,
) {
    let removed: Vec<Entity> = removed.read().collect();
    let was_playing = std::mem::replace(&mut *was_playing, !mode.is_edit());
    if !(was_playing && mode.is_edit()) {
        return;
    }
    let now = bodies.iter().map(|(id, data, enabled)| (id, Some(data.clone()), enabled));
    let gone = removed.into_iter().filter_map(|entity| ids.get(entity).ok()).map(|id| (id, None, false));
    for (id, data, enabled) in now.chain(gone) {
        pending.queue_component_resync(ComponentResync::Physics2d { entity_id: id.0.clone(), data, enabled });
    }
}

// ---------------------------------------------------------------------------
// Plugin
// ---------------------------------------------------------------------------

/// 2D Physics plugin that integrates bevy_rapier2d with the editor's mode system.
pub struct Physics2dPlugin;

impl Plugin for Physics2dPlugin {
    fn build(&self, app: &mut App) {
        app.add_plugins(RapierPhysicsPlugin::<NoUserData>::default())
            .add_plugins(RapierDebugRenderPlugin::default())
            .init_resource::<Gravity2d>()
            .init_resource::<DebugPhysics2dEnabled>()
            .add_systems(Update, (sync_debug_physics2d, sync_gravity2d))
            .add_systems(
                PostUpdate,
                stop_teleported_bodies_2d
                    .before(PhysicsSet::SyncBackend)
                    .run_if(super::engine_mode::in_play_mode),
            )
            .add_systems(
                Update,
                (manage_physics2d_lifecycle, manage_joint2d_lifecycle)
                    .chain()
                    .in_set(ModeFollowSet),
            )
            .add_systems(Update, restore_gravity2d_after_stop.in_set(ModeFollowSet))
            .add_systems(Update, report_physics2d_after_stop.after(ModeRestoreSet).before(ComponentResyncSet));
    }
}
