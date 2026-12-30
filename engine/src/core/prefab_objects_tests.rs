#![cfg(test)]
//! What a prefab makes or changes is there in one frame, and is one step of Undo (#10049).

use bevy::prelude::*;
use serde_json::{json, Value};

use super::component_resync::ComponentResyncKind;
use super::entity_factory::{apply_redo_requests, apply_undo_requests};
use super::history::{queue_redo_from_bridge, queue_undo_from_bridge, HistoryStack};
use super::object_state::object_state;
use super::pending_commands::{register_pending_commands, unregister_pending_commands, PendingCommands};
use super::prefab_objects::{apply_prefab_objects, PrefabObjectsRequest};
use super::quality::QualitySettings;

fn app() -> App {
    let mut app = App::new();
    app.insert_resource(PendingCommands::default())
        .init_resource::<HistoryStack>()
        .insert_resource(Assets::<Mesh>::default())
        .insert_resource(Assets::<StandardMaterial>::default())
        .insert_resource(QualitySettings::default())
        .add_systems(Update, (apply_prefab_objects, apply_undo_requests, apply_redo_requests).chain());
    app
}

fn send(app: &mut App, objects: Value) {
    let request: PrefabObjectsRequest =
        serde_json::from_value(json!({ "label": "Place Tower", "objects": objects })).unwrap();
    request.check().unwrap();
    app.world_mut().resource_mut::<PendingCommands>().prefab_objects_requests.push(request);
    app.update();
}

fn undo(app: &mut App) {
    queue_undo_from_bridge();
    app.update();
}

fn redo(app: &mut App) {
    queue_redo_from_bridge();
    app.update();
}

fn state(app: &mut App, id: &str) -> Value {
    object_state(app.world_mut(), id)
}

fn parent(app: &mut App, id: &str) -> Option<String> {
    let world = app.world_mut();
    let mut query = world.query::<(&super::entity_id::EntityId, &ChildOf)>();
    let parent = query.iter(world).find(|(own, _)| own.0 == id)?.1.parent();
    Some(world.get::<super::entity_id::EntityId>(parent)?.0.clone())
}

fn physics(body: &str) -> Value {
    json!({
        "bodyType": body, "colliderShape": "cuboid", "restitution": 0.25, "friction": 0.5, "density": 1.0,
        "gravityScale": 1.0, "lockTranslationX": false, "lockTranslationY": false, "lockTranslationZ": false,
        "lockRotationX": true, "lockRotationY": false, "lockRotationZ": false, "isSensor": false,
    })
}

fn material(red: f32) -> Value {
    json!({
        "baseColor": [red, 0.5, 0.5, 1.0], "metallic": 0.0, "perceptualRoughness": 0.5, "reflectance": 0.5,
        "emissive": [0.0, 0.0, 0.0, 1.0], "emissiveExposureWeight": 0.0, "alphaMode": "opaque", "alphaCutoff": 0.5,
        "doubleSided": false, "unlit": false, "baseColorTexture": "brick", "attenuationDistance": null,
    })
}

/// A tower with everything a prefab can hold, and a lamp inside.
fn tower() -> Value {
    json!([
        {
            "entityId": "tower", "entityType": "cylinder",
            "parts": [
                { "name": "Tower" },
                { "transform": { "position": [1, 2, 3], "rotation": [0, 0.5, 0], "scale": [2, 4, 2] } },
                { "material": material(0.75) },
                { "physics": physics("fixed") },
                { "script": { "source": "let a = 1;", "enabled": false } },
                { "audio": { "assetId": "hum", "volume": 0.5, "pitch": 1.0, "loopAudio": true, "spatial": false,
                    "maxDistance": 50.0, "refDistance": 1.0, "rolloffFactor": 1.0, "autoplay": true } },
                { "particle": serde_json::to_value(super::particles::ParticleData::default()).unwrap() },
            ],
        },
        {
            "entityId": "lamp", "entityType": "point_light", "parentId": "tower",
            "parts": [
                { "name": "Lamp" },
                { "transform": { "position": [0, 1, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1] } },
            ],
        },
    ])
}

#[test]
fn a_prefab_is_placed_whole_in_one_frame_and_undone_and_redone_as_one() {
    let mut app = app();
    send(&mut app, tower());
    let whole = (state(&mut app, "tower"), state(&mut app, "lamp"));
    assert_eq!(whole.0["name"], "Tower");
    assert_eq!(whole.0["entityType"], "cylinder");
    assert_eq!(whole.0["transform"]["position"], json!([1.0, 2.0, 3.0]));
    assert_eq!(whole.0["transform"]["scale"], json!([2.0, 4.0, 2.0]));
    assert!((whole.0["transform"]["rotation"][1].as_f64().unwrap() - 0.5).abs() < 1e-5);
    assert_eq!(whole.0["material"]["baseColorTexture"], "brick");
    assert_eq!((&whole.0["physics"]["bodyType"], &whole.0["physicsEnabled"]), (&json!("fixed"), &json!(true)));
    assert_eq!(whole.0["script"], json!({ "source": "let a = 1;", "enabled": false }));
    assert_eq!(whole.0["audio"]["assetId"], "hum");
    assert_eq!(whole.0["particleEnabled"], true);
    assert_eq!(whole.1["light"]["lightType"], "point");
    assert_eq!(parent(&mut app, "lamp").as_deref(), Some("tower"));
    let history = |app: &App| app.world().resource::<HistoryStack>().undo_description();
    assert_eq!(history(&app).as_deref(), Some("Place Tower"));

    for _ in 0..2 {
        undo(&mut app);
        assert_eq!(state(&mut app, "tower")["found"], false);
        assert_eq!(state(&mut app, "lamp")["found"], false);
        assert_eq!(history(&app), None, "one step");
        redo(&mut app);
        assert_eq!((state(&mut app, "tower"), state(&mut app, "lamp")), whole);
        assert_eq!(parent(&mut app, "lamp").as_deref(), Some("tower"));
    }
}

#[test]
fn a_change_writes_the_parts_it_names_and_undo_puts_back_what_was_there() {
    let mut app = app();
    send(&mut app, tower());
    // Physics that is there and off is not the same as none.
    let mut query = app.world_mut().query_filtered::<Entity, With<super::physics::PhysicsEnabled>>();
    let tower = query.single(app.world()).unwrap();
    app.world_mut().entity_mut(tower).remove::<super::physics::PhysicsEnabled>();
    let before = state(&mut app, "tower");

    send(&mut app, json!([{ "entityId": "tower", "parts": [
        { "name": "Keep" },
        { "transform": { "position": [1, 2, 3], "rotation": [0, 0, 0], "scale": [5, 5, 5] } },
        { "material": material(0.125) },
        { "physics": physics("dynamic") },
        { "script": null }, { "audio": null }, { "particle": null },
    ] }]));
    let after = state(&mut app, "tower");
    assert_eq!(after["name"], "Keep");
    assert_eq!(after["transform"]["scale"], json!([5.0, 5.0, 5.0]));
    assert_eq!(after["material"]["baseColor"][0], 0.125);
    assert_eq!((&after["physics"]["bodyType"], &after["physicsEnabled"]), (&json!("dynamic"), &json!(true)));
    assert!(after["script"].is_null() && after["audio"].is_null() && after["particle"].is_null());

    for _ in 0..2 {
        undo(&mut app);
        assert_eq!(state(&mut app, "tower"), before);
        redo(&mut app);
        assert_eq!(state(&mut app, "tower"), after);
    }
}

#[test]
fn an_object_that_is_gone_is_left_out_and_leaves_no_step() {
    let mut app = app();
    send(&mut app, json!([{ "entityId": "gone", "parts": [{ "name": "X" }] }]));
    assert_eq!(state(&mut app, "gone")["found"], false);
    assert!(!app.world().resource::<HistoryStack>().can_undo());
}

/// The editor shows what it was told. Nothing tells it about an object that is not selected.
#[test]
fn every_part_is_reported_when_it_is_written_undone_and_redone() {
    let mut app = app();
    send(&mut app, tower());
    let mut inbox = PendingCommands::default();
    let mut kinds = |app: &mut App, step: fn(&mut App)| {
        register_pending_commands(&mut inbox as *mut _);
        step(app);
        unregister_pending_commands();
        std::mem::take(&mut inbox.component_resyncs).iter().map(|resync| resync.kind()).collect::<Vec<_>>()
    };
    use ComponentResyncKind::*;
    let all = [Transform, Material, Physics, Script, Audio, Particle];
    let change = |app: &mut App| {
        let mut objects = tower();
        objects[0].as_object_mut().unwrap().remove("entityType");
        send(app, json!([objects[0]]));
    };
    assert_eq!(kinds(&mut app, change), all);
    assert_eq!(kinds(&mut app, undo), all);
    assert_eq!(kinds(&mut app, redo), all);
}

#[test]
fn a_request_is_refused_as_a_whole() {
    let refusal = |object: Value| {
        let payload = json!({ "label": "x", "objects": [{ "entityId": "a", "entityType": "cube", "parts": [] }, object] });
        super::commands::dispatch("write_prefab_objects", payload).unwrap_err()
    };
    let at = |scale: Value| json!([{ "transform": { "position": [0, 0, 0], "rotation": [0, 0, 0], "scale": scale } }]);
    for (object, reason) in [
        (json!({ "entityId": "b", "entityType": "gltf_mesh", "parts": [] }), "cannot make a Mesh"),
        (json!({ "entityId": "b", "entityType": "dragon", "parts": [] }), "dragon"),
        (json!({ "entityId": "", "parts": [] }), "no valid id"),
        (json!({ "entityId": "b", "parts": at(json!([1, 0, 1])) }), "not a usable number"),
        (json!({ "entityId": "b", "parts": [{ "material": { "metallic": 1 } }] }), "baseColor"),
        (json!({ "entityId": "b", "parts": [{ "joint": null }] }), "joint"),
        (json!({ "entityId": "b", "parent": "a", "parts": [] }), "parent"),
    ] {
        let error = refusal(object);
        assert!(error.contains(reason), "{error}");
    }
}
