//! 2D Physics simulation using bevy_rapier2d.
//!
//! Manages 2D physics lifecycle: configuration in Edit mode, simulation in Play mode.
//! `Physics2dData` stores persistent config; Rapier 2D components are attached/detached
//! on Play/Stop transitions.
//!
//! Architecture mirrors `physics.rs` (3D) for consistency.

use bevy::prelude::*;
use bevy_rapier2d::prelude::*;

use super::character_controller::{has_character_controller, CharacterMotionState};
use super::component_resync::ComponentResync;
use super::engine_mode::{ComponentResyncSet, EngineMode, ModeFollowSet, ModeRestoreSet};
use super::entity_id::EntityId;
use super::game_components::GameComponents;
use super::pending_commands::PendingCommands;
use super::project_type::ProjectType;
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
    project_type: Option<Res<ProjectType>>,
    mut commands: Commands,
    to_attach: Query<
        (Entity, &Physics2dData, &Transform, Option<&GameComponents>),
        (With<Physics2dEnabled>, Without<RigidBody>),
    >,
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
        // Absent until the first `set_project_type`, and absent means 3D.
        let is_2d = matches!(project_type.as_deref(), Some(ProjectType::TwoD));
        for (entity, physics_data, _transform, components) in to_attach.iter() {
            let collider = make_collider_2d(physics_data);
            let rigid_body = to_rapier_body_2d(&physics_data.body_type);

            // A 2D character on a DYNAMIC body is moved through that body's
            // velocity by `system_character_controller` (#10378).
            let is_character = is_2d
                && matches!(physics_data.body_type, BodyType2d::Dynamic)
                && components.is_some_and(has_character_controller);

            // A character stays upright: walking against an edge would tip it over,
            // and lying on its side it stands on another part of its shape.
            let mut locked_axes = LockedAxes::empty();
            if physics_data.lock_rotation || is_character {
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

            // Its jump budget, coyote time and input buffer. Inserted fresh each
            // Play so no fall speed or spent jump survives a Stop; `insert_if_new`
            // because a 3D lifecycle may already own one. A kinematic or static 2D
            // character gets none and keeps the legacy direct-translation path.
            if is_character {
                ec.insert_if_new(CharacterMotionState::default());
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
                .remove::<ImpulseJoint>()
                .remove::<CharacterMotionState>();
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

#[cfg(test)]
mod dynamic_character_jump {
    //! #10378: a 2D character could not jump. Its body is a DYNAMIC
    //! `bevy_rapier2d` body, and the character controller used to write the
    //! jump straight into the transform as a one-frame nudge of
    //! `jump_height * 0.5 * dt` (~0.03 units here), with no vertical velocity
    //! and no ground contact, so no 2D platformer with a gap or a raised
    //! platform could be finished.
    //!
    //! These run the REAL 2D simulation — `RapierPhysicsPlugin`, this module's
    //! own lifecycle and gravity sync, and the real `system_character_controller`
    //! — on a manual 60 Hz clock, with a player box standing on a static floor.
    //! A contact-free unit world cannot answer the question: the grounded gate
    //! reads Rapier's narrow phase, which only a stepped simulation fills.
    use super::*;
    use crate::core::game_components::{
        system_character_controller, system_moving_platform, CharacterControllerData, GameComponentData,
        GameComponentRuntime, GameComponents, MovingPlatformData, PlatformLoopMode,
    };
    use crate::core::input::{ActionValue, InputState};
    use bevy::time::TimeUpdateStrategy;
    use std::time::Duration;

    const FLOOR_TOP: f32 = 0.0;
    /// The player box is 1x1, so standing on the floor its centre is here.
    const STANDING_Y: f32 = FLOOR_TOP + 0.5;

    fn sim(controller: CharacterControllerData) -> (App, Entity) {
        let mut app = App::new();
        // The same baseline `schedule_smoke.rs` builds by hand, minus what a
        // physics step does not read.
        app.add_plugins((
            bevy::app::TaskPoolPlugin::default(),
            bevy::time::TimePlugin,
            bevy::transform::TransformPlugin,
            RapierPhysicsPlugin::<NoUserData>::default(),
        ));
        app.insert_resource(TimeUpdateStrategy::ManualDuration(Duration::from_secs_f32(1.0 / 60.0)));
        app.insert_resource(EngineMode::Play);
        app.insert_resource(ProjectType::TwoD);
        app.init_resource::<Gravity2d>();
        app.insert_resource(GameComponentRuntime::default());
        app.insert_resource(InputState::default());
        app.add_systems(
            Update,
            (manage_physics2d_lifecycle, sync_gravity2d, system_moving_platform, system_character_controller).chain(),
        );

        app.world_mut().spawn((
            EntityId::new("floor"),
            Physics2dData {
                body_type: BodyType2d::Static,
                size: [40.0, 1.0],
                ..Default::default()
            },
            Physics2dEnabled,
            Transform::from_xyz(0.0, FLOOR_TOP - 0.5, 0.0),
        ));
        let mut gc = GameComponents::default();
        gc.components.push(GameComponentData::CharacterController(controller));
        let player = app
            .world_mut()
            .spawn((
                EntityId::new("player"),
                Physics2dData {
                    body_type: BodyType2d::Dynamic,
                    lock_rotation: true,
                    friction: 0.2,
                    ..Default::default()
                },
                Physics2dEnabled,
                gc,
                Transform::from_xyz(0.0, STANDING_Y + 0.02, 0.0),
            ))
            .id();
        app.finish();
        // Let the body settle onto the floor so the contact exists.
        for _ in 0..60 {
            app.update();
        }
        (app, player)
    }

    fn input(jump_just_pressed: bool, right: bool) -> InputState {
        let mut input = InputState::default();
        input.actions.insert(
            "jump".to_string(),
            ActionValue {
                pressed: jump_just_pressed,
                just_pressed: jump_just_pressed,
                just_released: false,
                axis_value: if jump_just_pressed { 1.0 } else { 0.0 },
            },
        );
        input.actions.insert(
            "move_right".to_string(),
            ActionValue {
                pressed: right,
                just_pressed: false,
                just_released: false,
                axis_value: if right { 1.0 } else { 0.0 },
            },
        );
        input
    }

    /// One frame with the given input; returns the player's centre height.
    fn frame(app: &mut App, player: Entity, jump: bool, right: bool) -> Vec3 {
        app.insert_resource(input(jump, right));
        app.update();
        app.world().get::<Transform>(player).expect("player exists").translation
    }

    /// Highest centre height reached over `frames` frames of no input.
    fn apex_over(app: &mut App, player: Entity, frames: usize) -> f32 {
        let mut apex = f32::MIN;
        for _ in 0..frames {
            apex = apex.max(frame(app, player, false, false).y);
        }
        apex
    }

    fn controller(jump_height: f32, can_double_jump: bool) -> CharacterControllerData {
        CharacterControllerData { speed: 5.0, jump_height, gravity_scale: 1.0, can_double_jump }
    }

    #[test]
    fn the_player_settles_on_the_floor_with_a_motion_state() {
        let (app, player) = sim(controller(2.0, false));
        let y = app.world().get::<Transform>(player).unwrap().translation.y;
        assert!((y - STANDING_Y).abs() < 0.05, "the fixture must start standing, got y={y}");
        assert!(
            app.world().get::<CharacterMotionState>(player).is_some(),
            "a dynamic 2D character gets the motion state that gates its jump"
        );
    }

    /// The #10378 regression: a grounded jump press reaches the authored apex.
    /// On the old path this rose about 0.03 units.
    #[test]
    fn a_grounded_jump_reaches_the_authored_apex() {
        let jump_height = 2.0;
        let (mut app, player) = sim(controller(jump_height, false));
        let start = app.world().get::<Transform>(player).unwrap().translation.y;
        frame(&mut app, player, true, false);
        let apex = apex_over(&mut app, player, 120);
        let rise = apex - start;
        // Discrete integration at 60 Hz undershoots the analytic apex by about
        // one frame of launch speed (~0.1 units at 6.3 u/s).
        assert!(
            (rise - jump_height).abs() < 0.3,
            "jumpHeight {jump_height} must be the apex; rose {rise}"
        );
    }

    /// Gravity brings the player back down and it can jump again from the
    /// floor — the landing refills the budget.
    #[test]
    fn the_player_lands_and_can_jump_again() {
        let (mut app, player) = sim(controller(2.0, false));
        frame(&mut app, player, true, false);
        apex_over(&mut app, player, 120);
        let landed = app.world().get::<Transform>(player).unwrap().translation.y;
        assert!((landed - STANDING_Y).abs() < 0.05, "landed back on the floor, got y={landed}");

        frame(&mut app, player, true, false);
        let rise = apex_over(&mut app, player, 120) - landed;
        assert!(rise > 1.5, "a second jump from the floor must launch too; rose {rise}");
    }

    /// Without `canDoubleJump` a press in mid-air does nothing: the jump is
    /// gated on ground contact, not on the key.
    #[test]
    fn a_mid_air_press_does_not_jump_again_without_double_jump() {
        let (mut app, player) = sim(controller(2.0, false));
        frame(&mut app, player, true, false);
        // Rise for a while, then press again while still airborne.
        let before_second = apex_over(&mut app, player, 20);
        frame(&mut app, player, true, false);
        let apex = before_second.max(apex_over(&mut app, player, 120));
        let start = STANDING_Y;
        assert!(
            apex - start < 2.3,
            "a mid-air press must not add height without canDoubleJump; apex rose {}",
            apex - start
        );
    }

    /// `canDoubleJump` grants exactly one air jump: the second press lifts the
    /// player above a single jump's apex, a third does not lift it further.
    #[test]
    fn can_double_jump_grants_exactly_one_air_jump() {
        let single = {
            let (mut app, player) = sim(controller(2.0, true));
            frame(&mut app, player, true, false);
            apex_over(&mut app, player, 120)
        };

        let (mut app, player) = sim(controller(2.0, true));
        frame(&mut app, player, true, false);
        apex_over(&mut app, player, 20);
        frame(&mut app, player, true, false);
        // 40 frames is just past the air jump's own apex (~0.64 s).
        let double = apex_over(&mut app, player, 40);
        assert!(
            double > single + 0.5,
            "the air jump must lift the player above a single jump's apex ({single}), got {double}"
        );

        frame(&mut app, player, true, false);
        let triple = apex_over(&mut app, player, 120).max(double);
        let double_full = {
            let (mut app2, player2) = sim(controller(2.0, true));
            frame(&mut app2, player2, true, false);
            apex_over(&mut app2, player2, 20);
            frame(&mut app2, player2, true, false);
            apex_over(&mut app2, player2, 120)
        };
        assert!(
            triple <= double_full + 0.05,
            "a third press must not jump again: double apex {double_full}, after a third press {triple}"
        );
    }

    /// Jumping against a wall and holding toward it must not leave the player
    /// hanging there. The controller writes the horizontal speed every frame,
    /// which presses the body into the wall, and friction from that pressure is
    /// stronger than gravity unless an airborne character has none.
    #[test]
    fn holding_toward_a_wall_in_the_air_does_not_hold_the_player_up() {
        let (mut app, player) = sim(controller(2.0, false));
        app.world_mut().spawn((
            EntityId::new("wall"),
            RigidBody::Fixed,
            Collider::cuboid(0.5, 10.0),
            Friction::coefficient(0.6),
            Transform::from_xyz(1.05, 10.0, 0.0),
        ));
        frame(&mut app, player, false, true);
        frame(&mut app, player, true, true);
        let mut apex = f32::MIN;
        let mut end = f32::MAX;
        for _ in 0..120 {
            end = frame(&mut app, player, false, true).y;
            apex = apex.max(end);
        }
        assert!(apex - STANDING_Y > 1.7, "the wall must not shorten the jump, rose {}", apex - STANDING_Y);
        assert!((end - STANDING_Y).abs() < 0.05, "back on the floor after two seconds, got y={end}");
    }

    /// A platform in the scene, 4 units long, at `x` with its top at the height of the floor.
    fn platform(app: &mut App, x: f32, waypoints: Vec<[f32; 3]>, speed: f32) -> Entity {
        let mut components = GameComponents::default();
        components.components.push(GameComponentData::MovingPlatform(MovingPlatformData {
            speed,
            waypoints,
            pause_duration: 0.0,
            loop_mode: PlatformLoopMode::PingPong,
        }));
        app.world_mut()
            .spawn((
                EntityId::new("platform"),
                RigidBody::KinematicPositionBased,
                Collider::cuboid(2.0, 0.5),
                Friction::coefficient(0.5),
                components,
                Transform::from_xyz(x, FLOOR_TOP + 0.5, 0.0),
            ))
            .id()
    }

    fn place(app: &mut App, player: Entity, x: f32, y: f32) {
        app.world_mut().get_mut::<Transform>(player).unwrap().translation = Vec3::new(x, y, 0.0);
        app.world_mut().get_mut::<Velocity>(player).unwrap().linear = Vec2::ZERO;
    }

    /// The controller writes the horizontal speed every frame. With 0 for "no key", a
    /// platform slid away from under its rider (#10378).
    #[test]
    fn a_standing_player_rides_a_platform_that_moves_sideways_and_turns_around() {
        let (mut app, player) = sim(controller(2.0, false));
        let platform = platform(&mut app, 5.0, vec![[0.0; 3], [6.0, 0.0, 0.0]], 3.0);
        place(&mut app, player, 5.0, STANDING_Y + 1.02);
        let x = |app: &App, entity| app.world().get::<Transform>(entity).unwrap().translation.x;
        for _ in 0..20 {
            frame(&mut app, player, false, false);
        }
        let offset = x(&app, player) - x(&app, platform);
        let (mut far, mut back) = (f32::MIN, f32::MAX);
        // There and back again takes four seconds.
        for i in 0..240 {
            let at = frame(&mut app, player, false, false);
            let now = at.x - x(&app, platform);
            assert!((now - offset).abs() < 0.3, "frame {i}: the player slid from {offset} to {now}");
            assert!((at.y - STANDING_Y - 1.0).abs() < 0.05, "frame {i}: fell off, y={}", at.y);
            far = far.max(x(&app, platform));
            if far > 10.9 {
                back = back.min(x(&app, platform));
            }
        }
        assert!(far > 10.9 && back < 6.0, "inert fixture: the platform went to {far} and back to {back}");
    }

    #[test]
    fn walking_on_a_moving_platform_adds_to_its_speed() {
        let (mut app, player) = sim(controller(2.0, false));
        platform(&mut app, 5.0, vec![[0.0; 3], [60.0, 0.0, 0.0]], 3.0);
        place(&mut app, player, 3.6, STANDING_Y + 1.02);
        for _ in 0..20 {
            frame(&mut app, player, false, false);
        }
        let start = frame(&mut app, player, false, false).x;
        let mut end = start;
        // At 5 units a second on 4 units of platform, before the edge comes.
        for _ in 0..24 {
            end = frame(&mut app, player, false, true).x;
        }
        assert!((end - start - 0.4 * 8.0).abs() < 0.35, "0.4 s at 3 + 5 units a second, covered {}", end - start);
    }

    #[test]
    fn a_player_jumps_again_and_again_on_a_lift_that_goes_up() {
        let (mut app, player) = sim(controller(3.0, false));
        platform(&mut app, 5.0, vec![[0.0; 3], [0.0, 60.0, 0.0]], 3.0);
        place(&mut app, player, 5.0, STANDING_Y + 1.02);
        for _ in 0..20 {
            frame(&mut app, player, false, false);
        }
        for jump in 0..3 {
            frame(&mut app, player, true, false);
            let mut fastest = f32::MIN;
            for _ in 0..90 {
                frame(&mut app, player, false, false);
                fastest = fastest.max(app.world().get::<Velocity>(player).unwrap().linear.y);
            }
            assert!(fastest > 6.0, "jump {jump} did not launch, fastest {fastest}");
        }
    }

    #[test]
    fn a_player_jumps_from_a_slope_and_from_a_floor_that_was_made_after_it() {
        for angle in [0.0_f32, 0.5] {
            let (mut app, player) = sim(controller(2.0, false));
            app.world_mut().spawn((
                EntityId::new("ground"),
                RigidBody::Fixed,
                Collider::cuboid(6.0, 0.5),
                Friction::coefficient(1.0),
                Transform::from_xyz(10.0, 5.0, 0.0).with_rotation(Quat::from_rotation_z(angle)),
            ));
            place(&mut app, player, 10.0, 6.4);
            for _ in 0..60 {
                frame(&mut app, player, false, false);
            }
            let start = frame(&mut app, player, false, false).y;
            assert!(start > 5.0, "inert fixture: at {angle} the player stands at {start}");
            frame(&mut app, player, true, false);
            let rise = apex_over(&mut app, player, 60) - start;
            assert!((rise - 2.0).abs() < 0.35, "at {angle} the jump rose {rise}");
        }
    }

    /// A coin or a zone is not something to stand on.
    #[test]
    fn a_sensor_under_the_player_gives_no_jump() {
        let (mut app, player) = sim(controller(2.0, false));
        app.world_mut().spawn((
            EntityId::new("zone"),
            RigidBody::Fixed,
            Collider::cuboid(3.0, 20.0),
            Sensor,
            Transform::from_xyz(10.0, 30.0, 0.0),
        ));
        place(&mut app, player, 10.0, 40.0);
        for _ in 0..30 {
            frame(&mut app, player, false, false);
        }
        frame(&mut app, player, true, false);
        assert!(app.world().get::<Velocity>(player).unwrap().linear.y < -3.0, "it must go on falling");
    }

    /// Nor is a wall: a press beside one in the air does nothing.
    #[test]
    fn a_press_while_falling_along_a_wall_does_nothing() {
        let (mut app, player) = sim(controller(2.0, false));
        app.world_mut().spawn((
            EntityId::new("wall"),
            RigidBody::Fixed,
            Collider::cuboid(0.5, 20.0),
            Friction::coefficient(0.6),
            Transform::from_xyz(11.0, 30.0, 0.0),
        ));
        place(&mut app, player, 9.98, 40.0);
        for _ in 0..30 {
            frame(&mut app, player, false, true);
        }
        frame(&mut app, player, true, true);
        assert!(app.world().get::<Velocity>(player).unwrap().linear.y < -3.0, "it must go on falling");
    }

    /// A top-down game: no gravity on the body, so both axes are steered, and a press
    /// of the jump key moves nothing.
    #[test]
    fn a_body_without_gravity_is_steered_and_does_not_jump() {
        let (mut app, player) = sim(controller(2.0, false));
        app.world_mut().get_mut::<GravityScale>(player).unwrap().0 = 0.0;
        place(&mut app, player, 0.0, 10.0);
        frame(&mut app, player, true, false);
        let mut at = Vec3::ZERO;
        for _ in 0..60 {
            at = frame(&mut app, player, false, true);
        }
        assert!((at.x - 5.0).abs() < 0.2 && (at.y - 10.0).abs() < 0.01, "ended at {at}");
    }

    /// Walking into an edge must not tip a character over, whatever its physics say.
    #[test]
    fn a_character_stays_upright_and_starts_each_game_fresh() {
        let (mut app, player) = sim(controller(2.0, true));
        app.world_mut().insert_resource(EngineMode::Edit);
        app.world_mut().get_mut::<Physics2dData>(player).unwrap().lock_rotation = false;
        app.world_mut().get_mut::<CharacterMotionState>(player).unwrap().jumps_used = 2;
        app.update();
        assert!(app.world().get::<CharacterMotionState>(player).is_none(), "Stop leaves nothing of the game");
        app.world_mut().insert_resource(EngineMode::Play);
        app.update();
        assert_eq!(app.world().get::<LockedAxes>(player), Some(&LockedAxes::ROTATION_LOCKED));
        assert!(app.world().get::<CharacterMotionState>(player).unwrap().jumps_used < 2, "a spent jump is not kept");
    }

    /// A scene file is not checked. One body at no finite place ends the simulation.
    #[test]
    fn a_speed_from_a_scene_file_that_is_no_number_leaves_the_player_where_it_is() {
        for speed in [f32::NAN, f32::INFINITY, f32::MAX] {
            let (mut app, player) = sim(CharacterControllerData { speed, ..controller(f32::MAX, false) });
            for _ in 0..5 {
                frame(&mut app, player, true, true);
            }
            assert!(app.world().get::<Transform>(player).unwrap().translation.is_finite(), "speed {speed}");
        }
    }

    /// On the floor the authored friction still applies, so a character keeps
    /// the grip its physics settings give it.
    #[test]
    fn a_standing_character_keeps_its_authored_friction() {
        let (app, player) = sim(controller(2.0, false));
        let friction = app.world().get::<Friction>(player).expect("a body has friction");
        assert!((friction.coefficient - 0.2).abs() < 1e-6, "got {}", friction.coefficient);
    }

    /// Walking goes through the body's velocity, so the simulation (and its
    /// collisions) moves the player at the authored speed.
    #[test]
    fn holding_right_drives_the_body_at_the_authored_speed() {
        let (mut app, player) = sim(controller(2.0, false));
        let start = app.world().get::<Transform>(player).unwrap().translation.x;
        let mut end = start;
        for _ in 0..60 {
            end = frame(&mut app, player, false, true).x;
        }
        // Read after the step, so floor friction has shaved a little off the
        // speed the controller wrote; the legacy path wrote no velocity at all.
        let velocity = app.world().get::<Velocity>(player).unwrap().linear.x;
        assert!(velocity > 4.5 && velocity <= 5.0 + 1e-4, "the controller drives vx at speed 5, got {velocity}");
        assert!(
            (end - start - 5.0).abs() < 0.3,
            "one second at speed 5 covers about 5 units, covered {}",
            end - start
        );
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
            .add_systems(Update, report_physics2d_after_stop.after(ModeRestoreSet).before(ComponentResyncSet));
    }
}
