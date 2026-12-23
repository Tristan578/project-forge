use std::path::Path;

use bevy::app::TaskPoolPlugin;
use bevy::asset::io::memory::{Dir, MemoryAssetReader};
use bevy::asset::io::{AssetSourceBuilder, AssetSourceId};
use bevy::asset::{AssetLoadError, AssetPlugin, LoadState};
use bevy::gltf::{Gltf, GltfPlugin};
use bevy::mesh::MeshPlugin;
use bevy::prelude::*;
use serde_json::{json, Value};

use super::*;
use crate::core::asset_import_guard::{fixtures::glb, inspect_gltf_bytes};
use crate::core::asset_manager::load_model;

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
        Value::Array(items) => items[key.parse::<usize>().unwrap()] = value.clone(),
        _ => panic!("no {pointer}"),
    }
}

fn verdict(model: &Value) -> Result<(), String> {
    inspect_gltf_bytes(model.to_string().as_bytes()).map_err(|refusal| refusal.to_string())
}

#[test]
fn every_way_to_break_a_model_is_refused_with_its_reason() {
    let file = cases();
    for case in file["cases"].as_array().unwrap() {
        let mut model = file["base"].clone();
        for (pointer, value) in case["set"].as_object().unwrap() {
            set(&mut model, pointer, value);
        }
        match (verdict(&model), case["refused"].as_str()) {
            (Ok(()), None) => {}
            (Err(said), Some(reason)) => assert!(said.contains(reason), "{}: {said}", case["name"]),
            (verdict, _) => panic!("{}: {verdict:?}", case["name"]),
        }
    }
}

#[test]
fn binary_data_can_be_a_part_of_the_file() {
    let mut model = base();
    let uri = model["buffers"][0].as_object_mut().unwrap().remove("uri").unwrap();
    let data = base64::engine::general_purpose::STANDARD.decode(uri.as_str().unwrap().split_once(',').unwrap().1).unwrap();
    let binary = |data: &[u8]| [&(data.len() as u32).to_le_bytes()[..], b"BIN\0", data].concat();
    assert_eq!(inspect(&glb(&model.to_string(), &binary(&data))), Ok(()));
    assert!(inspect(&glb(&model.to_string(), &binary(&data[..data.len() - 4]))).unwrap_err().contains("past the end"));
    assert!(inspect(&glb(&model.to_string(), b"")).unwrap_err().contains("binary data is missing"));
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
    assert!(with_nodes(MAX_OBJECTS - 12, json!({})).unwrap_err().contains("10000 objects"));
    assert!(with_nodes(MAX_OBJECTS / 2, json!({ "mesh": 2 })).unwrap_err().contains("10000 objects"));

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
    assert!(chain(MAX_DEPTH + 1).unwrap_err().contains("128 levels"));

    let mut model = base();
    model["materials"] = vec![json!({}); MAX_OBJECTS + 1].into();
    assert!(verdict(&model).unwrap_err().contains("10001 materials"));

    // Zeros that take no room in the file.
    let mut model = base();
    model["accessors"][14]["count"] = json!(MAX_VALUES);
    assert!(verdict(&model).unwrap_err().contains("too detailed"));

    // A long name is copied to everything below it.
    let mut model = base();
    model["nodes"][0]["name"] = "n".repeat(MAX_TEXT as usize / 4).into();
    assert!(verdict(&model).unwrap_err().contains("names"));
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
            Value::Number(_) => tries.extend(
                [0, 1, 2, 3, 4, 5, 9, 100, 5121, 5123, 5125, 5126, u32::MAX as u64, u64::MAX]
                    .map(Value::from),
            ),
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
        for value in [f32::NAN, f32::INFINITY, -1e30, 1.0] {
            let mut data = data.clone();
            data[at..at + 4].copy_from_slice(&value.to_le_bytes());
            let mut model = base.clone();
            model["buffers"][0]["uri"] = format!("{kind},{}", engine.encode(data)).into();
            out.push(model);
        }
    }
    out
}

/// On the web a panic in the loader ends the engine. Here Bevy catches it and says so.
fn run_the_loader(models: Vec<Vec<u8>>) -> Vec<String> {
    load_all(models).1
}

fn load_all(models: Vec<Vec<u8>>) -> (App, Vec<String>) {
    let dir = Dir::default();
    let count = models.len();
    for (index, model) in models.into_iter().enumerate() {
        dir.insert_asset(Path::new(&format!("{index}.gltf")), model);
    }
    let mut app = App::new();
    let reader = MemoryAssetReader { root: dir };
    app.register_asset_source(AssetSourceId::from("memory"), AssetSourceBuilder::new(move || Box::new(reader.clone())))
        .add_plugins((
            TaskPoolPlugin::default(),
            AssetPlugin::default(),
            bevy::world_serialization::WorldSerializationPlugin,
            MeshPlugin,
            ImagePlugin::default(),
            GltfPlugin::default(),
        ))
        .init_asset::<AnimationClip>();
    app.finish();
    app.cleanup();
    let server = app.world().resource::<AssetServer>().clone();
    let handles: Vec<Handle<Gltf>> = (0..count).map(|index| load_model(&server, &format!("{index}.gltf"))).collect();
    let started = std::time::Instant::now();
    loop {
        app.update();
        let states: Vec<_> = handles.iter().map(|handle| server.get_load_state(handle).unwrap()).collect();
        if states.iter().all(|state| matches!(state, LoadState::Loaded | LoadState::Failed(_))) {
            for mesh in app.world().resource::<Assets<Mesh>>().iter() {
                cast_a_ray_at_every_triangle(mesh.1);
            }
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
    let base = base();
    let mut accepted = vec![base.to_string().into_bytes()];
    let mut refused = 0;
    for model in mutations(&base).into_iter().chain(with_other_data(&base)) {
        let bytes = model.to_string().into_bytes();
        match inspect_gltf_bytes(&bytes) {
            Ok(()) => accepted.push(bytes),
            Err(_) => refused += 1,
        }
    }
    assert!(accepted.len() > 1000 && refused > 1000, "{} accepted, {refused} refused", accepted.len());
    let results = run_the_loader(accepted.clone());
    assert_eq!(results[0], "", "the model itself loads");
    assert!(results.iter().filter(|result| result.is_empty()).count() > 1000, "too few of them load");
    for (model, result) in accepted.iter().zip(&results) {
        assert_ne!(result, "panic", "{}", String::from_utf8_lossy(model));
    }
}

/// A camera in a model would be a second active one, and could take over the view.
#[test]
fn cameras_in_a_model_are_left_out() {
    let (mut app, results) = load_all(vec![base().to_string().into_bytes()]);
    assert_eq!(results, [""]);
    let mut scenes = app.world_mut().resource_mut::<Assets<WorldAsset>>();
    let mut found = Vec::new();
    for (_, scene) in scenes.iter_mut() {
        assert_eq!(scene.world.query::<&Camera>().iter(&scene.world).count(), 0);
        found.extend(scene.world.query::<&Name>().iter(&scene.world).map(|name| name.to_string()));
    }
    assert!(found.contains(&"Eye".to_string()), "the camera's node is there: {found:?}");

    // The bridge is compiled for the web only, so read it.
    let bridge = include_str!("../bridge/scene_io.rs");
    assert_eq!(bridge.matches("asset_manager::load_model(&asset_server, ").count(), 3);
    assert!(!bridge.contains("asset_server.load") && !bridge.contains("load_builder"));
}

/// Without this the test above could pass because panics are not seen.
#[test]
fn the_loader_does_stop_on_the_models_that_are_refused() {
    let file = cases();
    let broken = |name: &str| {
        let case = file["cases"].as_array().unwrap().iter().find(|case| case["name"] == name).unwrap();
        let mut model = file["base"].clone();
        for (pointer, value) in case["set"].as_object().unwrap() {
            set(&mut model, pointer, value);
        }
        model.to_string().into_bytes()
    };
    let names = [
        "a bone outside the scene",
        "an image past the data",
        "an address that is not text",
        "an animation of a node that does not exist",
        "a triangle past the last vertex",
        "a step shorter than its elements",
        "whole numbers as vertices",
        "an image without data",
    ];
    for (name, result) in names.iter().zip(run_the_loader(names.map(broken).into())) {
        assert_eq!(result, "panic", "{name}: does Bevy check this itself now?");
    }
}
