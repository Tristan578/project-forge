use std::path::Path;

use base64::Engine as _;
use bevy::prelude::*;
use bevy::render::render_resource::TextureFormat;

use super::*;
use crate::core::asset_import_guard::{texture_slot_holds_colour, MATERIAL_TEXTURE_SLOTS};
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
    world.init_resource::<TextureSizes>();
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
    let path = stored.stored_model(ID).unwrap();
    assert!(path.starts_with(ID) && path.ends_with(".glb"));
    assert_eq!(stored.dir().get_asset(Path::new(path)).unwrap().value(), bytes);
}

#[test]
fn a_model_in_json_form_is_stored_as_one() {
    let mut world = engine();
    restore(&mut world, request(RestoreKind::Model, encode(GLTF.as_bytes()))).0.unwrap();
    assert!(world.resource::<GltfMemoryDir>().stored_model(ID).unwrap().ends_with(".gltf"));
}

/// Another project can have another file under the same id, when both are remixes.
#[test]
fn the_last_bytes_under_an_id_are_used() {
    let mut models = GltfMemoryDir::default();
    let first = models.store(ID, glb());
    assert_eq!(models.store(ID, glb()), first);
    let second = models.store(ID, GLTF.into());
    assert_ne!(second, first, "Bevy keeps what it loaded from a path");
    assert_eq!(models.stored_model(ID), Some(&*second));
    assert!(models.dir().get_asset(Path::new(&first)).is_none());
}

/// The bridge is wasm-only, so read what a scene of another project does.
#[test]
fn a_scene_of_another_project_finds_no_file_of_the_last() {
    let mut models = GltfMemoryDir::default();
    let path = models.store(ID, glb());
    models.clear();
    assert_eq!(models.stored_model(ID), None);
    assert!(models.dir().get_asset(Path::new(&path)).is_none());
    assert_ne!(models.store(ID, glb()), path, "Bevy may still have the old one");

    for (system, condition) in [
        ("pub(super) fn apply_scene_load(", "if forget_files {"),
        ("pub(super) fn apply_new_scene(", ".any(|request| request.forget_files) {"),
    ] {
        let body = crate::core::parity_util::block_of(include_str!("../bridge/scene_io.rs"), system);
        let forget = body.split(condition).nth(1).and_then(|rest| rest.split('}').next()).expect(system);
        assert!(forget.contains("textures.0.clear();") && forget.contains("models.clear();"), "{system}");
    }
}

#[test]
fn unsafe_files_are_refused_and_nothing_is_kept() {
    let ktx2 = r#"{"asset":{"version":"2.0"},"images":[{"mimeType":"image/ktx2","bufferView":0}]}"#;
    for (kind, data, reason) in [
        (RestoreKind::Texture, "data:image/ktx2;base64,AAAA".to_string(), "unsupported"),
        (RestoreKind::Texture, "data:image/png;base64,AAAA".to_string(), "damaged"),
        (RestoreKind::DataTexture, "data:image/png;base64,%%%".to_string(), "base64"),
        (RestoreKind::Model, encode(ktx2.as_bytes()), "KTX2"),
        (RestoreKind::Model, encode(b"not a model"), "not a readable"),
    ] {
        let mut world = engine();
        let error = restore(&mut world, request(kind, data)).0.unwrap_err();
        assert!(error.contains(reason), "{kind:?}: {error}");
        assert!(world.resource::<TextureHandleMap>().0.is_empty());
        assert!(world.resource::<GltfMemoryDir>().stored_model(ID).is_none());
    }
    let large = request(RestoreKind::Model, "A".repeat(MAX_GLTF_BASE64_LEN + 4));
    assert!(large.check().unwrap_err().contains("50 MB"));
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
    // An import onto an entity whose model was missing or failed must be shown.
    let import = crate::core::parity_util::block_of(source, "pub(super) fn apply_gltf_import(");
    assert!(import.contains(".remove::<(GltfSceneSpawned, GltfBytesMissing)>();"));
    assert!(lookup.contains("insert(GltfBytesMissing)"));
    assert!(!lookup.contains("insert(GltfSceneSpawned)"));
    let registration = include_str!("../bridge/mod.rs");
    let restore = registration.find("scene_io::apply_asset_restores,").expect("registered");
    let tail = &registration[restore..];
    let spawn = tail.find("scene_io::apply_gltf_scene_spawn,").expect("registered after it");
    assert!(tail[spawn..].starts_with("scene_io::apply_gltf_scene_spawn,\n            ).chain().after(scene_io::apply_scene_load))"));
}

/// Choosing a texture that the project has for another slot (#10398).
#[test]
fn a_texture_goes_to_every_slot_that_reads_it_the_way_it_was_decoded() {
    for (kind, is_colour) in [(RestoreKind::Texture, true), (RestoreKind::DataTexture, false)] {
        let mut world = engine();
        restore(&mut world, request(kind, PNG.into())).0.unwrap();
        let (textures, images) = (world.resource::<TextureHandleMap>(), world.resource::<Assets<Image>>());
        for slot in MATERIAL_TEXTURE_SLOTS {
            let mut material = MaterialData::default();
            let result = textures.assign(images, ID, slot, &mut material);
            if texture_slot_holds_colour(slot) == is_colour {
                assert_eq!(result, Ok(()), "{slot}");
                assert_eq!(material.texture_mut(slot).unwrap().as_deref(), Some(ID), "{slot}");
                assert_eq!(material.texture_ids(), [ID], "{slot} is another texture");
            } else {
                assert!(result.unwrap_err().contains("Upload the file here"), "{slot}");
                assert!(material.texture_ids().is_empty(), "{slot} was filled all the same");
            }
        }
        let mut material = MaterialData::default();
        assert!(textures.assign(images, OTHER_ID, "base_color", &mut material).unwrap_err().contains("not loaded"));
        assert!(textures.assign(images, ID, "sprite", &mut material).unwrap_err().contains("no texture slot"));
        assert!(material.texture_ids().is_empty());
    }
}

/// The same file under two ids is decoded once (#10682).
#[test]
fn a_file_with_two_ids_has_one_path() {
    let mut models = GltfMemoryDir::default();
    let path = models.store(ID, glb());
    assert_eq!(models.store(OTHER_ID, glb()), path);
    assert!(models.size_of(&path).is_some());
    // Another file under the first id: the second one still has the old one.
    let new = models.store(ID, GLTF.into());
    assert_ne!(new, path);
    assert!(models.dir().get_asset(Path::new(&path)).is_some());
    assert_eq!(models.stored_model(OTHER_ID), Some(&*path));
    assert_eq!(models.store(OTHER_ID, GLTF.into()), new);
    assert!(models.dir().get_asset(Path::new(&path)).is_none(), "nothing uses it any more");
}

#[test]
fn a_texture_over_the_limit_of_the_scene_is_left_out() {
    use crate::core::image_inspect::Size;
    use crate::core::scene_images::{MAX_SCENE_DECODING, MAX_SCENE_PIXELS};
    let used = [(MAX_SCENE_PIXELS, 0), (0, MAX_SCENE_DECODING)].map(|(pixels, time)| Size { pixels, scanned: 0, time });
    for used in used {
        let mut world = engine();
        world.resource_mut::<TextureHandleMap>().0.insert(OTHER_ID.into(), default());
        world.resource_mut::<TextureSizes>().0.insert(OTHER_ID.into(), used);
        let reason = restore(&mut world, request(RestoreKind::Texture, PNG.into())).0.unwrap_err();
        assert!(reason.contains("too large together"), "{reason}");
        assert!(!world.resource::<TextureHandleMap>().0.contains_key(ID));
        // Another project forgets the handles of the one before, and its sizes with them.
        world.resource_mut::<TextureHandleMap>().0.clear();
        assert_eq!(restore(&mut world, request(RestoreKind::Texture, PNG.into())).0, Ok(()));
        assert_eq!(world.resource::<TextureSizes>().0[ID].pixels, 1);
    }
}
