//! The first game of a beginner: a ground, and a player on it (#10666).
//!
//! These tests run the real Rapier pipeline with the engine's own lifecycle and movement
//! systems, because the fault was in how the two meet.

use std::time::Duration;

use bevy::prelude::*;
use bevy::time::TimeUpdateStrategy;
use bevy_rapier3d::prelude::*;

use super::character_controller::CharacterControllerDiagnostics;
use super::engine_mode::EngineMode;
use super::entity_id::EntityId;
use super::game_components::{
    system_character_controller, CharacterControllerData, GameComponentData, GameComponentRuntime, GameComponents,
};
use super::input::InputState;
use super::pending_commands::EntityType;
use super::physics::{add_lifecycle_systems, ColliderShape, PhysicsData, PhysicsEnabled, RigidBodyKind};

struct Scene {
    app: App,
    player: Entity,
}

fn scene(ground: EntityType, ground_scale: Vec3, ground_y: f32, player_y: f32) -> Scene {
    let mut app = App::new();
    app.add_plugins((MinimalPlugins, TransformPlugin))
        .add_plugins(RapierPhysicsPlugin::<NoUserData>::default())
        .insert_resource(EngineMode::Edit)
        .init_resource::<InputState>()
        .init_resource::<GameComponentRuntime>();
    add_lifecycle_systems(&mut app);
    super::character_controller::add_separation_system(&mut app);
    app.add_systems(Update, system_character_controller.run_if(|mode: Res<EngineMode>| *mode == EngineMode::Play));
    app.world_mut().spawn((
        EntityId("ground".into()),
        ground,
        Transform::from_xyz(0.0, ground_y, 0.0).with_scale(ground_scale),
        PhysicsData { body_type: RigidBodyKind::Fixed, ..default() },
        PhysicsEnabled,
    ));
    let player = app
        .world_mut()
        .spawn((
            EntityId("player".into()),
            EntityType::Cube,
            Transform::from_xyz(0.0, player_y, 0.0),
            PhysicsData::default(),
            PhysicsEnabled,
            GameComponents { components: vec![GameComponentData::CharacterController(CharacterControllerData::default())] },
        ))
        .id();
    app.finish();
    app.cleanup();
    Scene { app, player }
}

impl Scene {
    fn frame(&mut self, seconds: f32) {
        self.app.insert_resource(TimeUpdateStrategy::ManualDuration(Duration::from_secs_f32(seconds)));
        self.app.update();
    }

    fn height(&self) -> f32 {
        self.app.world().get::<Transform>(self.player).unwrap().translation.y
    }

    /// Add something solid that does not move.
    fn wall(&mut self, at: Vec3, scale: Vec3) {
        self.app.world_mut().spawn((
            EntityType::Cube,
            Transform::from_translation(at).with_scale(scale),
            PhysicsData { body_type: RigidBodyKind::Fixed, ..default() },
            PhysicsEnabled,
        ));
    }

    /// Press Play and let the game run for three seconds, with the given first frames.
    fn play(&mut self, first_frames: &[f32]) -> f32 {
        for _ in 0..3 {
            self.frame(1.0 / 60.0);
        }
        self.app.insert_resource(EngineMode::Play);
        for &seconds in first_frames {
            self.frame(seconds);
        }
        for _ in 0..180 {
            self.frame(1.0 / 60.0);
        }
        self.height()
    }
}

/// Lengths of the first frames of a game, in seconds. The first is long on a slow machine.
/// The old fault came and went with this number.
const FIRST_FRAMES: [f32; 14] =
    [0.0, 0.001, 0.002, 0.004, 0.0069, 0.0083, 0.012, 1.0 / 60.0, 0.02, 0.033, 0.05, 0.1, 0.17, 0.25];

/// Rapier keeps this distance between a character and the ground.
const GAP: f32 = super::character_controller::CONTROLLER_OFFSET;

#[track_caller]
fn stands_at(make: impl Fn() -> Scene, height: f32) {
    let wrong: Vec<_> = FIRST_FRAMES
        .iter()
        .map(|&first| (first, make().play(&[first, first, 1.0 / 60.0, first])))
        .filter(|(_, y)| (y - height).abs() > 0.005)
        .collect();
    assert!(wrong.is_empty(), "the player must stand at {height}; (first frame, height): {wrong:?}");
}

/// Ground of a beginner: a Plane stretched to 10, at height 0.
fn plane(player_y: f32) -> Scene {
    scene(EntityType::Plane, Vec3::new(10.0, 1.0, 10.0), 0.0, player_y)
}

#[test]
fn the_player_of_a_first_game_stands_on_the_visible_ground() {
    stands_at(|| plane(1.0), 0.5 + GAP);
}

#[test]
fn a_player_placed_exactly_on_the_ground_stays_on_it() {
    stands_at(|| plane(0.5), 0.5 + GAP);
    stands_at(|| scene(EntityType::Cube, Vec3::new(10.0, 1.0, 10.0), -0.5, 0.5), 0.5 + GAP);
}

#[test]
fn a_player_almost_on_the_ground_stays_on_it() {
    for above in [0.001, 0.005, 0.009, 0.011, 0.015, 0.019, 0.021, 0.03] {
        stands_at(|| plane(0.5 + above), 0.5 + GAP);
    }
}

#[test]
fn a_player_that_starts_inside_the_ground_is_put_on_top_of_it() {
    // 0.0: where the Add menu puts a new object, half in the ground.
    // Below 0.1 under it, the way down out of the collider is the shorter one.
    for y in [0.45, 0.3, 0.1, 0.0, -0.1, -0.15, -0.25] {
        stands_at(|| plane(y), 0.5 + GAP);
    }
    stands_at(|| scene(EntityType::Cube, Vec3::new(10.0, 1.0, 10.0), -0.5, 0.0), 0.5 + GAP);
}

#[test]
fn a_player_dropped_from_a_height_lands_on_the_ground() {
    stands_at(|| plane(2.5), 0.5 + GAP);
}

#[test]
fn the_collider_of_a_stretched_object_is_as_large_as_the_object() {
    // Top of a floor 0.2 thick.
    stands_at(|| scene(EntityType::Cube, Vec3::new(10.0, 0.2, 10.0), 0.0, 1.0), 0.1 + 0.5 + GAP);
    // The Plane mesh is 2 wide, so at 3 it ends at 3.
    for (x, holds) in [(2.9, true), (3.6, false)] {
        let mut scene = scene(EntityType::Plane, Vec3::new(3.0, 1.0, 3.0), 0.0, 1.0);
        let player = scene.player;
        scene.app.world_mut().get_mut::<Transform>(player).unwrap().translation.x = x;
        assert_eq!(scene.play(&[]) > 0.0, holds, "a player at {x} on a ground that ends at 3");
    }
}

#[test]
fn a_plane_stretched_in_height_still_has_its_collider_on_the_surface() {
    stands_at(|| scene(EntityType::Plane, Vec3::splat(10.0), 0.0, 1.0), 0.5 + GAP);
}

#[test]
fn a_player_that_starts_against_a_wall_is_not_lifted_onto_it() {
    let mut scene = plane(0.5);
    scene.wall(Vec3::new(0.9, 0.5, 0.0), Vec3::ONE);
    let height = scene.play(&[0.05]);
    let x = scene.app.world().get::<Transform>(scene.player).unwrap().translation.x;
    assert!((height - 0.5 - GAP).abs() < 0.005, "height {height}");
    assert!((-0.13..-0.11).contains(&x), "x {x}");
}

#[test]
fn a_player_whose_head_touches_a_ceiling_stays_below_it() {
    let mut scene = plane(0.6);
    scene.wall(Vec3::new(0.0, 1.55, 0.0), Vec3::new(4.0, 1.0, 4.0));
    assert!((scene.play(&[0.05]) - 0.5 - GAP).abs() < 0.005);
}

#[test]
fn the_player_gets_its_controller_when_play_starts_between_the_two_lifecycles() {
    // Nothing orders the system that sets the mode against these two, and a WebGL2 build
    // ran it in between: "Character controller NOT attached", in every start (#10666).
    let mut app = App::new();
    app.insert_resource(EngineMode::Edit);
    app.add_systems(
        Update,
        (
            super::physics::manage_physics_lifecycle,
            |mut mode: ResMut<EngineMode>| *mode = EngineMode::Play,
            super::character_controller::manage_character_controller_lifecycle,
        )
            .chain(),
    );
    let player = app
        .world_mut()
        .spawn((
            Transform::default(),
            PhysicsData::default(),
            PhysicsEnabled,
            GameComponents { components: vec![GameComponentData::CharacterController(CharacterControllerData::default())] },
        ))
        .id();
    app.update();
    app.update();
    assert!(app.world().get::<KinematicCharacterController>(player).is_some());
    let skipped = &app.world().resource::<CharacterControllerDiagnostics>().skipped_without_collider;
    assert!(skipped.is_empty(), "no warning about a player that has physics: {skipped:?}");
}

#[test]
fn a_player_that_arrives_after_play_started_gets_its_physics() {
    // An exported game: the scene and Play are sent so close together that the objects
    // can come a frame later (#10666).
    let mut scene = plane(0.5);
    let player = scene.player;
    let world = scene.app.world_mut();
    let objects: Vec<Entity> = world.query_filtered::<Entity, With<PhysicsEnabled>>().iter(world).collect();
    let mut late = Vec::new();
    for entity in objects {
        let physics = world.get::<PhysicsData>(entity).unwrap().clone();
        let components = world.get::<GameComponents>(entity).cloned();
        let (kind, transform) = (*world.get::<EntityType>(entity).unwrap(), *world.get::<Transform>(entity).unwrap());
        late.push((entity == player, kind, transform, physics, components));
        world.despawn(entity);
    }
    scene.app.insert_resource(EngineMode::Play);
    scene.frame(0.1);
    for (is_player, kind, transform, physics, components) in late {
        let mut spawned = scene.app.world_mut().spawn((kind, transform, physics, PhysicsEnabled));
        if let Some(components) = components {
            spawned.insert(components);
        }
        let id = spawned.id();
        if is_player {
            scene.player = id;
        }
    }
    for _ in 0..120 {
        scene.frame(1.0 / 60.0);
    }
    assert!((scene.height() - 0.5 - GAP).abs() < 0.005, "height {}", scene.height());
    let skipped = &scene.app.world().resource::<CharacterControllerDiagnostics>().skipped_without_collider;
    assert!(skipped.is_empty(), "no warning about a player that has physics: {skipped:?}");
}

/// The size of the collider that Rapier really uses, after its own scaling.
fn collider_size(scene: &mut Scene, entity: Entity) -> Vec3 {
    scene.play(&[]);
    let handle = scene.app.world().get::<RapierColliderHandle>(entity).expect("no collider").0;
    let world = scene.app.world_mut();
    let colliders = world.query::<&RapierContextColliders>().single(world).unwrap();
    let aabb = colliders.colliders.get(handle).unwrap().compute_aabb();
    aabb.maxs - aabb.mins
}

#[test]
fn a_collider_is_as_large_as_the_object_for_each_shape_also_under_a_scaled_parent() {
    use ColliderShape::{Auto, Ball, Capsule, Cuboid, Cylinder};
    use EntityType as E;
    // The size of each mesh before stretching.
    let cases = [
        (E::Cube, Vec3::ONE, vec![Auto, Cuboid, Ball, Cylinder]),
        (E::Sphere, Vec3::ONE, vec![Auto, Cuboid, Ball]),
        (E::Cylinder, Vec3::ONE, vec![Auto, Cuboid, Cylinder]),
        (E::Cone, Vec3::ONE, vec![Auto, Cuboid]),
        (E::Capsule, Vec3::new(0.5, 1.5, 0.5), vec![Auto, Cuboid, Cylinder, Capsule]),
        (E::Torus, Vec3::new(1.0, 0.35, 1.0), vec![Auto, Cuboid]),
    ];
    // Stretched by itself, by its parent, and by both.
    for (own, parent) in [(4.0, 1.0), (1.0, 4.0), (2.0, 2.0)] {
        for (kind, mesh, shapes) in &cases {
            for shape in shapes {
                let mut scene = plane(0.5);
                let world = scene.app.world_mut();
                let group = world.spawn(Transform::from_xyz(50.0, 0.0, 0.0).with_scale(Vec3::splat(parent))).id();
                let object = world
                    .spawn((
                        *kind,
                        ChildOf(group),
                        Transform::from_scale(Vec3::splat(own)),
                        PhysicsData { body_type: RigidBodyKind::Fixed, collider_shape: shape.clone(), ..default() },
                        PhysicsEnabled,
                    ))
                    .id();
                let size = collider_size(&mut scene, object);
                assert!(
                    (size - *mesh * 4.0).abs().max_element() < 0.05,
                    "{kind:?} as {shape:?}, own {own}, parent {parent}: {size}, not {}",
                    *mesh * 4.0,
                );
            }
        }
    }
}

#[test]
fn an_object_stretched_in_one_direction_has_a_collider_stretched_in_that_direction() {
    use ColliderShape::{Ball, Capsule, Cuboid, Cylinder};
    for (kind, shape, mesh) in [
        (EntityType::Cube, Cuboid, Vec3::ONE),
        (EntityType::Sphere, Ball, Vec3::ONE),
        (EntityType::Cylinder, Cylinder, Vec3::ONE),
        (EntityType::Capsule, Capsule, Vec3::new(0.5, 1.5, 0.5)),
    ] {
        let mut scene = plane(0.5);
        let stretch = Vec3::new(4.0, 1.0, 2.0);
        let object = scene
            .app
            .world_mut()
            .spawn((
                kind,
                Transform::from_xyz(50.0, 0.0, 0.0).with_scale(stretch),
                PhysicsData { body_type: RigidBodyKind::Fixed, collider_shape: shape, ..default() },
                PhysicsEnabled,
            ))
            .id();
        let size = collider_size(&mut scene, object);
        // A stretched round shape is a hull of many faces, a little inside the true curve.
        assert!((size - mesh * stretch).abs().max_element() < 0.1, "{kind:?}: {size}, not {}", mesh * stretch);
    }
}

#[test]
fn the_plane_collider_keeps_its_depth_under_a_scaled_parent() {
    let mut scene = plane(0.5);
    let world = scene.app.world_mut();
    let group = world.spawn(Transform::from_xyz(50.0, 0.0, 0.0).with_scale(Vec3::splat(4.0))).id();
    let ground = world
        .spawn((
            EntityType::Plane,
            ChildOf(group),
            Transform::default(),
            PhysicsData { body_type: RigidBodyKind::Fixed, ..default() },
            PhysicsEnabled,
        ))
        .id();
    let size = collider_size(&mut scene, ground);
    assert!((size - Vec3::new(8.0, 0.2, 8.0)).abs().max_element() < 0.01, "{size}");
}

#[test]
fn a_capsule_player_stands_on_the_ground_and_not_in_it() {
    for shape in [ColliderShape::Auto, ColliderShape::Capsule] {
        let mut scene = plane(1.0);
        let player = scene.player;
        scene.app.world_mut().entity_mut(player).insert((
            EntityType::Capsule,
            PhysicsData { collider_shape: shape.clone(), ..default() },
        ));
        let y = scene.play(&[0.05]);
        assert!((y - 0.75 - GAP).abs() < 0.005, "{shape:?}: {y}");
    }
}

#[test]
fn an_object_deleted_in_the_frame_it_gets_its_physics_does_not_stop_the_engine() {
    let mut scene = plane(0.5);
    let world = scene.app.world_mut();
    let other = world.query_filtered::<Entity, With<PhysicsEnabled>>().iter(world).next().unwrap();
    let other_id = world.get::<EntityId>(other).unwrap().0.clone();
    world.entity_mut(scene.player).insert(super::physics::JointData {
        joint_type: super::physics::JointType::Fixed,
        connected_entity_id: other_id,
        anchor_self: [0.0; 3],
        anchor_other: [0.0; 3],
        axis: [0.0, 1.0, 0.0],
        limits: None,
        motor: None,
    });
    // Its despawn is applied before the inserts, whose systems still saw the object.
    let player = scene.player;
    scene.app.add_systems(
        Update,
        (move |mut commands: Commands, mode: Res<EngineMode>| {
            if *mode == EngineMode::Play {
                commands.entity(player).try_despawn();
            }
        })
        .before(super::physics::manage_physics_lifecycle)
        .ambiguous_with_all(),
    );
    scene.app.edit_schedule(Update, |schedule| {
        schedule.set_build_settings(bevy::ecs::schedule::ScheduleBuildSettings {
            auto_insert_apply_deferred: false,
            ..default()
        });
    });
    scene.app.insert_resource(EngineMode::Play);
    scene.frame(1.0 / 60.0);
    assert!(scene.app.world().get_entity(player).is_err());
}

#[test]
fn a_small_fast_ball_does_not_pass_through_a_plane() {
    // Which heights went wrong depended on where the ball was at the last step.
    let through: Vec<i32> = (0..10)
        .filter(|i| {
            let mut scene = plane(0.5);
            let ball = scene
                .app
                .world_mut()
                .spawn((
                    EntityType::Sphere,
                    Transform::from_xyz(5.0, 20.0 + *i as f32 * 0.04, 0.0).with_scale(Vec3::splat(0.1)),
                    PhysicsData::default(),
                    PhysicsEnabled,
                ))
                .id();
            scene.play(&[]);
            scene.app.world().get::<Transform>(ball).unwrap().translation.y < 0.0
        })
        .collect();
    assert!(through.is_empty(), "went through: {through:?}");
}

/// Where an object is that is moved to `to` during Play, a second later.
fn moved(scene: &mut Scene, object: Entity, to: Vec3) -> Vec3 {
    scene.play(&[]);
    scene.app.world_mut().get_mut::<Transform>(object).unwrap().translation = to;
    for _ in 0..60 {
        scene.frame(1.0 / 60.0);
    }
    scene.app.world().get::<Transform>(object).unwrap().translation
}

#[test]
fn a_script_can_move_the_player_past_a_wall_and_below_a_floor() {
    // `forge.setPosition` and a respawn write the Transform, as `moved` does.
    let mut scene = plane(1.0);
    scene.wall(Vec3::new(4.0, 2.0, 0.0), Vec3::new(1.0, 4.0, 8.0));
    let player = scene.player;
    let at = moved(&mut scene, player, Vec3::new(8.0, 1.0, 0.0));
    assert!((at - Vec3::new(8.0, 0.5 + GAP, 0.0)).length() < 0.01, "{at}");

    let mut scene = plane(1.0);
    scene.wall(Vec3::new(0.0, -10.0, 0.0), Vec3::new(4.0, 1.0, 4.0));
    let player = scene.player;
    let at = moved(&mut scene, player, Vec3::new(0.0, -8.0, 0.0));
    assert!((at - Vec3::new(0.0, -9.0 + GAP, 0.0)).length() < 0.01, "{at}");
}

#[test]
fn a_script_can_move_a_loose_crate_through_a_wall() {
    let mut scene = plane(1.0);
    scene.wall(Vec3::new(4.0, 2.0, 0.0), Vec3::new(1.0, 4.0, 8.0));
    let crate_ = scene
        .app
        .world_mut()
        .spawn((EntityType::Cube, Transform::from_xyz(2.0, 0.6, 3.0), PhysicsData::default(), PhysicsEnabled))
        .id();
    let at = moved(&mut scene, crate_, Vec3::new(8.0, 0.6, 3.0));
    assert!((at - Vec3::new(8.0, 0.5, 3.0)).length() < 0.05, "{at}");
}

#[test]
fn a_teleporter_takes_the_player_past_a_wall() {
    use super::game_components::{system_teleporter, TeleporterData};
    let mut scene = plane(1.0);
    scene.wall(Vec3::new(4.0, 2.0, 0.0), Vec3::new(1.0, 4.0, 8.0));
    scene.app.add_systems(Update, system_teleporter);
    scene.app.world_mut().spawn((
        EntityId("gate".into()),
        Transform::from_xyz(0.0, 0.5, 3.0),
        GameComponents {
            components: vec![GameComponentData::Teleporter(TeleporterData {
                target_position: [8.0, 1.0, 0.0],
                cooldown_secs: 1.0,
            })],
        },
    ));
    scene.play(&[]);
    let touch = ("gate".to_string(), "player".to_string());
    scene.app.world_mut().resource_mut::<GameComponentRuntime>().active_collisions.insert(touch);
    scene.frame(1.0 / 60.0);
    scene.app.world_mut().resource_mut::<GameComponentRuntime>().active_collisions.clear();
    for _ in 0..60 {
        scene.frame(1.0 / 60.0);
    }
    let at = scene.app.world().get::<Transform>(scene.player).unwrap().translation;
    assert!((at - Vec3::new(8.0, 0.5 + GAP, 0.0)).length() < 0.01, "{at}");
}

/// A crate that slides and turns on the ground.
fn sliding_crate(scene: &mut Scene) -> Entity {
    let crate_ = scene
        .app
        .world_mut()
        .spawn((
            EntityType::Cube,
            Transform::from_xyz(3.0, 0.5, 3.0),
            PhysicsData { friction: 0.0, ..default() },
            PhysicsEnabled,
        ))
        .id();
    scene.play(&[]);
    scene.app.world_mut().entity_mut(crate_).insert(ExternalImpulse {
        impulse: Vec3::new(-3.0, 0.0, 0.0),
        torque_impulse: Vec3::new(0.0, 0.3, 0.0),
    });
    for _ in 0..5 {
        scene.frame(1.0 / 60.0);
    }
    crate_
}

fn place(scene: &Scene, object: Entity) -> Transform {
    *scene.app.world().get::<Transform>(object).unwrap()
}

#[test]
fn an_object_that_is_put_back_stays_there() {
    let mut scene = plane(1.0);
    let crate_ = sliding_crate(&mut scene);
    assert!(place(&scene, crate_).translation.x < 2.9, "it slides");

    let back = Transform::from_xyz(-4.0, 0.5, 3.0);
    *scene.app.world_mut().get_mut::<Transform>(crate_).unwrap() = back;
    for _ in 0..60 {
        scene.frame(1.0 / 60.0);
    }
    let now = place(&scene, crate_);
    assert!((now.translation - back.translation).length() < 0.02, "{}", now.translation);
    assert!(now.rotation.angle_between(back.rotation) < 0.02, "it does not turn either");
}

#[test]
fn an_object_that_is_put_back_and_pushed_in_the_same_frame_moves() {
    let mut scene = plane(1.0);
    let crate_ = sliding_crate(&mut scene);
    scene.app.world_mut().entity_mut(crate_).insert((
        Transform::from_xyz(-4.0, 0.5, 3.0),
        ExternalImpulse { impulse: Vec3::new(0.0, 0.0, -2.0), torque_impulse: Vec3::ZERO },
    ));
    for _ in 0..30 {
        scene.frame(1.0 / 60.0);
    }
    let at = place(&scene, crate_).translation;
    assert!((at.x + 4.0).abs() < 0.02 && at.z < 2.5, "only the new push counts: {at}");
}

#[test]
fn an_object_that_a_script_moves_in_every_frame_still_falls() {
    // Slow, and faster than the jump that counts as a teleport.
    for step in [0.05, 0.8] {
        let mut scene = plane(1.0);
        let crate_ = scene
            .app
            .world_mut()
            .spawn((EntityType::Cube, Transform::from_xyz(100.0, 50.0, 0.0), PhysicsData::default(), PhysicsEnabled))
            .id();
        scene.app.insert_resource(EngineMode::Play);
        for _ in 0..61 {
            scene.app.world_mut().get_mut::<Transform>(crate_).unwrap().translation.x += step;
            scene.frame(1.0 / 60.0);
        }
        // Half of 9.81 in one second, less the first frame.
        let fallen = 50.0 - place(&scene, crate_).translation.y;
        assert!((4.5..5.3).contains(&fallen), "step {step}: fell {fallen}");
    }
}

/// `cargo test --release -- --ignored --nocapture cost_of`. A measurement, not a check.
#[test]
#[ignore = "measures time"]
fn cost_of_continuous_collision_detection() {
    for (label, on) in [("off", false), ("on", true), ("off", false), ("on", true)] {
        let mut scene = scene(EntityType::Plane, Vec3::new(40.0, 1.0, 40.0), 0.0, 1.0);
        let boxes: Vec<Entity> = (0..200)
            .map(|i| {
                let at = Vec3::new((i % 10) as f32 * 1.5 - 7.0, 12.0 + (i / 10) as f32 * 1.5, (i % 7) as f32 - 3.0);
                scene
                    .app
                    .world_mut()
                    .spawn((EntityType::Cube, Transform::from_translation(at), PhysicsData::default(), PhysicsEnabled))
                    .id()
            })
            .collect();
        scene.app.insert_resource(EngineMode::Play);
        scene.frame(1.0 / 60.0);
        for entity in boxes {
            scene.app.world_mut().entity_mut(entity).insert(Ccd { enabled: on });
        }
        let start = std::time::Instant::now();
        for _ in 0..300 {
            scene.frame(1.0 / 60.0);
        }
        println!("COST {label}: {:.3} ms a frame", start.elapsed().as_secs_f64() * 1000.0 / 300.0);
    }
}

/// #10810. Without the guard, the numbers of one body make the others fall through the ground.
#[test]
fn an_impossible_force_puts_its_object_back_and_leaves_the_others_alone() {
    let run = |disturb: fn(&mut World, Entity)| {
        let mut scene = plane(0.5);
        let [broken, other] = [3.0, -5.0].map(|x| {
            let place = Transform::from_xyz(x, 5.0, 0.0);
            scene.app.world_mut().spawn((EntityId(x.to_string()), EntityType::Cube, place, PhysicsData::default(), PhysicsEnabled)).id()
        });
        scene.app.insert_resource(EngineMode::Play);
        for _ in 0..5 {
            scene.frame(1.0 / 60.0);
        }
        let before = place(&scene, broken);
        disturb(scene.app.world_mut(), broken);
        scene.frame(1.0 / 60.0);
        let after = place(&scene, broken);
        for _ in 0..90 {
            scene.frame(1.0 / 60.0);
        }
        (before, after, place(&scene, broken), place(&scene, other), scene.height())
    };
    let (.., undisturbed, player) = run(|_, _| {});
    let disturbances: [fn(&mut World, Entity); 4] = [
        |world, body| world.get_mut::<Transform>(body).unwrap().translation.y = f32::NAN,
        |world, body| world.get_mut::<Transform>(body).unwrap().scale.x = f32::INFINITY,
        |world, body| drop(world.entity_mut(body).insert(Velocity::linear(Vec3::splat(f32::NAN)))),
        |world, body| drop(world.entity_mut(body).insert(ExternalForce { force: Vec3::splat(f32::MAX), torque: Vec3::splat(f32::MAX) })),
    ];
    for (i, disturb) in disturbances.into_iter().enumerate() {
        let (before, after, end, other, height) = run(disturb);
        assert_eq!(after, before, "{i}: it goes back at once");
        assert!((0.9..1.2).contains(&end.translation.y), "{i}: it falls on from there and lands: {end:?}");
        assert_eq!((other, height), (undisturbed, player), "{i}");
    }
}

/// The slowed game of #10781, in which the player sank. The clock gives a frame 0.25 s at most.
#[test]
fn a_player_in_a_game_with_one_frame_a_second_stays_on_the_ground() {
    let mut scene = plane(0.5);
    scene.app.insert_resource(EngineMode::Play);
    for step in 0..60 {
        scene.frame(1.0);
        // A script moves it, as the runner does.
        scene.app.world_mut().get_mut::<Transform>(scene.player).unwrap().translation.x = (step % 10) as f32 * 0.4;
        let height = scene.height();
        assert!(step < 3 || (0.5..0.55).contains(&height), "step {step}: {height}");
    }
}
