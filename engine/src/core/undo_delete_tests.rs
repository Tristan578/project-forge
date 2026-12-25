#![cfg(test)]
//! Undoing a delete brings back everything the delete removed (#10579).
//!
//! Despawning a parent despawns its children, so a delete that records only the
//! objects it was asked to delete loses the rest for good.

use bevy::prelude::*;

use crate::core::component_resync::ComponentResync;
use crate::core::entity_factory::{
    apply_delete_requests, apply_redo_requests, apply_undo_requests, Undeletable,
};
use crate::core::entity_id::{EntityId, EntityName, EntityVisible};
use crate::core::history::{
    queue_redo_from_bridge, queue_undo_from_bridge, EntitySnapshot, HistoryStack, TransformSnapshot, UndoableAction,
};
use crate::core::material::MaterialData;
use crate::core::pending_commands::{DeleteRequest, EntityType, PendingCommands};
use crate::core::quality::QualitySettings;
use crate::core::scripting::ScriptData;
use crate::core::selection::{Selection, SelectionChangedEvent};

fn base_world() -> World {
    let mut world = World::new();
    world.insert_resource(PendingCommands::default());
    world.insert_resource(HistoryStack::default());
    world.insert_resource(Selection::default());
    world.insert_resource(Assets::<Mesh>::default());
    world.insert_resource(Assets::<StandardMaterial>::default());
    world.insert_resource(QualitySettings::default());
    world.init_resource::<Messages<SelectionChangedEvent>>();
    world
}

/// A cube called `id` at a local pose nobody could get by default.
fn spawn(world: &mut World, id: &str, x: f32, parent: Option<&str>) -> Entity {
    let parent = parent.map(|p| find(world, p).expect("parent exists"));
    let entity = world
        .spawn((
            EntityId(id.to_string()),
            EntityType::Cube,
            EntityName(format!("name of {id}")),
            EntityVisible(true),
            Transform::from_xyz(x, 1.0, 0.0)
                .with_rotation(Quat::from_rotation_y(0.5))
                .with_scale(Vec3::splat(2.0)),
            MaterialData { metallic: 0.25 + x / 100.0, ..default() },
        ))
        .id();
    if let Some(parent) = parent {
        world.entity_mut(entity).insert(ChildOf(parent));
    }
    entity
}

fn find(world: &mut World, id: &str) -> Option<Entity> {
    let mut query = world.query::<(Entity, &EntityId)>();
    let found: Vec<Entity> = query.iter(world).filter(|(_, eid)| eid.0 == id).map(|(e, _)| e).collect();
    assert!(found.len() <= 1, "{} entities are called '{id}'", found.len());
    found.first().copied()
}

fn ids(world: &mut World) -> Vec<String> {
    let mut query = world.query::<&EntityId>();
    let mut ids: Vec<String> = query.iter(world).map(|eid| eid.0.clone()).collect();
    ids.sort();
    ids
}

fn id_of(world: &World, entity: Entity) -> String {
    world.get::<EntityId>(entity).expect("has an id").0.clone()
}

fn parent_of(world: &mut World, id: &str) -> Option<String> {
    let entity = find(world, id).unwrap_or_else(|| panic!("'{id}' is gone"));
    let parent = world.get::<ChildOf>(entity)?.parent();
    Some(id_of(world, parent))
}

fn children_of(world: &mut World, id: &str) -> Vec<String> {
    let entity = find(world, id).unwrap_or_else(|| panic!("'{id}' is gone"));
    let children: Vec<Entity> = world.get::<Children>(entity).map(|c| c.iter().collect()).unwrap_or_default();
    children.into_iter().map(|child| id_of(world, child)).collect()
}

/// The pose in the world, from the chain of parents.
fn world_pose(world: &mut World, id: &str) -> Mat4 {
    let mut entity = find(world, id).unwrap_or_else(|| panic!("'{id}' is gone"));
    let mut pose = world.get::<Transform>(entity).expect("has a transform").to_matrix();
    while let Some(child_of) = world.get::<ChildOf>(entity) {
        entity = child_of.parent();
        pose = world.get::<Transform>(entity).expect("has a transform").to_matrix() * pose;
    }
    pose
}

macro_rules! run {
    ($world:expr, $system:expr) => {{
        let mut schedule = Schedule::default();
        schedule.add_systems($system);
        schedule.run($world);
    }};
}

fn delete(world: &mut World, ids: &[&str]) {
    world.resource_mut::<PendingCommands>().delete_requests.push(DeleteRequest {
        entity_ids: ids.iter().map(|id| id.to_string()).collect(),
    });
    run!(world, apply_delete_requests);
}

fn undo(world: &mut World) {
    queue_undo_from_bridge();
    run!(world, apply_undo_requests);
}

fn redo(world: &mut World) {
    queue_redo_from_bridge();
    run!(world, apply_redo_requests);
}

/// table > (lamp > (bulb, shade), book), and a chair beside the table.
fn furnished() -> World {
    let mut world = base_world();
    spawn(&mut world, "table", 1.0, None);
    spawn(&mut world, "lamp", 2.0, Some("table"));
    spawn(&mut world, "bulb", 3.0, Some("lamp"));
    spawn(&mut world, "shade", 4.0, Some("lamp"));
    spawn(&mut world, "book", 5.0, Some("table"));
    spawn(&mut world, "chair", 6.0, None);
    let lamp = find(&mut world, "lamp").unwrap();
    world.entity_mut(lamp).insert(ScriptData {
        source: "// lamp".to_string(),
        enabled: true,
        template: None,
    });
    world
}

const ALL: [&str; 6] = ["book", "bulb", "chair", "lamp", "shade", "table"];

#[test]
fn undoing_the_delete_of_a_parent_brings_back_the_whole_tree() {
    let mut world = furnished();
    let poses: Vec<Mat4> = ALL.iter().map(|id| world_pose(&mut world, id)).collect();

    delete(&mut world, &["table"]);
    assert_eq!(ids(&mut world), ["chair"]);
    undo(&mut world);

    assert_eq!(ids(&mut world), ALL);
    assert_eq!(parent_of(&mut world, "table"), None);
    assert_eq!(children_of(&mut world, "table"), ["lamp", "book"]);
    assert_eq!(children_of(&mut world, "lamp"), ["bulb", "shade"]);
    for (id, before) in ALL.iter().zip(poses) {
        assert!(world_pose(&mut world, id).abs_diff_eq(before, 1e-5), "'{id}' moved");
    }
    let lamp = find(&mut world, "lamp").unwrap();
    assert_eq!(world.get::<ScriptData>(lamp).expect("kept its script").source, "// lamp");
    let bulb = find(&mut world, "bulb").unwrap();
    assert_eq!(world.get::<MaterialData>(bulb).expect("kept its material").metallic, 0.28);
    assert_eq!(world.get::<EntityName>(bulb).expect("kept its name").0, "name of bulb");
}

#[test]
fn redo_removes_the_whole_tree_again_and_undo_still_works_after_it() {
    let mut world = furnished();
    delete(&mut world, &["table"]);
    undo(&mut world);
    redo(&mut world);
    assert_eq!(ids(&mut world), ["chair"]);
    undo(&mut world);
    assert_eq!(ids(&mut world), ALL);
    assert_eq!(children_of(&mut world, "lamp"), ["bulb", "shade"]);
}

#[test]
fn one_undo_restores_every_object_of_one_delete() {
    let mut world = furnished();
    // A parent, one of its own children and an unrelated object, children first.
    delete(&mut world, &["bulb", "chair", "lamp"]);
    assert_eq!(ids(&mut world), ["book", "table"]);
    undo(&mut world);
    assert_eq!(ids(&mut world), ALL);
    assert_eq!(children_of(&mut world, "table"), ["lamp", "book"]);
    assert_eq!(children_of(&mut world, "lamp"), ["bulb", "shade"]);
    assert!(!world.resource::<HistoryStack>().can_undo(), "one delete is one step");
}

#[test]
fn a_deleted_child_returns_to_its_place_under_its_parent() {
    let mut world = furnished();
    let before = world_pose(&mut world, "lamp");
    delete(&mut world, &["lamp"]);
    undo(&mut world);
    assert_eq!(children_of(&mut world, "table"), ["lamp", "book"]);
    assert!(world_pose(&mut world, "lamp").abs_diff_eq(before, 1e-5));
}

#[test]
fn a_child_named_before_its_deleted_parent_keeps_its_place_and_is_not_counted() {
    let mut world = furnished();
    delete(&mut world, &["shade", "lamp"]);
    let description = world.resource::<HistoryStack>().undo_description();
    assert_eq!(description.as_deref(), Some("Delete 'name of lamp'"));
    undo(&mut world);
    assert_eq!(children_of(&mut world, "lamp"), ["bulb", "shade"]);

    delete(&mut world, &["shade", "chair"]);
    let description = world.resource::<HistoryStack>().undo_description();
    assert_eq!(description.as_deref(), Some("Delete 2 objects"));
}

#[test]
fn several_deleted_siblings_return_in_their_order() {
    let mut world = base_world();
    spawn(&mut world, "root", 0.0, None);
    for id in ["a", "b", "c", "d", "e"] {
        spawn(&mut world, id, 1.0, Some("root"));
    }
    delete(&mut world, &["d", "a", "c"]);
    assert_eq!(children_of(&mut world, "root"), ["b", "e"]);
    undo(&mut world);
    assert_eq!(children_of(&mut world, "root"), ["a", "b", "c", "d", "e"]);
}

#[test]
fn two_deletes_in_one_frame_do_not_record_an_object_twice() {
    let mut world = furnished();
    for id in ["table", "lamp"] {
        world.resource_mut::<PendingCommands>().delete_requests.push(DeleteRequest {
            entity_ids: vec![id.to_string()],
        });
    }
    run!(&mut world, apply_delete_requests);
    undo(&mut world);
    assert_eq!(ids(&mut world), ALL);
    assert!(!world.resource::<HistoryStack>().can_undo());
}

#[test]
fn a_child_returns_as_a_top_level_object_when_its_parent_is_gone() {
    let mut world = furnished();
    let pose = world_pose(&mut world, "bulb");
    delete(&mut world, &["bulb"]);
    let lamp = find(&mut world, "lamp").unwrap();
    world.entity_mut(lamp).despawn();
    undo(&mut world);
    assert_eq!(parent_of(&mut world, "bulb"), None);
    assert!(world_pose(&mut world, "bulb").abs_diff_eq(pose, 1e-4), "it came back somewhere else");
}

#[test]
fn undo_does_not_add_a_second_copy_of_an_object_that_is_there() {
    // A safeguard: two objects with one id could not be told apart.
    let mut world = furnished();
    delete(&mut world, &["lamp"]);
    spawn(&mut world, "lamp", 2.0, Some("table"));
    undo(&mut world);
    assert_eq!(ids(&mut world), ALL);
    assert_eq!(children_of(&mut world, "table"), ["book", "lamp"]);
    assert_eq!(children_of(&mut world, "lamp"), ["bulb", "shade"]);
}

#[test]
fn redo_keeps_an_object_that_was_moved_under_the_tree_after_the_undo() {
    // A move that was not recorded: nothing could bring the chair back if redo
    // removed it. The author's own moves are steps (#10680).
    let mut world = furnished();
    delete(&mut world, &["table"]);
    undo(&mut world);
    let (chair, lamp) = (find(&mut world, "chair").unwrap(), find(&mut world, "lamp").unwrap());
    world.entity_mut(chair).insert(ChildOf(lamp));
    let pose = world_pose(&mut world, "chair");
    redo(&mut world);
    assert_eq!(ids(&mut world), ["chair"]);
    assert_eq!(parent_of(&mut world, "chair"), None);
    assert!(world_pose(&mut world, "chair").abs_diff_eq(pose, 1e-4));
}

#[test]
fn undoing_a_creation_keeps_an_object_that_was_moved_under_it() {
    let mut world = furnished();
    let snapshot = EntitySnapshot::new(
        "table".into(), EntityType::Cube, "table".into(), TransformSnapshot::from(&Transform::default()),
    );
    world.resource_mut::<HistoryStack>().push(UndoableAction::Spawn { snapshot });
    let pose = world_pose(&mut world, "lamp");
    undo(&mut world);
    assert_eq!(ids(&mut world), ["book", "bulb", "chair", "lamp", "shade"]);
    assert_eq!(parent_of(&mut world, "lamp"), None);
    assert_eq!(children_of(&mut world, "lamp"), ["bulb", "shade"]);
    assert!(world_pose(&mut world, "lamp").abs_diff_eq(pose, 1e-4));
}

#[test]
fn an_object_under_a_scale_of_zero_keeps_a_transform_that_can_be_saved() {
    let mut world = furnished();
    let table = find(&mut world, "table").unwrap();
    world.get_mut::<Transform>(table).unwrap().scale = Vec3::ZERO;
    let camera = spawn(&mut world, "camera", 9.0, Some("table"));
    world.entity_mut(camera).insert(Undeletable);
    let local = *world.get::<Transform>(camera).unwrap();
    delete(&mut world, &["lamp"]);
    delete(&mut world, &["table"]);
    assert_eq!(*world.get::<Transform>(camera).unwrap(), local);
    undo(&mut world);
    undo(&mut world);
    let mut transforms = world.query::<&Transform>();
    assert!(transforms.iter(&world).all(Transform::is_finite));
}

#[test]
fn redo_takes_the_objects_out_of_the_selection() {
    let mut world = furnished();
    delete(&mut world, &["table"]);
    undo(&mut world);
    let (bulb, chair) = (find(&mut world, "bulb").unwrap(), find(&mut world, "chair").unwrap());
    world.resource_mut::<Selection>().add(chair, "chair".into());
    world.resource_mut::<Selection>().add(bulb, "bulb".into());
    world.resource_mut::<Messages<SelectionChangedEvent>>().clear();
    redo(&mut world);
    let selection = world.resource::<Selection>();
    assert_eq!(selection.selected_ids(), ["chair"]);
    assert_eq!(selection.entities.iter().copied().collect::<Vec<_>>(), [chair]);
    assert_eq!((selection.primary, selection.primary_id.as_deref()), (Some(chair), Some("chair")));
    assert_eq!(world.resource::<Messages<SelectionChangedEvent>>().len(), 1);
}

#[test]
fn a_delete_and_its_undo_in_one_frame_leave_the_scene_as_it_was() {
    let mut world = furnished();
    world.resource_mut::<PendingCommands>().delete_requests.push(DeleteRequest { entity_ids: vec!["table".into()] });
    queue_undo_from_bridge();
    // The order that `bridge/mod.rs` registers, pinned in `schedule_smoke`.
    run!(&mut world, (apply_undo_requests, apply_delete_requests.before(apply_undo_requests)));
    assert_eq!(ids(&mut world), ALL);
    assert!(world.resource::<HistoryStack>().can_redo());
    redo(&mut world);
    assert_eq!(ids(&mut world), ["chair"]);
}

#[test]
fn deleting_a_parent_keeps_a_child_that_cannot_be_deleted() {
    let mut world = furnished();
    let camera = spawn(&mut world, "camera", 9.0, Some("lamp"));
    world.entity_mut(camera).insert(Undeletable);
    let pose = world_pose(&mut world, "camera");
    delete(&mut world, &["table"]);
    assert_eq!(ids(&mut world), ["camera", "chair"]);
    assert!(world_pose(&mut world, "camera").abs_diff_eq(pose, 1e-4));
    undo(&mut world);
    assert_eq!(ids(&mut world), ["book", "bulb", "camera", "chair", "lamp", "shade", "table"]);
}

#[test]
fn a_deleted_child_leaves_the_selection_with_its_parent() {
    let mut world = furnished();
    let (bulb, chair) = (find(&mut world, "bulb").unwrap(), find(&mut world, "chair").unwrap());
    {
        let mut selection = world.resource_mut::<Selection>();
        for (id, entity) in [("bulb", bulb), ("chair", chair)] {
            selection.entities.insert(entity);
            selection.entity_ids.insert(id.to_string());
        }
        selection.primary = Some(bulb);
        selection.primary_id = Some("bulb".to_string());
    }
    delete(&mut world, &["table"]);
    let selection = world.resource::<Selection>();
    assert_eq!(selection.selected_ids(), ["chair"]);
    assert_eq!(selection.primary, Some(chair));
    assert_eq!(selection.primary_id.as_deref(), Some("chair"));
}

#[test]
fn the_browser_is_told_about_every_restored_object() {
    let mut world = furnished();
    delete(&mut world, &["table"]);

    let mut pending = PendingCommands::default();
    crate::core::pending::register_pending_commands(&mut pending as *mut _);
    undo(&mut world);
    crate::core::pending::unregister_pending_commands();

    let mut reported: Vec<String> = pending
        .component_resyncs
        .iter()
        .filter(|r| matches!(r, ComponentResync::Material { .. }))
        .map(|r| r.entity_id().to_string())
        .collect();
    reported.sort();
    assert_eq!(reported, ["book", "bulb", "lamp", "shade", "table"]);
}

#[test]
fn a_very_deep_tree_survives_delete_and_undo() {
    let mut world = base_world();
    spawn(&mut world, "0", 0.0, None);
    let mut parent = find(&mut world, "0").unwrap();
    for i in 1..10_000 {
        let child = spawn(&mut world, &i.to_string(), 0.0, None);
        world.entity_mut(child).insert(ChildOf(parent));
        parent = child;
    }
    delete(&mut world, &["0"]);
    assert!(ids(&mut world).is_empty());
    undo(&mut world);
    assert_eq!(ids(&mut world).len(), 10_000);
    assert_eq!(parent_of(&mut world, "9999").as_deref(), Some("9998"));
}

/// An imported model has a hidden first child. The move is a step of its own (#10680), and
/// both steps have to count the places alike.
#[test]
fn an_object_moved_out_of_a_model_comes_back_to_its_place_after_the_model_was_deleted() {
    use crate::core::pending_commands::ReparentRequest;
    let mut world = base_world();
    let model = spawn(&mut world, "model", 0.0, None);
    let hidden = world.spawn(ChildOf(model)).id();
    for (x, id) in [(1.0, "a"), (2.0, "b"), (3.0, "c")] {
        spawn(&mut world, id, x, Some("model"));
    }
    let order = |world: &mut World| -> Vec<Option<String>> {
        let Some(model) = find(world, "model") else { return Vec::new() };
        let children: Vec<Entity> = world.get::<Children>(model).map(|c| c.to_vec()).unwrap_or_default();
        children.iter().map(|e| world.get::<EntityId>(*e).map(|id| id.0.clone())).collect()
    };
    let named = |ids: &[&str]| ids.iter().map(|id| Some(id.to_string())).collect::<Vec<_>>();
    world.resource_mut::<PendingCommands>().queue_reparent(ReparentRequest {
        entity_id: "a".into(), new_parent_id: None, insert_index: None, request_id: None,
    });
    world.run_system_cached(crate::core::reparent::apply_reparent_requests).unwrap();
    assert!(world.get_entity(hidden).is_ok());

    delete(&mut world, &["model"]);
    undo(&mut world);
    assert_eq!(order(&mut world), named(&["b", "c"]));
    undo(&mut world);
    assert_eq!(order(&mut world), named(&["a", "b", "c"]));
    redo(&mut world);
    redo(&mut world);
    assert_eq!(ids(&mut world), ["a"]);

    // A child of a parent that stays goes back to its own place, behind the hidden one.
    undo(&mut world);
    undo(&mut world);
    let model = find(&mut world, "model").unwrap();
    let hidden = world.spawn_empty().id();
    world.entity_mut(model).insert_children(0, &[hidden]);
    delete(&mut world, &["b"]);
    undo(&mut world);
    assert_eq!(order(&mut world), [vec![None], named(&["a", "b", "c"])].concat());
}

#[test]
fn deleted_objects_return_to_their_rows_at_the_top_level() {
    use crate::core::pending_commands::ReparentRequest;
    use crate::core::root_order::{shown_roots, RootOrder};
    let mut world = base_world();
    world.init_resource::<RootOrder>();
    for id in ["a", "b", "c", "d"] {
        spawn(&mut world, id, 0.0, None);
    }
    delete(&mut world, &["b", "c"]);
    world.resource_mut::<PendingCommands>().queue_reparent(ReparentRequest {
        entity_id: "a".into(), new_parent_id: None, insert_index: None, request_id: None,
    });
    world.run_system_cached(crate::core::reparent::apply_reparent_requests).unwrap();
    assert_eq!(shown_roots(&mut world), ["d", "a"]);
    undo(&mut world);
    undo(&mut world);
    assert_eq!(shown_roots(&mut world), ["a", "b", "c", "d"]);
    redo(&mut world);
    redo(&mut world);
    assert_eq!(shown_roots(&mut world), ["d", "a"]);
}

#[test]
fn undo_survives_a_parent_that_is_removed_before_the_children_are_attached() {
    use crate::core::entity_tree::attach_restored;
    use crate::core::history::DeletedEntity;
    let mut world = base_world();
    let parent = spawn(&mut world, "parent", 0.0, None);
    let child = spawn(&mut world, "child", 0.0, None);
    let mut snapshot = EntitySnapshot::new(
        "child".into(), EntityType::Cube, "child".into(), TransformSnapshot::from(&Transform::default()),
    );
    snapshot.parent_id = Some("parent".into());
    let deleted = [DeletedEntity { snapshot, sibling_index: Some(0), world_transform: None }];
    world.commands().entity(parent).despawn();
    attach_restored(&mut world.commands(), &deleted, &[], &[("child", child)].into(), |_| Some(parent));
    world.flush();
    assert_eq!(ids(&mut world), ["child"]);
    assert_eq!(parent_of(&mut world, "child"), None);
}
