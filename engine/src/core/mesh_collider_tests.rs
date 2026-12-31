//! With the real Rapier and the engine's own lifecycle, because both take part in the size.

use std::time::Duration;

use bevy::mesh::skinning::{SkinnedMesh, SkinnedMeshInverseBindposes};
use bevy::prelude::*;
use bevy::time::TimeUpdateStrategy;
use bevy_rapier3d::prelude::*;

use crate::core::asset_manager::{AssetKind, AssetRef, GltfSceneSpawned};
use crate::core::engine_mode::EngineMode;
use crate::core::entity_id::EntityId;
use crate::core::pending_commands::EntityType;
use crate::core::physics::{add_lifecycle_systems, ColliderShape, PhysicsData, PhysicsEnabled, RigidBodyKind};
use crate::core::terrain::{build_terrain_mesh, TerrainMeshData};

fn game() -> App {
    let mut app = App::new();
    app.add_plugins((MinimalPlugins, TransformPlugin, RapierPhysicsPlugin::<NoUserData>::default()))
        .insert_resource(EngineMode::Play)
        .insert_resource(TimeUpdateStrategy::ManualDuration(Duration::from_secs_f32(1.0 / 60.0)))
        .init_resource::<Assets<Mesh>>()
        .init_resource::<Assets<SkinnedMeshInverseBindposes>>();
    add_lifecycle_systems(&mut app);
    app.finish();
    app.cleanup();
    app
}

fn object(app: &mut App, kind: EntityType, body_type: RigidBodyKind, collider_shape: ColliderShape) -> Entity {
    let physics = PhysicsData { body_type, collider_shape, ..default() };
    app.world_mut().spawn((EntityId(format!("{kind:?}")), kind, Transform::default(), physics, PhysicsEnabled)).id()
}

/// A node of an imported model, as the glTF scene makes it: without an id.
fn node(app: &mut App, parent: Entity, place: Transform, mesh: impl Into<Mesh>) -> Entity {
    let mesh = app.world_mut().resource_mut::<Assets<Mesh>>().add(mesh);
    app.world_mut().spawn((ChildOf(parent), place, Mesh3d(mesh))).id()
}

/// The lowest and the highest corner of the collider after one frame.
fn bounds(app: &mut App, object: Entity) -> Option<(Vec3, Vec3)> {
    app.update();
    let handle = app.world().get::<RapierColliderHandle>(object)?.0;
    let world = app.world_mut();
    let colliders = world.query::<&RapierContextColliders>().single(world).unwrap();
    let aabb = colliders.colliders.get(handle).unwrap().compute_aabb();
    Some((aabb.mins, aabb.maxs))
}

#[track_caller]
fn assert_bounds(found: Option<(Vec3, Vec3)>, low: Vec3, high: Vec3) {
    let (found_low, found_high) = found.expect("no collider");
    let off = (found_low - low).abs().max((found_high - high).abs()).max_element();
    assert!(off < 0.02, "{found_low} to {found_high}, not {low} to {high}");
}

#[test]
fn every_shape_is_as_large_as_an_imported_model_and_where_it_is() {
    use ColliderShape as Shape;
    for shape in [Shape::Auto, Shape::Hull, Shape::Exact, Shape::Cuboid, Shape::Cylinder, Shape::Capsule] {
        let mut app = game();
        let model = object(&mut app, EntityType::GltfModel, RigidBodyKind::Fixed, shape);
        // The origin at the feet, as in most models of characters, and a size given by a node.
        let scene = app.world_mut().spawn((ChildOf(model), Transform::from_scale(Vec3::splat(2.0)))).id();
        node(&mut app, scene, Transform::from_xyz(0.0, 0.5, 0.0), Cuboid::new(0.4, 1.0, 0.4));
        // An object of its own under the model does not count.
        let hat = node(&mut app, model, Transform::from_xyz(0.0, 9.0, 0.0), Cuboid::default());
        app.world_mut().entity_mut(hat).insert(EntityId("hat".into()));
        app.world_mut().get_mut::<Transform>(model).unwrap().scale = Vec3::splat(3.0);
        assert_bounds(bounds(&mut app, model), Vec3::new(-1.2, 0.0, -1.2), Vec3::new(1.2, 6.0, 1.2));
    }
}

#[test]
fn a_built_mesh_has_a_collider_of_its_own_size() {
    for kind in [EntityType::CsgResult, EntityType::ProceduralMesh] {
        let mut app = game();
        let built = object(&mut app, kind, RigidBodyKind::Fixed, ColliderShape::Auto);
        let mesh = app.world_mut().resource_mut::<Assets<Mesh>>().add(Cuboid::new(4.0, 2.0, 1.0));
        app.world_mut().entity_mut(built).insert(Mesh3d(mesh));
        assert_bounds(bounds(&mut app, built), Vec3::new(-2.0, -1.0, -0.5), Vec3::new(2.0, 1.0, 0.5));
    }
}

/// A house of a floor and a roof. Something dropped inside lands on the floor.
fn drop_in_a_house(shape: ColliderShape, body: RigidBodyKind) -> f32 {
    let mut app = game();
    let house = object(&mut app, EntityType::GltfModel, body, shape);
    for y in [0.0, 5.0] {
        node(&mut app, house, Transform::from_xyz(0.0, y, 0.0), Cuboid::new(8.0, 0.2, 8.0));
    }
    let ball = object(&mut app, EntityType::Sphere, RigidBodyKind::Dynamic, ColliderShape::Auto);
    app.world_mut().entity_mut(ball).insert(Transform::from_xyz(0.0, 2.0, 0.0));
    for _ in 0..180 {
        app.update();
    }
    app.world().get::<Transform>(ball).unwrap().translation.y
}

#[test]
fn an_exact_house_has_an_inside_and_a_hull_has_none() {
    for body in [RigidBodyKind::Fixed, RigidBodyKind::KinematicPosition] {
        let height = drop_in_a_house(ColliderShape::Exact, body);
        assert!((height - 0.6).abs() < 0.05, "{height}");
    }
    let height = drop_in_a_house(ColliderShape::Hull, RigidBodyKind::Fixed);
    assert!((height - 0.6).abs() > 0.5, "{height}");
}

#[test]
fn an_exact_object_that_falls_lands_on_an_exact_ground() {
    let mut app = game();
    let ground = object(&mut app, EntityType::GltfModel, RigidBodyKind::Fixed, ColliderShape::Exact);
    node(&mut app, ground, Transform::default(), Cuboid::new(20.0, 1.0, 20.0));
    let stone = object(&mut app, EntityType::GltfMesh, RigidBodyKind::Dynamic, ColliderShape::Exact);
    node(&mut app, stone, Transform::default(), Cuboid::default());
    app.world_mut().get_mut::<Transform>(stone).unwrap().translation.y = 2.0;
    for _ in 0..180 {
        app.update();
    }
    let height = app.world().get::<Transform>(stone).unwrap().translation.y;
    assert!((height - 1.0).abs() < 0.05, "{height}");
}

#[test]
fn a_model_gets_its_body_when_its_meshes_are_there() {
    let mut app = game();
    let model = object(&mut app, EntityType::GltfModel, RigidBodyKind::Fixed, ColliderShape::Auto);
    let asset = AssetRef { asset_id: "a".into(), asset_name: "a".into(), asset_type: AssetKind::GltfModel };
    app.world_mut().entity_mut(model).insert(asset);
    assert!(bounds(&mut app, model).is_none(), "the file is not opened yet");
    let scene = app.world_mut().spawn((ChildOf(model), Transform::default())).id();
    app.world_mut().entity_mut(model).insert(GltfSceneSpawned);
    assert!(bounds(&mut app, model).is_none(), "the scene is still empty");
    node(&mut app, scene, Transform::default(), Cuboid::new(2.0, 4.0, 2.0));
    assert_bounds(bounds(&mut app, model), Vec3::new(-1.0, -2.0, -1.0), Vec3::new(1.0, 2.0, 1.0));

    // The file is gone: a box stands in for it, as before.
    let lost = object(&mut app, EntityType::GltfMesh, RigidBodyKind::Fixed, ColliderShape::Auto);
    app.world_mut().entity_mut(lost).insert(GltfSceneSpawned);
    assert_bounds(bounds(&mut app, lost), Vec3::splat(-0.5), Vec3::splat(0.5));
}

#[test]
fn a_model_with_bones_is_measured_where_its_bones_put_it() {
    let mut app = game();
    let model = object(&mut app, EntityType::GltfModel, RigidBodyKind::Fixed, ColliderShape::Auto);
    // The mesh is in centimetres, and the bone turns that into metres.
    let bone = app.world_mut().spawn((ChildOf(model), Transform::from_xyz(0.0, 1.0, 0.0))).id();
    let bind = Mat4::from_scale(Vec3::splat(0.01));
    let binds = app.world_mut().resource_mut::<Assets<SkinnedMeshInverseBindposes>>().add(vec![bind]);
    let skin = node(&mut app, model, Transform::from_xyz(7.0, 7.0, 7.0), Cuboid::new(50.0, 200.0, 50.0));
    app.world_mut().entity_mut(skin).insert(SkinnedMesh { inverse_bindposes: binds, joints: vec![bone] });
    assert_bounds(bounds(&mut app, model), Vec3::new(-0.25, 0.0, -0.25), Vec3::new(0.25, 2.0, 0.25));
}

#[test]
fn a_round_a_flat_and_a_broken_mesh_do_not_stop_the_engine() {
    let mut app = game();
    let round = object(&mut app, EntityType::GltfMesh, RigidBodyKind::Fixed, ColliderShape::Auto);
    node(&mut app, round, Transform::default(), Sphere::new(1.0).mesh().uv(256, 128));
    assert_bounds(bounds(&mut app, round), Vec3::NEG_ONE, Vec3::ONE);

    let flat = object(&mut app, EntityType::GltfMesh, RigidBodyKind::Fixed, ColliderShape::Auto);
    node(&mut app, flat, Transform::default(), Plane3d::default().mesh().size(4.0, 4.0));
    assert_bounds(bounds(&mut app, flat), Vec3::new(-2.0, 0.0, -2.0), Vec3::new(2.0, 0.0, 2.0));

    for shape in [ColliderShape::Auto, ColliderShape::Exact, ColliderShape::Cuboid] {
        let broken = object(&mut app, EntityType::GltfMesh, RigidBodyKind::Fixed, shape);
        let mut mesh = Mesh::from(Cuboid::default());
        if let Some(bevy::mesh::VertexAttributeValues::Float32x3(points)) = mesh.attribute_mut(Mesh::ATTRIBUTE_POSITION) {
            points[0] = [f32::NAN; 3];
        }
        mesh.insert_indices(bevy::mesh::Indices::U32(vec![0, 1, 2, 4, 5, 6, 7, 8, 900]));
        node(&mut app, broken, Transform::default(), mesh);
        let (low, high) = bounds(&mut app, broken).expect("no collider");
        assert!(low.is_finite() && high.is_finite(), "{low} {high}");
    }
}

/// A terrain of 20 by 20 that rises from the west to a height of 9 in the east, and has a pit in the north west.
fn terrain(app: &mut App, body: RigidBodyKind, shape: ColliderShape) -> Entity {
    let heights = (0..100).map(|i| if i == 11 { -4.0 } else { (i % 10) as f32 }).collect();
    let ground = TerrainMeshData { heights, resolution: 10, size: 20.0 };
    let terrain = object(app, EntityType::Terrain, body, shape);
    let mesh = build_terrain_mesh(&ground.heights, ground.resolution, ground.size);
    let mesh = app.world_mut().resource_mut::<Assets<Mesh>>().add(mesh);
    app.world_mut().entity_mut(terrain).insert((ground, Mesh3d(mesh)));
    terrain
}

#[test]
fn a_ball_lies_on_the_hill_of_a_terrain_where_the_hill_is_seen() {
    // Physics switched on in the inspector means a dynamic body, and ground must not fall.
    for body in [RigidBodyKind::Fixed, RigidBodyKind::Dynamic] {
        for shape in [ColliderShape::Auto, ColliderShape::Exact] {
            let mut app = game();
            let ground = terrain(&mut app, body.clone(), shape);
            let ball = object(&mut app, EntityType::Sphere, RigidBodyKind::Dynamic, ColliderShape::Auto);
            let physics = PhysicsData {
                lock_translation_x: true,
                lock_translation_z: true,
                ..app.world().get::<PhysicsData>(ball).unwrap().clone()
            };
            app.world_mut().entity_mut(ball).insert((physics, Transform::from_xyz(5.0, 9.0, 6.0)));
            for _ in 0..240 {
                app.update();
            }
            // The slope is 4.5 high in the middle and rises 0.45 for each unit to the east.
            let height = app.world().get::<Transform>(ball).unwrap().translation.y;
            let on_slope = 4.5 + 5.0 * 0.45 + 0.5 * (1.0_f32 + 0.45 * 0.45).sqrt();
            assert!((height - on_slope).abs() < 0.05, "{height}, not {on_slope}, on {body:?} ground");
            assert_eq!(app.world().get::<Transform>(ground).unwrap().translation.y, 0.0);
        }
    }
}

#[test]
fn a_terrain_collides_over_its_whole_size_in_every_shape() {
    for shape in [ColliderShape::Auto, ColliderShape::Exact, ColliderShape::Hull, ColliderShape::Cuboid] {
        let mut app = game();
        let ground = terrain(&mut app, RigidBodyKind::Fixed, shape);
        app.world_mut().get_mut::<Transform>(ground).unwrap().scale = Vec3::new(2.0, 1.0, 1.0);
        assert_bounds(bounds(&mut app, ground), Vec3::new(-20.0, -4.0, -10.0), Vec3::new(20.0, 9.0, 10.0));
    }
}

#[test]
fn a_terrain_that_can_not_be_drawn_does_not_stop_the_engine() {
    for (heights, resolution, size) in [
        (vec![0.0; 3], 2, 10.0),
        (vec![], 0, 10.0),
        (vec![0.0], 1, 10.0),
        (vec![0.0; 4], 2, 0.0),
        (vec![0.0, f32::NAN, 0.0, 0.0], 2, 10.0),
        (vec![], 65_536, 10.0),
    ] {
        let mut app = game();
        let ground = object(&mut app, EntityType::Terrain, RigidBodyKind::Fixed, ColliderShape::Auto);
        app.world_mut().entity_mut(ground).insert(TerrainMeshData { heights, resolution, size });
        assert_bounds(bounds(&mut app, ground), Vec3::splat(-0.5), Vec3::splat(0.5));
    }
}
