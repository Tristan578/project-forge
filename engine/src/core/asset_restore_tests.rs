use std::path::Path;

use base64::Engine as _;
use bevy::prelude::*;
use bevy::render::render_resource::TextureFormat;

use super::*;
use crate::core::asset_manager::AssetKind;

const ID: &str = "4ec30cf9-d98f-4e67-86d9-470a6cdbbe09";
const OTHER_ID: &str = "0c5b7f0e-3f55-4b0a-9d3b-2b0f6f1f6a11";
/// The same 1x1 PNG as in `asset_import_guard_decoder_tests.rs`.
const PNG: &str = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const GLTF: &str = r#"{"asset":{"version":"2.0"}}"#;

fn encode(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

fn glb() -> Vec<u8> {
    let json = format!("{GLTF:<28}");
    let mut bytes = b"glTF".to_vec();
    for number in [2, 20 + json.len() as u32, json.len() as u32] {
        bytes.extend(number.to_le_bytes());
    }
    bytes.extend(b"JSON");
    bytes.extend(json.as_bytes());
    bytes
}

fn request(kind: RestoreKind, data_base64: String) -> RestoreAssetRequest {
    RestoreAssetRequest { asset_id: ID.into(), kind, data_base64 }
}

fn engine() -> World {
    let mut world = World::new();
    world.init_resource::<Assets<Image>>();
    world.init_resource::<TextureHandleMap>();
    world.init_resource::<GltfMemoryDir>();
    world
}

/// Restore, and return the entities whose material or sprite now counts as changed.
fn restore(world: &mut World, request: RestoreAssetRequest) -> (Result<(), String>, Vec<Entity>) {
    world.clear_trackers();
    let before = world.change_tick();
    world.increment_change_tick();
    let system = world.register_system(move |mut stores: AssetStores| stores.restore(&request));
    let result = world.run_system(system).unwrap();
    let now = world.read_change_tick();
    let changed = world
        .query::<EntityRef>()
        .iter(world)
        .filter(|entity| {
            entity.get_ref::<MaterialData>().is_some_and(|m| m.last_changed().is_newer_than(before, now))
                || entity.get_ref::<SpriteData>().is_some_and(|s| s.last_changed().is_newer_than(before, now))
        })
        .map(|entity| entity.id())
        .collect();
    (result, changed)
}

#[test]
fn a_texture_reaches_exactly_the_entities_that_use_it() {
    let mut world = engine();
    let normal = world
        .spawn(MaterialData { normal_map_texture: Some(ID.into()), ..default() })
        .id();
    let sprite = world.spawn(SpriteData { texture_asset_id: Some(ID.into()), ..default() }).id();
    world.spawn(MaterialData { base_color_texture: Some(OTHER_ID.into()), ..default() });
    world.spawn(MaterialData::default());
    world.spawn(SpriteData::default());

    let (result, changed) = restore(&mut world, request(RestoreKind::Texture, PNG.into()));
    assert_eq!(result, Ok(()));
    assert_eq!(changed, vec![normal, sprite]);
    assert!(world.resource::<TextureHandleMap>().0.contains_key(ID));
}

#[test]
fn a_texture_can_come_before_the_scene_that_uses_it() {
    let mut world = engine();
    assert_eq!(restore(&mut world, request(RestoreKind::Texture, PNG.into())).0, Ok(()));
    let handle = &world.resource::<TextureHandleMap>().0[ID];
    assert!(world.resource::<Assets<Image>>().contains(handle));
}

#[test]
fn a_normal_map_is_not_decoded_as_colour() {
    for (kind, format) in [
        (RestoreKind::Texture, TextureFormat::Rgba8UnormSrgb),
        (RestoreKind::DataTexture, TextureFormat::Rgba8Unorm),
    ] {
        let mut world = engine();
        restore(&mut world, request(kind, PNG.into())).0.unwrap();
        let (_, image) = world.resource::<Assets<Image>>().iter().next().unwrap();
        assert_eq!(image.texture_descriptor.format, format);
    }
}

fn model(asset_id: &str) -> (AssetRef, GltfBytesMissing) {
    let asset =
        AssetRef { asset_id: asset_id.into(), asset_name: "hero".into(), asset_type: AssetKind::GltfModel };
    (asset, GltfBytesMissing)
}

#[test]
fn a_model_wakes_every_entity_that_waits_for_it() {
    let mut world = engine();
    let waiting = [world.spawn(model(ID)).id(), world.spawn(model(ID)).id()];
    let other = world.spawn(model(OTHER_ID)).id();

    let bytes = glb();
    assert_eq!(restore(&mut world, request(RestoreKind::Model, encode(&bytes))).0, Ok(()));
    for entity in waiting {
        assert!(world.get::<GltfBytesMissing>(entity).is_none());
    }
    assert!(world.get::<GltfBytesMissing>(other).is_some());
    let stored = world.resource::<GltfMemoryDir>();
    assert_eq!(stored.stored_model(ID), Some(format!("{ID}.glb")));
    let asset = stored.0.get_asset(Path::new(&format!("{ID}.glb"))).unwrap();
    assert_eq!(asset.value(), bytes);
}

#[test]
fn a_model_in_json_form_is_stored_as_one() {
    let mut world = engine();
    restore(&mut world, request(RestoreKind::Model, encode(GLTF.as_bytes()))).0.unwrap();
    assert_eq!(world.resource::<GltfMemoryDir>().stored_model(ID), Some(format!("{ID}.gltf")));
}

#[test]
fn unsafe_files_are_refused_and_nothing_is_kept() {
    let ktx2 = r#"{"asset":{"version":"2.0"},"images":[{"mimeType":"image/ktx2","bufferView":0}]}"#;
    for (kind, data, reason) in [
        (RestoreKind::Texture, "data:image/ktx2;base64,AAAA".to_string(), "unsupported"),
        (RestoreKind::Texture, "data:image/png;base64,AAAA".to_string(), "decoded"),
        (RestoreKind::DataTexture, "data:image/png;base64,%%%".to_string(), "base64"),
        (RestoreKind::Model, encode(ktx2.as_bytes()), "KTX2"),
        (RestoreKind::Model, encode(b"not a model"), "not a readable"),
        (RestoreKind::Model, "A".repeat(MAX_GLTF_BASE64_LEN + 4), "50 MB"),
    ] {
        let mut world = engine();
        let error = restore(&mut world, request(kind, data)).0.unwrap_err();
        assert!(error.contains(reason), "{kind:?}: {error}");
        assert!(world.resource::<TextureHandleMap>().0.is_empty());
        assert!(world.resource::<GltfMemoryDir>().stored_model(ID).is_none());
    }
    let mut outside = request(RestoreKind::Texture, PNG.into());
    outside.asset_id = "../secret".into();
    assert!(outside.check().unwrap_err().contains("UUID"));
}

#[test]
fn the_command_answers_with_the_reason() {
    let run = |payload| crate::core::commands::dispatch("restore_asset", payload).unwrap_err();
    let refused = run(serde_json::json!({ "assetId": "x", "kind": "texture", "dataBase64": PNG }));
    assert_eq!(refused, "restore_asset refused: assetId is not a UUID");
    let unknown = run(serde_json::json!({ "assetId": ID, "kind": "video", "dataBase64": PNG }));
    assert!(unknown.starts_with("Invalid restore_asset payload"), "{unknown}");
    // Both gates and the handler are passed: only the queue is missing in a test.
    let queued = run(serde_json::json!({ "assetId": ID, "kind": "data_texture", "dataBase64": PNG }));
    assert_eq!(queued, "PendingCommands resource not initialized");
}

/// Every texture slot a material has must be found, or its texture stays blank.
#[test]
fn every_texture_field_of_a_material_is_listed() {
    let fields = crate::core::parity_util::fields_of(include_str!("material.rs"), "pub struct MaterialData {");
    let mut material = serde_json::to_value(MaterialData::default()).unwrap();
    let mut expected = Vec::new();
    for field in fields.iter().filter(|field| field.ends_with("_texture")) {
        let mut parts = field.split('_');
        let camel = parts.next().unwrap().to_string()
            + &parts.map(|p| p[..1].to_uppercase() + &p[1..]).collect::<String>();
        material[camel] = field.clone().into();
        expected.push(field.clone());
    }
    assert_eq!(expected.len(), 9);
    let material: MaterialData = serde_json::from_value(material).unwrap();
    assert_eq!(material.texture_ids(), expected);
}

/// The bridge is wasm-only: an entity without bytes must wait, not be marked as done.
#[test]
fn an_entity_without_bytes_waits_for_them() {
    let source = include_str!("../bridge/scene_io.rs");
    let body = crate::core::parity_util::block_of(source, "pub(super) fn apply_gltf_scene_spawn(");
    let lookup = body.split("memory_dir.stored_model(").nth(1).expect("the lookup");
    assert!(lookup.contains("insert(GltfBytesMissing)"));
    assert!(!lookup.contains("insert(GltfSceneSpawned)"));
    let registration = include_str!("../bridge/mod.rs");
    let restore = registration.find("scene_io::apply_asset_restores,").expect("registered");
    let tail = &registration[restore..];
    let spawn = tail.find("scene_io::apply_gltf_scene_spawn,").expect("registered after it");
    assert!(tail[spawn..].starts_with("scene_io::apply_gltf_scene_spawn,\n            ).chain())"));
}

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
