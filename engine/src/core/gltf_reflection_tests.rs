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
