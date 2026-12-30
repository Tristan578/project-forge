use std::collections::BTreeMap;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::Path;

use bevy::animation::{AnimationPlayer, AnimationPlugin};
use bevy::app::TaskPoolPlugin;
use bevy::asset::io::memory::{Dir, MemoryAssetReader};
use bevy::asset::io::{AssetSourceBuilder, AssetSourceId};
use bevy::asset::{AssetLoadError, AssetPlugin, LoadState};
use bevy::gltf::{Gltf, GltfPlugin};
use bevy::mesh::morph::MAX_MORPH_WEIGHTS;
use bevy::mesh::MeshPlugin;
use bevy::prelude::*;
use bevy::time::{TimePlugin, TimeUpdateStrategy};
use bevy::world_serialization::{WorldAssetRoot, WorldSerializationPlugin};
use serde_json::{json, Value};

use super::*;
use base64::prelude::BASE64_STANDARD;
use crate::core::asset_import_guard::{fixtures::glb, inspect_gltf_bytes, GltfRefusal};
use crate::core::asset_manager::load_model;
use crate::core::gltf_file::{has_cameras, with_known_image_types, MAX_JSON_OBJECTS, MAX_JSON_VALUES};
use crate::core::image_inspect::{MAX_COLOUR_PROFILE, MAX_IMAGE_SIDE, MAX_UNPACKED_PROFILE};

/// One model that uses everything the loader reads, and ways to break it. The server's
/// tests read the same file.
fn cases() -> Value {
    serde_json::from_str(include_str!("gltf_cases.json")).unwrap()
}

fn base() -> Value {
    cases()["base"].take()
}

/// Put `value` at `pointer`, or remove what is there when it is null.
fn set(model: &mut Value, pointer: &str, value: &Value) {
    let (parent, key) = pointer.rsplit_once('/').unwrap();
    match model.pointer_mut(parent).unwrap_or_else(|| panic!("no {parent}")) {
        Value::Object(fields) if value.is_null() => drop(fields.remove(key)),
        Value::Object(fields) => drop(fields.insert(key.into(), value.clone())),
        Value::Array(items) => match key.parse::<usize>().unwrap() {
            at if at == items.len() => items.push(value.clone()),
            at => items[at] = value.clone(),
        },
        _ => panic!("no {pointer}"),
    }
}

/// The file of a case, as `about` in `gltf_cases.json` describes it.
fn file_of(base: &Value, case: &Value) -> Vec<u8> {
    let mut model = base.clone();
    for (pointer, value) in case["set"].as_object().unwrap() {
        set(&mut model, pointer, value);
    }
    let Some(container) = case.get("glb") else { return model.to_string().into_bytes() };
    let mut data = take_data(&mut model);
    data.truncate(data.len() - container["shorter"].as_u64().unwrap_or(0) as usize);
    let mut file = glb(&model.to_string(), &if container["empty"] == true { vec![] } else { chunk(&data) });
    file.truncate(file.len() - container["cut"].as_u64().unwrap_or(0) as usize);
    file
}

/// Take the bytes of buffer 0 out of the JSON.
fn take_data(model: &mut Value) -> Vec<u8> {
    let uri = model["buffers"][0].as_object_mut().unwrap().remove("uri").unwrap();
    base64::engine::general_purpose::STANDARD.decode(uri.as_str().unwrap().split_once(',').unwrap().1).unwrap()
}

fn chunk(data: &[u8]) -> Vec<u8> {
    [&(data.len() as u32).to_le_bytes()[..], b"BIN\0", data].concat()
}

fn check(file: Vec<u8>) -> Result<Vec<u8>, GltfRefusal> {
    let file = with_known_image_types(file);
    inspect_gltf_bytes(&file).map(|()| file)
}

fn verdict(model: &Value) -> Result<(), String> {
    check(model.to_string().into_bytes()).map(|_| ()).map_err(|refusal| refusal.code().to_string())
}

/// The reasons and the limits are in the shared file, so that the server cannot fall behind.
#[test]
fn every_way_to_break_a_model_is_refused_with_its_reason() {
    let file = cases();
    let mut texts = BTreeMap::new();
    for case in file["cases"].as_array().unwrap() {
        let refusal = check(file_of(&file["base"], case)).err();
        assert_eq!(refusal.as_ref().map(GltfRefusal::code), case["refused"].as_str(), "{}: {refusal:?}", case["name"]);
        // One of KTX2 has the number of the image.
        if let Some(GltfRefusal::Unsafe(refusal)) = refusal {
            let place = if refusal.code == "extension" || refusal.code == "image_side" {
                format!("{}: {}", refusal.code, case["name"].as_str().unwrap())
            } else {
                refusal.code.to_string()
            };
            assert_eq!(*texts.entry(place).or_insert(refusal.text.clone()), refusal.text);
        }
    }
    let known: BTreeMap<String, String> = serde_json::from_value(file["texts"].clone()).unwrap();
    assert!(texts == known, "texts in the shared file should be {}", json!(texts));
}

#[test]
fn the_limits_are_those_of_the_shared_file() {
    assert_eq!(
        cases()["limits"],
        json!({
            "MAX_OBJECTS": MAX_OBJECTS, "MAX_DEPTH": MAX_DEPTH, "MAX_VALUES": MAX_VALUES, "MAX_TEXT": MAX_TEXT,
            "MAX_PIXELS": MAX_PIXELS, "MAX_IMAGE_SIDE": MAX_IMAGE_SIDE, "MAX_COLOUR_PROFILE": MAX_COLOUR_PROFILE,
            "MAX_JSON_OBJECTS": MAX_JSON_OBJECTS, "MAX_JSON_VALUES": MAX_JSON_VALUES, "MAX_FAN": MAX_FAN,
            "MAX_SHAPE_KEYS": MAX_SHAPE_KEYS, "MAX_IMAGE_USES": MAX_IMAGE_USES, "MAX_DECODING": MAX_DECODING,
            "MAX_IMAGE_BYTES": MAX_IMAGE_BYTES, "MAX_SCANNED": MAX_SCANNED, "MAX_UNPACKED_PROFILE": MAX_UNPACKED_PROFILE,
        })
    );
    assert_eq!(MAX_SHAPE_KEYS, MAX_MORPH_WEIGHTS);
}

/// The checks are of no use when they read a file with another version of the parser.
#[test]
fn there_is_one_version_of_each_parser() {
    let lock = include_str!("../../Cargo.lock").replace('\r', "");
    for name in ["gltf", "gltf-json", "image", "bevy_mikktspace", "png", "zune-jpeg", "fdeflate"] {
        assert_eq!(lock.matches(&format!("\nname = \"{name}\"\n")).count(), 1, "{name}");
    }
    // Read the new version for work that grows faster than the file, and then change the list
    // at the top of image_inspect.rs and this one.
    for (name, version) in [("image", "0.25.9"), ("png", "0.18.1"), ("zune-jpeg", "0.5.15"), ("fdeflate", "0.3.7")] {
        assert!(lock.contains(&format!("\nname = \"{name}\"\nversion = \"{version}\"\n")), "{name}");
        assert!(include_str!("image_inspect.rs").contains(&format!("| `{name}` {version} |")), "{name}");
    }
}

#[test]
fn a_small_file_cannot_become_a_huge_scene() {
    // The base has 12 objects: 2 scenes, 7 nodes, 3 mesh parts, and a light is a 13th.
    let with_nodes = |count: usize, node: Value| {
        let mut model = base();
        let first = model["nodes"].as_array().unwrap().len();
        model["nodes"].as_array_mut().unwrap().extend(vec![node; count]);
        model["scenes"][1]["nodes"].as_array_mut().unwrap().extend((first..first + count).map(Value::from));
        verdict(&model)
    };
    assert_eq!(with_nodes(MAX_OBJECTS - 13, json!({})), Ok(()));
    assert!(with_nodes(MAX_OBJECTS - 12, json!({})).unwrap_err() == "objects");
    assert!(with_nodes(MAX_OBJECTS / 2, json!({ "mesh": 2 })).unwrap_err() == "objects");

    let chain = |length: usize| {
        let mut model = base();
        let nodes = model["nodes"].as_array_mut().unwrap();
        let first = nodes.len();
        nodes.extend((1..length).map(|next| json!({ "children": [first + next] })));
        nodes.push(json!({}));
        model["scenes"][1]["nodes"] = json!([first]);
        verdict(&model)
    };
    assert_eq!(chain(MAX_DEPTH), Ok(()));
    assert!(chain(MAX_DEPTH + 1).unwrap_err() == "depth");

    for (list, item) in [
        ("materials", json!({})),
        ("nodes", json!({})),
        ("meshes", json!({ "primitives": [{ "attributes": { "POSITION": 14 } }] })),
        ("textures", json!({})),
        ("images", json!({ "bufferView": 16, "mimeType": "image/png" })),
        ("skins", json!({ "joints": [1] })),
        ("animations", json!({ "channels": [], "samplers": [] })),
    ] {
        let with = |count: usize| {
            let mut model = base();
            let first = model[list].as_array().unwrap().clone();
            model[list] = [first, vec![item.clone(); count]].concat().into_iter().take(count).collect();
            if list == "textures" {
                // One image is not enough for all of them.
                let images = MAX_OBJECTS / MAX_IMAGE_USES + 1;
                model["images"] = vec![json!({ "uri": PNG }); images].into();
                model[list] = (0..count).map(|index| json!({ "source": index % images })).collect();
            }
            verdict(&model)
        };
        assert_eq!(with(MAX_OBJECTS), Ok(()), "{list}");
        assert_eq!(with(MAX_OBJECTS + 1).unwrap_err(), "count", "{list}");
    }

    // Zeros that take no room in the file.
    let mut model = base();
    model["accessors"][14]["count"] = json!(MAX_VALUES);
    assert!(verdict(&model).unwrap_err() == "detail");
    // What the loader makes from them counts too. Each of these is one short of the most
    // before the last change, which adds nothing to the file.
    let most = |lists: u64| MAX_VALUES / lists;
    let detail = |vertices: u64, change: &dyn Fn(&mut Value)| {
        let zeros = |shape: &str, kind: u64| json!({
            "componentType": kind, "count": vertices, "type": shape, "min": [0, 0, 0], "max": [0, 0, 0],
            "sparse": { "count": 1, "indices": { "bufferView": 0, "componentType": 5121 }, "values": { "bufferView": 0 } },
        });
        let mut model = json!({
            "asset": { "version": "2.0" },
            "nodes": [{ "mesh": 0 }], "scenes": [{ "nodes": [0] }],
            "meshes": [{ "primitives": [{ "attributes": { "POSITION": 0, "NORMAL": 0 }, "material": 0 }] }],
            "materials": [{}], "textures": [{ "source": 0 }], "images": [{ "uri": PNG }],
            "accessors": [zeros("VEC3", 5126), zeros("VEC4", 5126)],
            "bufferViews": [{ "buffer": 0, "byteLength": 64 }],
            "buffers": [{ "byteLength": 64, "uri": format!("data:application/octet-stream;base64,{}==", "A".repeat(86)) }],
        });
        assert_eq!(verdict(&model), Ok(()), "{vertices}");
        change(&mut model);
        verdict(&model)
    };
    assert_eq!(detail(most(2), &|model| model["materials"][0]["normalTexture"] = json!({ "index": 0 })).unwrap_err(), "detail");
    assert_eq!(detail(most(4), &|model| model["meshes"][0]["primitives"][0]["targets"] = json!([{ "POSITION": 0 }])).unwrap_err(), "detail");
    // Made-up normals store each vertex once for each of its triangles.
    let mut model = cone(MAX_FAN as usize * 2, true);
    model["materials"][0] = json!({});
    model["meshes"][0]["primitives"][0]["attributes"].as_object_mut().unwrap().remove("NORMAL");
    let corners = MAX_FAN as u64 * 2 * 3;
    let part = model["meshes"][0]["primitives"][0].clone();
    // Two lists, the triangles, and three more values for each corner.
    let of_part = 2 * (MAX_FAN as u64 * 2 + 2) + corners + 3 * corners;
    let with_parts = |count: u64| {
        let mut model = model.clone();
        model["meshes"][0]["primitives"] = vec![part.clone(); count as usize].into();
        verdict(&model)
    };
    assert_eq!(with_parts(MAX_VALUES / of_part), Ok(()));
    assert_eq!(with_parts(MAX_VALUES / of_part + 1).unwrap_err(), "detail");
    // The bones of each part with a skeleton.
    let mut model = base();
    let bones = 9_000;
    let first = model["nodes"].as_array().unwrap().len();
    model["nodes"].as_array_mut().unwrap().extend((0..bones).map(|_| json!({})));
    model["scenes"][0]["nodes"].as_array_mut().unwrap().extend((first..first + bones).map(Value::from));
    model["skins"][0] = json!({ "joints": (first..first + bones).collect::<Vec<_>>() });
    assert_eq!(verdict(&model), Ok(()));
    let part = model["meshes"][0]["primitives"][0].clone();
    let parts = MAX_VALUES as usize / bones;
    model["meshes"][0]["primitives"] = vec![part; parts].into();
    model["nodes"].as_array_mut().unwrap().truncate(first + bones);
    let refused = verdict(&model).unwrap_err();
    assert!(refused == "detail" || refused == "objects", "{refused}");

    // A long name is copied to everything below it.
    let mut model = base();
    model["nodes"][0]["name"] = "n".repeat(MAX_TEXT as usize / 4).into();
    assert!(verdict(&model).unwrap_err() == "text");
}

/// Every change of one value, and every removal.
fn mutations(base: &Value) -> Vec<Value> {
    fn pointers(value: &Value, at: String, found: &mut Vec<String>) {
        match value {
            Value::Object(fields) => {
                for (key, value) in fields {
                    pointers(value, format!("{at}/{key}"), found);
                }
            }
            Value::Array(items) => {
                for (index, value) in items.iter().enumerate() {
                    pointers(value, format!("{at}/{index}"), found);
                }
            }
            _ => {}
        }
        if !at.is_empty() {
            found.push(at);
        }
    }
    let mut found = Vec::new();
    pointers(base, String::new(), &mut found);
    let mut out = Vec::new();
    for pointer in found {
        let old = base.pointer(&pointer).unwrap();
        let mut tries = vec![Value::Null, json!([]), json!({})];
        match old {
            Value::Number(_) => {
                tries.extend(
                    [0, 1, 2, 3, 4, 5, 9, 100, 5121, 5123, 5125, 5126, u32::MAX as u64, u64::MAX]
                        .map(Value::from),
                );
                // The first two become infinite.
                tries.extend([1e39, -1e39, -1.0, 1e-39].map(Value::from));
            }
            Value::String(_) => tries.extend(
                ["SCALAR", "VEC3", "VEC4", "MAT4", "translation", "rotation", "weights", "CUBICSPLINE", "point", ""]
                    .map(Value::from),
            ),
            Value::Array(items) => {
                tries.push([&items[..], &items[..]].concat().into());
                tries.push(items.iter().rev().cloned().collect::<Vec<_>>().into());
            }
            _ => {}
        }
        for value in tries {
            let mut model = base.clone();
            set(&mut model, &pointer, &value);
            out.push(model);
        }
    }
    out
}

/// Numbers that are not numbers, or far too large, in every place of the binary data.
fn with_other_data(base: &Value) -> Vec<Value> {
    let engine = &base64::engine::general_purpose::STANDARD;
    let (kind, data) = base["buffers"][0]["uri"].as_str().unwrap().split_once(',').unwrap();
    let data = engine.decode(data).unwrap();
    let mut out = Vec::new();
    for at in (0..data.len() / 4 * 4).step_by(4) {
        for value in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY, -1e30, 1.0] {
            let mut data = data.clone();
            data[at..at + 4].copy_from_slice(&value.to_le_bytes());
            let mut model = base.clone();
            model["buffers"][0]["uri"] = format!("{kind},{}", engine.encode(data)).into();
            out.push(model);
        }
    }
    out
}

fn load_all(models: &[Vec<u8>]) -> (App, Vec<String>) {
    let dir = Dir::default();
    for (index, model) in models.iter().enumerate() {
        let extension = if model.starts_with(b"glTF") { "glb" } else { "gltf" };
        dir.insert_asset(Path::new(&format!("{index}.{extension}")), model.clone());
    }
    let mut app = App::new();
    let reader = MemoryAssetReader { root: dir };
    app.register_asset_source(AssetSourceId::from("memory"), AssetSourceBuilder::new(move || Box::new(reader.clone())))
        .add_plugins((
            TaskPoolPlugin::default(),
            TimePlugin,
            TransformPlugin,
            AssetPlugin::default(),
            WorldSerializationPlugin,
            MeshPlugin,
            ImagePlugin::default(),
            AnimationPlugin,
            bevy::camera::visibility::VisibilityPlugin,
            GltfPlugin::default(),
        ))
        .insert_resource(TimeUpdateStrategy::ManualDuration(std::time::Duration::from_millis(300)));
    app.finish();
    app.cleanup();
    let server = app.world().resource::<AssetServer>().clone();
    let handles: Vec<Handle<Gltf>> = models
        .iter()
        .enumerate()
        .map(|(index, model)| {
            let extension = if model.starts_with(b"glTF") { "glb" } else { "gltf" };
            load_model(&server, &format!("{index}.{extension}"))
        })
        .collect();
    let started = std::time::Instant::now();
    loop {
        app.update();
        let states: Vec<_> = handles.iter().map(|handle| server.get_load_state(handle).unwrap()).collect();
        if states.iter().all(|state| matches!(state, LoadState::Loaded | LoadState::Failed(_))) {
            app.insert_resource(Models(handles));
            let results = states
                .into_iter()
                .map(|state| match state {
                    LoadState::Failed(error) if matches!(*error, AssetLoadError::AssetLoaderPanic { .. }) => "panic".into(),
                    LoadState::Failed(error) => error.to_string(),
                    _ => String::new(),
                })
                .collect();
            return (app, results);
        }
        assert!(started.elapsed().as_secs() < 120, "the loader does not finish");
        std::thread::yield_now();
    }
}

#[derive(Resource)]
struct Models(Vec<Handle<Gltf>>);

/// What the editor does with the models that loaded: show every scene, play each animation
/// after the other, play all of them at once, and move the pointer over them.
fn use_all(app: &mut App) {
    let gltfs: Vec<_> = app.world().resource::<Models>().0.iter().map(Handle::id).collect();
    for id in gltfs {
        let Some(gltf) = app.world().resource::<Assets<Gltf>>().get(id) else { continue };
        let (scenes, clips) = (gltf.scenes.clone(), gltf.animations.clone());
        let (graph, nodes) = AnimationGraph::from_clips(clips);
        let graph = app.world_mut().resource_mut::<Assets<AnimationGraph>>().add(graph);
        for scene in scenes {
            app.world_mut().spawn((WorldAssetRoot(scene), Transform::default(), Visibility::default(), Animations(graph.clone(), nodes.clone())));
        }
    }
    app.update();
    app.update();
    let world = app.world_mut();
    let mut players = Vec::new();
    for player in world.query_filtered::<Entity, With<AnimationPlayer>>().iter(world).collect::<Vec<_>>() {
        let mut root = player;
        while let Some(parent) = world.get::<ChildOf>(root) {
            root = parent.parent();
        }
        let Animations(graph, nodes) = world.get::<Animations>(root).unwrap().clone();
        world.entity_mut(player).insert(AnimationGraphHandle(graph));
        players.push((player, nodes));
    }
    let longest = players.iter().map(|(_, nodes)| nodes.len()).max().unwrap_or(0);
    let mut steps: Vec<Vec<usize>> = (0..longest).flat_map(|clip| [vec![clip], vec![clip]]).collect();
    steps.extend(vec![(0..longest).collect(); 4]);
    for clips in steps {
        for (player, nodes) in &players {
            let mut player = app.world_mut().get_mut::<AnimationPlayer>(*player).unwrap();
            if clips.len() == 1 {
                player.stop_all();
            }
            for node in clips.iter().filter_map(|clip| nodes.get(*clip)) {
                player.play(*node).set_weight(0.5).repeat();
            }
        }
        app.update();
    }
    for mesh in app.world().resource::<Assets<Mesh>>().iter() {
        cast_a_ray_at_every_triangle(mesh.1);
    }
}

#[derive(Component, Clone)]
struct Animations(Handle<AnimationGraph>, Vec<AnimationNodeIndex>);

/// What happens to one model: `panic`, `error`, `plays` when it panics in `use_all`, or
/// `draws`. On the web a panic ends the engine; here it is caught.
fn fate(model: &[u8]) -> &'static str {
    let (mut app, results) = load_all(&[model.to_vec()]);
    match results[0].as_str() {
        "panic" => "panic",
        "" => match catch_unwind(AssertUnwindSafe(|| use_all(&mut app))) {
            Ok(()) => "draws",
            Err(_) => "plays",
        },
        _ => "error",
    }
}

/// What the pointer does.
fn cast_a_ray_at_every_triangle(mesh: &Mesh) {
    use bevy::mesh::VertexAttributeValues::{Float32x2, Float32x3};
    use bevy::picking::mesh_picking::ray_cast::{ray_mesh_intersection, Backfaces};
    let Some(Float32x3(positions)) = mesh.attribute(Mesh::ATTRIBUTE_POSITION) else { return };
    let normals = match mesh.attribute(Mesh::ATTRIBUTE_NORMAL) { Some(Float32x3(n)) => Some(&n[..]), _ => None };
    let uvs = match mesh.attribute(Mesh::ATTRIBUTE_UV_0) { Some(Float32x2(uv)) => Some(&uv[..]), _ => None };
    let indices: Option<Vec<u32>> = mesh.indices().map(|list| list.iter().map(|index| index as u32).collect());
    let corners: Vec<usize> = match &indices {
        Some(list) => list.iter().map(|index| *index as usize).collect(),
        None => (0..positions.len()).collect(),
    };
    for triangle in corners.as_chunks::<3>().0 {
        let centre = triangle.iter().map(|corner| Vec3::from(positions[*corner])).sum::<Vec3>() / 3.0;
        let ray = Ray3d::new(centre + Vec3::Z, Dir3::NEG_Z);
        ray_mesh_intersection(ray, &default(), positions, normals, indices.as_deref(), uvs, Backfaces::Include);
    }
}

#[test]
fn the_loader_survives_every_model_that_is_accepted() {
    let file = cases();
    let base = base();
    let mut accepted = vec![base.to_string().into_bytes()];
    let mut refused = 0;
    let cases = file["cases"].as_array().unwrap().iter().filter(|case| case["name"] != "two textures of the largest image")
        .map(|case| file_of(&base, case));
    let changed = mutations(&base).into_iter().chain(with_other_data(&base)).map(|model| model.to_string().into_bytes());
    for model in cases.chain(changed) {
        match check(model) {
            Ok(model) => accepted.push(model),
            Err(_) => refused += 1,
        }
    }
    assert!(accepted.len() > 1000 && refused > 1000, "{} accepted, {refused} refused", accepted.len());
    let mut loaded = 0;
    for models in accepted.chunks(200) {
        let (mut app, results) = load_all(models);
        for (model, result) in models.iter().zip(&results) {
            assert_ne!(result, "panic", "{}", String::from_utf8_lossy(model));
            loaded += usize::from(result.is_empty());
        }
        if catch_unwind(AssertUnwindSafe(|| use_all(&mut app))).is_err() {
            let culprit = models.iter().find(|model| fate(model) == "plays").expect("one of them");
            panic!("stops the engine after it has loaded: {}", String::from_utf8_lossy(culprit));
        }
    }
    assert!(loaded > 1000, "only {loaded} of them load");
}

/// Shows after an upgrade of Bevy which of the rules are still needed, and that the test
/// above does see a panic.
#[test]
fn bevy_does_with_refused_models_what_the_shared_file_says() {
    let file = cases();
    let (mut seen, mut known) = (BTreeMap::new(), BTreeMap::new());
    for case in file["cases"].as_array().unwrap() {
        let (name, bevy) = (case["name"].as_str().unwrap(), &case["bevy"]);
        if bevy.is_null() || bevy == "not run" {
            continue;
        }
        known.insert(name, bevy.as_str().unwrap());
        seen.insert(name, fate(&file_of(&file["base"], case)));
    }
    assert!(seen == known, "'bevy' in the shared file should be {}", json!(seen));
    assert!(seen.values().filter(|fate| **fate == "panic").count() > 10);
    assert!(seen.values().any(|fate| *fate == "plays"));
}

#[test]
fn a_model_whose_pixels_are_broken_fails_to_load_and_says_so() {
    let file = cases();
    let case = file["cases"].as_array().unwrap().iter().find(|case| case["name"] == "a PNG image with broken pixels").unwrap();
    assert_eq!(fate(&check(file_of(&file["base"], case)).unwrap()), "error");
    // The bridge is compiled for the web only, so read it.
    let bridge = include_str!("../bridge/scene_io.rs");
    let body = crate::core::parity_util::block_of(bridge, "pub(super) fn apply_gltf_scene_spawn(");
    let failed = body.split("LoadState::Failed(error)").nth(1).and_then(|rest| rest.split("continue;").next()).unwrap();
    assert!(failed.contains("events::emit_model_load_failed("));
    // So that `restore_asset` can bring other bytes.
    assert!(failed.contains("try_remove::<GltfSourceHandle>().try_insert(GltfBytesMissing)"));
}

/// A camera in a model would be a second active one, and could take over the view.
#[test]
fn cameras_in_a_model_are_left_out() {
    let file = base().to_string().into_bytes();
    assert!(has_cameras(&file));
    assert!(!has_cameras(b"{\"asset\":{\"version\":\"2.0\"}}"));
    let (mut app, results) = load_all(&[file]);
    assert_eq!(results, [""]);
    let mut scenes = app.world_mut().resource_mut::<Assets<WorldAsset>>();
    let mut found = Vec::new();
    for (_, scene) in scenes.iter_mut() {
        assert_eq!(scene.world.query::<&Camera>().iter(&scene.world).count(), 0);
        found.extend(scene.world.query::<&Name>().iter(&scene.world).map(|name| name.to_string()));
    }
    assert!(found.contains(&"Eye".to_string()), "the camera's node is there: {found:?}");
}

/// Everything that the checks rely on is in `load_model`.
#[test]
fn no_other_place_loads_a_file() {
    let mut files = 0;
    let mut loads = 0;
    for folder in ["src/bridge", "src/core", "src/core/commands", "src/core/pending"] {
        for entry in std::fs::read_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join(folder)).unwrap() {
            let path = entry.unwrap().path();
            let name = path.file_name().unwrap().to_string_lossy().into_owned();
            if !name.ends_with(".rs") || name.ends_with("_tests.rs") || name == "asset_manager.rs" {
                continue;
            }
            files += 1;
            let source = std::fs::read_to_string(&path).unwrap();
            // Without spaces and comments, so that a call on several lines is found.
            let code: String = source
                .lines()
                .filter(|line| !line.trim_start().starts_with("//"))
                .flat_map(str::split_whitespace)
                .collect();
            for forbidden in [
                "asset_server.load", "server.load(", "load_builder(", "AssetServer::load", "memory://",
                "Image::from_buffer(", "ImageReader", "image::load", "load_from_memory",
            ] {
                let allowed = match (&*name, forbidden) {
                    ("asset_restore.rs", "Image::from_buffer(") => 1,
                    // It reads the header only.
                    ("image_inspect.rs", "ImageReader") => 2,
                    _ => 0,
                };
                let found = code.matches(forbidden).count();
                assert_eq!(found, allowed, "{name}: {forbidden}");
            }
            loads += source.matches("asset_manager::load_model(&asset_server, ").count();
        }
    }
    assert!(files > 60, "only {files} files were read");
    // An `image/jpg` model that passed the command must not be dropped by the import.
    let import = crate::core::parity_util::block_of(include_str!("../bridge/scene_io.rs"), "pub(super) fn apply_gltf_import(");
    assert!(import.contains("Ok(b) => crate::core::gltf_file::with_known_image_types(b),"));
    // One place, which keeps the images of the whole scene under their limit (#10682).
    assert_eq!(loads, 1);
}

/// A model whose triangles all meet in one point.
fn cone(triangles: usize, shares_vertices: bool) -> Value {
    let ring = |n: usize| {
        let angle = n as f32 / triangles as f32 * std::f32::consts::TAU;
        [angle.cos(), angle.sin(), 0.0]
    };
    let (mut positions, mut indices) = (vec![[0.0, 0.0, 1.0_f32]], Vec::new());
    if shares_vertices {
        positions.extend((0..=triangles).map(ring));
        indices.extend((1..=triangles as u32).flat_map(|n| [0, n, n + 1]));
    } else {
        positions = (0..triangles).flat_map(|n| [[-0.0, 0.0, 1.0], ring(n), ring(n + 1)]).collect();
        indices.extend(0..positions.len() as u32);
    }
    let count = positions.len();
    let mut data: Vec<u8> = positions.iter().flatten().flat_map(|n| n.to_le_bytes()).collect();
    data.extend((0..count).flat_map(|_| [0.0, 0.0, 1.0_f32]).flat_map(f32::to_le_bytes));
    data.extend(positions.iter().flat_map(|[x, y, _]| [*x, *y]).flat_map(f32::to_le_bytes));
    data.extend(indices.iter().flat_map(|n| n.to_le_bytes()));
    let view = |start: usize, length: usize| json!({ "buffer": 0, "byteOffset": start, "byteLength": length });
    let mut model = json!({
        "asset": { "version": "2.0" },
        "scene": 0, "scenes": [{ "nodes": [0] }], "nodes": [{ "mesh": 0 }],
        "meshes": [{ "primitives": [{
            "attributes": { "POSITION": 0, "NORMAL": 1, "TEXCOORD_0": 2 }, "indices": 3, "material": 0,
        }] }],
        "materials": [{ "normalTexture": { "index": 0 } }],
        "textures": [{ "source": 0 }],
        "accessors": [
            { "bufferView": 0, "componentType": 5126, "count": count, "type": "VEC3", "min": [-1, -1, 0], "max": [1, 1, 1] },
            { "bufferView": 1, "componentType": 5126, "count": count, "type": "VEC3" },
            { "bufferView": 2, "componentType": 5126, "count": count, "type": "VEC2" },
            { "bufferView": 3, "componentType": 5125, "count": indices.len(), "type": "SCALAR" },
        ],
        "bufferViews": [
            view(0, 12 * count), view(12 * count, 12 * count), view(24 * count, 8 * count), view(32 * count, 4 * indices.len()),
        ],
    });
    model["images"] = json!([{ "uri": PNG }]);
    let uri = format!("data:application/octet-stream;base64,{}", base64::engine::general_purpose::STANDARD.encode(&data));
    model["buffers"] = json!([{ "byteLength": data.len(), "uri": uri }]);
    model
}

/// The 1x1 PNG of `asset_import_guard_decoder_tests.rs`.
const PNG: &str = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

/// Bevy calls itself for each of these triangles, on a stack of 1 MB on the web.
#[test]
fn a_point_where_too_many_triangles_meet_is_refused() {
    let most = MAX_FAN as usize;
    for shares_vertices in [true, false] {
        assert_eq!(verdict(&cone(most, shares_vertices)), Ok(()));
        assert_eq!(verdict(&cone(most + 1, shares_vertices)).unwrap_err(), "fan");
    }
    // Only for a normal map without tangents.
    let mut model = cone(most + 1, true);
    model["materials"][0] = json!({});
    assert_eq!(verdict(&model), Ok(()));
    assert_eq!(fate(cone(most, true).to_string().as_bytes()), "draws");
}

/// Many objects of one name, moved by many channels that share their keyframes. The server
/// took 70 seconds for less, because it compared all of them for each channel.
#[test]
fn many_animations_of_one_name_are_checked_at_once() {
    let mut model = base();
    let names = 4_900;
    let first = model["nodes"].as_array().unwrap().len();
    let mesh = model["meshes"].as_array().unwrap().len();
    model["meshes"].as_array_mut().unwrap().push(json!({ "primitives": [{
        "attributes": { "POSITION": 0, "NORMAL": 1 }, "targets": [{ "POSITION": 7 }],
    }] }));
    model["nodes"].as_array_mut().unwrap().extend(vec![json!({ "name": "a", "mesh": mesh }); names]);
    model["scenes"][1]["nodes"].as_array_mut().unwrap().extend((first..first + names).map(Value::from));
    let channel = json!({ "sampler": 3, "target": { "node": first, "path": "weights" } });
    model["animations"][0]["channels"] = vec![channel; 200_000].into();
    let started = std::time::Instant::now();
    assert_eq!(verdict(&model), Ok(()));
    assert!(started.elapsed().as_secs() < 20, "{:?}", started.elapsed());
}

/// `count` textures, each with its own image, and all images the same 1 MB of data. A PNG
/// can be made of parts without content, 12 bytes each.
fn textures_of_one_image(count: usize) -> (Result<(), String>, usize) {
    use crate::core::image_inspect::WALKS;
    let png = BASE64_STANDARD.decode(PNG.split_once(',').unwrap().1).unwrap();
    let mut image = png[..33].to_vec();
    // The checksum of an empty part.
    let empty = [&[0; 4][..], b"npTy", &crc(b"npTy").to_be_bytes()].concat();
    image.extend(empty.repeat(1_000_000 / 12));
    image.extend(&png[33..]);
    let mut model = json!({
        "asset": { "version": "2.0" },
        "bufferViews": [{ "buffer": 0, "byteLength": image.len() }],
        "buffers": [{ "byteLength": image.len(), "uri": format!("data:application/octet-stream;base64,{}", BASE64_STANDARD.encode(&image)) }],
    });
    model["images"] = vec![json!({ "bufferView": 0, "mimeType": "image/png" }); count].into();
    model["textures"] = (0..count).map(|index| json!({ "source": index })).collect();
    WALKS.set(0);
    (verdict(&model), WALKS.get())
}

fn crc(bytes: &[u8]) -> u32 {
    !bytes.iter().fold(u32::MAX, |crc, byte| {
        (0..8).fold(crc ^ u32::from(*byte), |crc, _| if crc & 1 == 1 { crc >> 1 ^ 0xedb8_8320 } else { crc >> 1 })
    })
}

/// With 49 MB behind 10,000 images, reading the parts of each took minutes.
/// Bevy opens the image of each texture again, so the work of a JPEG counts for each too.
#[test]
fn the_scans_of_all_textures_count_together() {
    let model = |textures: usize| {
        let jpeg = crate::core::image_inspect::fixtures::jpeg(4096, 4096, 3, 10);
        json!({
            "asset": { "version": "2.0" }, "textures": vec![json!({ "source": 0 }); textures],
            "images": [{ "uri": format!("data:image/jpeg;base64,{}", BASE64_STANDARD.encode(jpeg)) }],
        })
    };
    // 16 million pixels, 10 scans, 3 colours: 4 times that is just below the most.
    assert_eq!(verdict(&model(4)), Ok(()));
    assert_eq!(verdict(&model(5)).unwrap_err(), "image_bytes");
}

#[test]
fn an_image_is_read_once_and_only_when_all_textures_together_are_not_too_much() {
    assert_eq!(textures_of_one_image(1), (Ok(()), 1));
    assert_eq!(textures_of_one_image(10), (Ok(()), 1));
    // Many small parts take longer than as many bytes in one.
    assert_eq!(textures_of_one_image(MAX_IMAGE_USES), (Err("image_bytes".into()), 1));
    // Many images can be the same bytes.
    assert_eq!(textures_of_one_image(MAX_IMAGE_USES + 1), (Err("image_uses".into()), 0));
}

/// Without this, 26 MB of empty objects would take several GB before they are counted.
#[test]
fn json_that_grows_too_much_is_refused_before_it_is_parsed() {
    let nodes = |count: usize| format!(r#"{{"asset":{{"version":"2.0"}},"nodes":[{}]}}"#, vec!["{}"; count].join(","));
    assert_eq!(inspect_gltf_bytes(nodes(MAX_JSON_OBJECTS).as_bytes()).unwrap_err().code(), "too_many_parts");
    assert_eq!(inspect_gltf_bytes(nodes(MAX_OBJECTS + 1).as_bytes()).unwrap_err().code(), "count");
    let numbers = format!(r#"{{"asset":{{"version":"2.0"}},"extras":[0{}]}}"#, ",0".repeat(MAX_JSON_VALUES));
    assert_eq!(inspect_gltf_bytes(numbers.as_bytes()).unwrap_err().code(), "too_many_parts");
    // Brackets and commas in a text are not counted.
    let name = "{[,\\\",".repeat(MAX_JSON_OBJECTS);
    let named = format!(r#"{{"asset":{{"version":"2.0","generator":"{name}"}}}}"#);
    assert!(inspect_gltf_bytes(named.as_bytes()).is_ok());
}

#[test]
fn only_the_type_of_an_image_is_corrected() {
    let fix = |text: &str| String::from_utf8(with_known_image_types(text.into())).unwrap();
    assert_eq!(fix(r#"["image/jpg","image\/JPG","data:image/jpg;base64,A"]"#), r#"["image/jpeg","image\/jpeg","data:image/jpeg;base64,A"]"#);
    for same in [r#"["image/jpeg","image/jpgx","my image/jpg","image/png"]"#, "", "image/jpg"] {
        assert_eq!(fix(same), same);
    }
    let file = glb(r#"{"a":"image/jpg"}"#, &chunk(b"data"));
    let fixed = with_known_image_types(file);
    let read = gltf::Glb::from_slice(&fixed).unwrap();
    assert_eq!((read.json.trim_ascii_end(), &*read.bin.unwrap()), (&br#"{"a":"image/jpeg"}"#[..], &b"data"[..]));
    assert_eq!(read.header.length as usize, fixed.len());
}

#[test]
fn many_textures_can_have_an_image_of_their_own_but_not_share_one() {
    let model = |textures: usize, images: usize| {
        json!({
            "asset": { "version": "2.0" }, "images": vec![json!({ "uri": PNG }); images],
            "textures": (0..textures).map(|index| json!({ "source": index % images })).collect::<Vec<_>>(),
        })
    };
    assert_eq!(verdict(&model(MAX_IMAGE_USES, 1)), Ok(()));
    assert_eq!(verdict(&model(MAX_IMAGE_USES + 1, 1)).unwrap_err(), "image_uses");
    assert_eq!(verdict(&model(MAX_IMAGE_USES * 3, 3)), Ok(()));
}

/// Each took tens of seconds: a JPEG 1 pixel wide with 1,000 scans, and a PNG of 11 KB.
#[test]
fn a_small_image_cannot_take_long_by_being_used_often() {
    use crate::core::image_inspect::fixtures::jpeg;
    let used = |image: &[u8], kind: &str, copies: usize| {
        let uri = format!("data:image/{kind};base64,{}", BASE64_STANDARD.encode(image));
        verdict(&json!({
            "asset": { "version": "2.0" }, "images": vec![json!({ "uri": uri }); copies],
            "textures": (0..copies * MAX_IMAGE_USES).map(|index| json!({ "source": index % copies })).collect::<Vec<_>>(),
        }))
    };
    assert_eq!(used(&jpeg(1, 8192, 1, 1000), "jpeg", 1).unwrap_err(), "image_bytes");
    let image = image_of_blocks();
    assert_eq!(used(&image, "png", 1), Ok(()));
    assert_eq!(used(&image, "png", 2).unwrap_err(), "image_bytes");
}

/// 11 KB, of which the 950 blocks have no content.
fn image_of_blocks() -> Vec<u8> {
    use crate::core::deflate_work::fixtures::{empty_block, stream};
    let part = |kind: &[u8; 4], data: &[u8]| {
        let body = [&kind[..], data].concat();
        [&(data.len() as u32).to_be_bytes()[..], &body, &crc(&body).to_be_bytes()].concat()
    };
    let png = BASE64_STANDARD.decode(PNG.split_once(',').unwrap().1).unwrap();
    let blocks = stream(|bits| (0..950).for_each(|at| empty_block(bits, at == 949)));
    [&png[..33], &part(b"IDAT", &blocks), &part(b"IEND", b"")].concat()
}

/// Each limit can be nearly used up alone, but not all of them in one model.
#[test]
fn the_time_of_all_images_is_added() {
    use crate::core::image_inspect::fixtures::jpeg;
    let mut large = image_of_blocks();
    // 8,192 x 8,064, which leaves pixels for the others.
    large[16..24].copy_from_slice(&[0, 0, 32, 0, 0, 0, 0x1f, 0x80]);
    let checksum = crc(&large[12..29]).to_be_bytes();
    large[29..33].copy_from_slice(&checksum);
    let (scans, blocks) = (("jpeg", jpeg(4096, 4096, 3, 10), 4), ("png", image_of_blocks(), 60));
    let large = ("png", large, 1);
    let model = |parts: &[&(&str, Vec<u8>, usize)]| {
        let uri = |kind: &str, image: &[u8]| format!("data:image/{kind};base64,{}", BASE64_STANDARD.encode(image));
        verdict(&json!({
            "asset": { "version": "2.0" },
            "images": parts.iter().map(|(kind, image, _)| json!({ "uri": uri(kind, image) })).collect::<Vec<_>>(),
            "textures": parts.iter().enumerate()
                .flat_map(|(source, (_, _, uses))| vec![json!({ "source": source }); *uses]).collect::<Vec<_>>(),
        }))
    };
    for two in [[&scans, &blocks], [&scans, &large], [&large, &blocks]] {
        assert_eq!(model(&two), Ok(()));
    }
    assert_eq!(model(&[&scans, &large, &blocks]).unwrap_err(), "image_bytes");
}
