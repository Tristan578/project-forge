//! Importing a model needs every type that a glTF scene can hold to be registered.

use std::collections::BTreeMap;

use bevy::animation::{AnimatedBy, AnimationPlayer, AnimationTargetId};
use bevy::camera::primitives::Aabb;
use bevy::camera::visibility::{DynamicSkinnedMeshBounds, NoFrustumCulling};
use bevy::ecs::reflect::ReflectComponent;
use bevy::gltf::{GltfExtras, GltfMaterialExtras, GltfMaterialName, GltfMeshExtras, GltfMeshName, GltfSceneExtras, GltfSceneName};
use bevy::mesh::morph::{MeshMorphWeights, MorphWeights};
use bevy::mesh::skinning::SkinnedMesh;
use bevy::prelude::*;

/// Bevy copies a loaded model into the scene by reflection, and panics on a component
/// type that it does not know. That stops the engine for good. The types are registered by
/// the `reflect_auto_register` feature, which `default-features = false` turns off.
///
/// What Bevy's loader spawns is written by hand here, so compare it with the `insert` and
/// `spawn` calls in `bevy_gltf`'s `loader/mod.rs` on each upgrade. What those components
/// require (`Cascades`, `Frustum` and more) is found in the world. `MeshMaterial3d` is
/// generic, so Bevy's `MaterialPlugin` registers it instead.
#[test]
fn every_component_of_a_model_is_known_to_reflection() {
    let mut world = World::new();
    let node = world
        .spawn((
            Transform::default(),
            Visibility::default(),
            Name::new("node"),
            AnimationPlayer::default(),
            AnimationTargetId::from_name(&Name::new("node")),
            MorphWeights::default(),
            GltfExtras::default(),
            GltfSceneExtras::default(),
            GltfSceneName::default(),
        ))
        .id();
    world.entity_mut(node).insert(AnimatedBy(node)).with_child((
        Mesh3d::default(),
        Aabb::default(),
        SkinnedMesh::default(),
        DynamicSkinnedMeshBounds,
        NoFrustumCulling,
        MeshMorphWeights::Reference(node),
        GltfMeshExtras::default(),
        GltfMeshName::default(),
        GltfMaterialExtras::default(),
        GltfMaterialName::default(),
    ));
    world.spawn(PointLight::default());
    world.spawn(SpotLight::default());
    world.spawn(DirectionalLight::default());
    world.spawn((Camera3d::default(), Projection::default()));

    let mut components = BTreeMap::new();
    for entity in world.query::<EntityRef>().iter(&world) {
        for id in entity.archetype().iter_components() {
            let info = world.components().get_info(id).expect("a component of this world");
            components.insert(info.type_id().expect("a Rust type"), info.name().to_string());
        }
    }
    // What is spawned above, and what it requires.
    assert!(components.len() > 35, "found only {}", components.len());

    let app = App::new();
    let registry = app.world().resource::<AppTypeRegistry>().read();
    let missing: Vec<&String> = components
        .iter()
        .filter(|(id, _)| registry.get_type_data::<ReflectComponent>(**id).is_none())
        .map(|(_, name)| name)
        .collect();
    assert!(missing.is_empty(), "not registered: {missing:?}");
}

/// #11123 measurement only: the actual Bevy WorldAsset spawner, transform
/// propagation and recursive despawn are exercised on a 1 MiB native stack.
/// The asset world is synthetic; this is NOT a glTF loader or renderer test.
/// Pair these depths with the real WebAssembly glTF browser measurements.
#[test]
fn nested_world_assets_survive_a_bounded_native_stack() {
    for (owner_levels, node_levels) in [(1, 1), (16, 16), (16, 32), (16, 64)] {
        std::thread::Builder::new()
            .stack_size(1024 * 1024)
            .spawn(move || {
                use bevy::world_serialization::{WorldAsset, WorldAssetRoot};

                let mut app = super::schedule_smoke::build_full_app();
                app.update();

                // The current Bevy glTF loader adds an asset scene root above
                // the node chain, then a primitive leaf below its mesh node.
                let mut asset_world = World::new();
                let mut asset_parent = asset_world
                    .spawn((Name::new("asset scene"), Transform::default(), Visibility::default()))
                    .id();
                for _ in 0..node_levels {
                    asset_parent = asset_world.spawn((
                        Name::new("asset node"), Transform::default(), Visibility::default(),
                        ChildOf(asset_parent),
                    )).id();
                }
                asset_world.spawn((
                    Name::new("primitive leaf"), Transform::default(), Visibility::default(),
                    ChildOf(asset_parent),
                ));
                let asset = app.world_mut().resource_mut::<Assets<WorldAsset>>()
                    .add(WorldAsset::new(asset_world));

                let outer = app.world_mut().spawn((
                    Name::new("owner"), Transform::default(), Visibility::default(),
                )).id();
                let mut owner = outer;
                for _ in 1..owner_levels {
                    owner = app.world_mut().spawn((
                        Name::new("owner"), Transform::default(), Visibility::default(),
                        ChildOf(owner),
                    )).id();
                }
                let model = app.world_mut().spawn((
                    Name::new("model"), Transform::default(), Visibility::default(),
                    ChildOf(owner),
                )).id();
                let wrapper = app.world_mut().spawn((
                    WorldAssetRoot(asset), Transform::default(), Visibility::default(),
                    ChildOf(model),
                )).id();

                for _ in 0..5 {
                    app.update();
                }
                assert!(app.world().get::<bevy::world_serialization::WorldInstance>(wrapper).is_some());
                let mut actual = Vec::new();
                let mut next = vec![(outer, 1usize)];
                let mut depth = 0;
                while let Some((entity, level)) = next.pop() {
                    depth = depth.max(level);
                    actual.push(entity);
                    if let Some(children) = app.world().get::<Children>(entity) {
                        next.extend(children.iter().map(|child| (child, level + 1)));
                    }
                }
                let expected = owner_levels + 1 + 1 + 1 + node_levels + 1;
                assert_eq!(depth, expected, "actual attached hierarchy");
                assert_eq!(actual.len(), expected, "all entities instantiated");
                app.world_mut().entity_mut(outer).insert(Visibility::Hidden);
                app.update();
                app.world_mut().despawn(outer);
                app.update();
                assert!(actual.iter().all(|entity| app.world().get_entity(*entity).is_err()));
                // The schedule must continue, not just return from despawn.
                app.update();
                eprintln!("measurement owner={owner_levels} nodes={node_levels} actual={depth} stack=1048576");
            }).unwrap().join().unwrap();
    }
}
