//! Importing a model needs every type that a glTF scene can hold to be registered.

use bevy::prelude::*;

/// Bevy copies a loaded model into the scene by reflection, and panics on a component
/// type that it does not know. That stops the engine for good. The types are registered by
/// the `reflect_auto_register` feature, which `default-features = false` turns off.
/// `MeshMaterial3d` is generic, so Bevy's `MaterialPlugin` registers it instead.
#[test]
fn every_component_of_a_model_is_known_to_reflection() {
    use bevy::animation::{AnimatedBy, AnimationPlayer, AnimationTargetId};
    use bevy::camera::primitives::Aabb;
    use bevy::ecs::reflect::ReflectComponent;
    use bevy::gltf::{GltfExtras, GltfMaterialExtras, GltfMaterialName, GltfMeshExtras, GltfMeshName, GltfSceneExtras, GltfSceneName};
    use bevy::mesh::morph::{MeshMorphWeights, MorphWeights};
    use bevy::mesh::skinning::SkinnedMesh;
    use std::any::{type_name, TypeId};

    let app = App::new();
    let registry = app.world().resource::<AppTypeRegistry>().read();
    let missing: Vec<&str> = [
        (TypeId::of::<Transform>(), type_name::<Transform>()),
        (TypeId::of::<GlobalTransform>(), type_name::<GlobalTransform>()),
        (TypeId::of::<Visibility>(), type_name::<Visibility>()),
        (TypeId::of::<InheritedVisibility>(), type_name::<InheritedVisibility>()),
        (TypeId::of::<ViewVisibility>(), type_name::<ViewVisibility>()),
        (TypeId::of::<ChildOf>(), type_name::<ChildOf>()),
        (TypeId::of::<Children>(), type_name::<Children>()),
        (TypeId::of::<Name>(), type_name::<Name>()),
        (TypeId::of::<Mesh3d>(), type_name::<Mesh3d>()),
        (TypeId::of::<Aabb>(), type_name::<Aabb>()),
        (TypeId::of::<SkinnedMesh>(), type_name::<SkinnedMesh>()),
        (TypeId::of::<MorphWeights>(), type_name::<MorphWeights>()),
        (TypeId::of::<MeshMorphWeights>(), type_name::<MeshMorphWeights>()),
        (TypeId::of::<AnimationPlayer>(), type_name::<AnimationPlayer>()),
        (TypeId::of::<AnimationTargetId>(), type_name::<AnimationTargetId>()),
        (TypeId::of::<AnimatedBy>(), type_name::<AnimatedBy>()),
        (TypeId::of::<PointLight>(), type_name::<PointLight>()),
        (TypeId::of::<SpotLight>(), type_name::<SpotLight>()),
        (TypeId::of::<DirectionalLight>(), type_name::<DirectionalLight>()),
        (TypeId::of::<GltfExtras>(), type_name::<GltfExtras>()),
        (TypeId::of::<GltfSceneExtras>(), type_name::<GltfSceneExtras>()),
        (TypeId::of::<GltfSceneName>(), type_name::<GltfSceneName>()),
        (TypeId::of::<GltfMeshExtras>(), type_name::<GltfMeshExtras>()),
        (TypeId::of::<GltfMeshName>(), type_name::<GltfMeshName>()),
        (TypeId::of::<GltfMaterialExtras>(), type_name::<GltfMaterialExtras>()),
        (TypeId::of::<GltfMaterialName>(), type_name::<GltfMaterialName>()),
    ]
    .into_iter()
    .filter(|(id, _)| registry.get_type_data::<ReflectComponent>(*id).is_none())
    .map(|(_, name)| name)
    .collect();
    assert!(missing.is_empty(), "not registered: {missing:?}");
}
