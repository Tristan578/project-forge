#![cfg(test)]
//! Undoing a merge or a cut brings back its sources with everything that was
//! under them (#10607). The children of a source move to the result.

use bevy::ecs::system::RunSystemOnce;
use bevy::prelude::*;

use crate::core::entity_factory::{apply_redo_requests, apply_undo_requests, Undeletable};
use crate::core::entity_id::{EntityId, EntityName, EntityVisible};
use crate::core::entity_tree::{replace_sources, SourceHierarchy};
use crate::core::history::{
    queue_redo_from_bridge, queue_undo_from_bridge, EntitySnapshot, HistoryStack, TransformSnapshot, UndoableAction,
};
use crate::core::pending_commands::EntityType;
use crate::core::quality::QualitySettings;

/// (id, parent, children, pose in the world) of every object, sorted by id.
type Scene = Vec<(String, Option<String>, Vec<String>, Mat4)>;

fn app() -> App {
    let mut app = App::new();
    app.add_plugins(TransformPlugin)
        .insert_resource(HistoryStack::default())
        .insert_resource(QualitySettings::default())
        .insert_resource(Assets::<Mesh>::default())
        .insert_resource(Assets::<StandardMaterial>::default())
        .add_systems(Update, (apply_undo_requests, apply_redo_requests));
    // floor > (table > (vase, leg > screw, cloth), rug), and a chair.
    for (i, (id, parent)) in [
        ("floor", None), ("table", Some("floor")), ("rug", Some("floor")),
        ("vase", Some("table")), ("leg", Some("table")), ("cloth", Some("table")),
        ("screw", Some("leg")), ("chair", None),
    ].into_iter().enumerate() {
        spawn(&mut app, id, i as f32 + 1.0, parent);
    }
    app.update();
    app
}

fn spawn(app: &mut App, id: &str, x: f32, parent: Option<&str>) {
    let parent = parent.map(|p| find(app, p));
    // Uniform scales, so that a pose survives being written as a `Transform`.
    let transform = Transform::from_xyz(x, 1.0, -x).with_rotation(Quat::from_rotation_z(x)).with_scale(Vec3::splat(1.5));
    let entity = app
        .world_mut()
        .spawn((EntityType::Cube, EntityId(id.into()), EntityName(id.into()), EntityVisible(true), transform))
        .id();
    if let Some(parent) = parent {
        app.world_mut().entity_mut(entity).insert(ChildOf(parent));
    }
}

fn find(app: &mut App, id: &str) -> Entity {
    let world = app.world_mut();
    world.query::<(Entity, &EntityId)>().iter(world).find(|(_, eid)| eid.0 == id).unwrap_or_else(|| panic!("no '{id}'")).0
}

fn scene(app: &mut App) -> Scene {
    app.update();
    let world = app.world_mut();
    let name = |e: Entity| world.get::<EntityId>(e).expect("has an id").0.clone();
    let mut query = world.try_query::<(&EntityId, &GlobalTransform, Option<&ChildOf>, Option<&Children>)>().unwrap();
    let mut scene: Scene = query
        .iter(world)
        .map(|(id, pose, parent, children)| {
            let children = children.map(|c| c.iter().map(name).collect()).unwrap_or_default();
            (id.0.clone(), parent.map(|p| name(p.parent())), children, pose.to_matrix())
        })
        .collect();
    scene.sort_by(|a, b| a.0.cmp(&b.0));
    scene
}

#[track_caller]
fn assert_same(actual: &Scene, expected: &Scene) {
    let shape = |s: &Scene| s.iter().map(|(id, parent, children, _)| (id.clone(), parent.clone(), children.clone())).collect::<Vec<_>>();
    assert_eq!(shape(actual), shape(expected));
    for (a, e) in actual.iter().zip(expected) {
        assert!(a.3.abs_diff_eq(e.3, 1e-3), "'{}' moved: {} is not {}", a.0, a.3, e.3);
    }
}

fn entry<'a>(scene: &'a Scene, id: &str) -> &'a (String, Option<String>, Vec<String>, Mat4) {
    scene.iter().find(|e| e.0 == id).unwrap_or_else(|| panic!("no '{id}'"))
}

/// What the two bridge systems do once they have the geometry of the result.
fn merge(app: &mut App, ids: &[&str], delete_sources: bool, cut: bool) {
    let sources: Vec<Entity> = if delete_sources { ids.iter().map(|id| find(app, id)).collect() } else { vec![] };
    let step = move |mut commands: Commands, tree: SourceHierarchy, all: Query<(&EntityId, &Transform)>, mut history: ResMut<HistoryStack>| {
        let snapshot = |id: &str, transform: &Transform| {
            EntitySnapshot::new(id.into(), EntityType::Cube, id.into(), TransformSnapshot::from(transform))
        };
        let result_snapshot = snapshot("result", &Transform::IDENTITY);
        let result = commands
            .spawn((EntityType::Cube, EntityId("result".into()), EntityName("result".into()), EntityVisible(true), Transform::IDENTITY))
            .id();
        let sources = sources.iter().map(|e| {
            let (id, transform) = all.get(*e).unwrap();
            (*e, snapshot(&id.0, transform))
        });
        let replaced = tree.record(sources.collect());
        replace_sources(&mut commands, &replaced, result);
        history.push(if cut {
            UndoableAction::CsgOperation { replaced, result_snapshot }
        } else {
            UndoableAction::CombineMeshes { replaced, result_snapshot }
        });
    };
    app.world_mut().run_system_once(step).unwrap();
}

fn undo(app: &mut App) -> Scene {
    queue_undo_from_bridge();
    scene(app)
}

fn redo(app: &mut App) -> Scene {
    queue_redo_from_bridge();
    scene(app)
}

#[test]
fn undo_brings_back_every_object_and_redo_gives_the_first_result() {
    // Separate objects; a parent with its own child; the same object twice; a
    // source below a child that stays.
    for (ids, gone) in [
        (&["table", "chair"][..], &["table", "chair"][..]),
        (&["leg", "table"], &["leg", "table"]),
        (&["table", "table"], &["table"]),
        (&["screw", "table"], &["screw", "table"]),
        (&["floor", "chair"], &["floor", "chair"]),
    ] {
        for cut in [false, true] {
            let mut app = app();
            let before = scene(&mut app);
            merge(&mut app, ids, true, cut);
            let after = scene(&mut app);
            assert_eq!(after.len(), before.len() - gone.len() + 1, "{ids:?} lost or kept something");
            for (id, _, _, pose) in &before {
                if !gone.contains(&id.as_str()) {
                    assert!(entry(&after, id).3.abs_diff_eq(*pose, 1e-3), "merging {ids:?} moved '{id}'");
                }
            }
            assert_same(&undo(&mut app), &before);
            assert_same(&redo(&mut app), &after);
            assert_same(&undo(&mut app), &before);
        }
    }
}

#[test]
fn the_children_of_the_sources_move_to_the_result() {
    let mut app = app();
    merge(&mut app, &["table", "chair"], true, false);
    let after = scene(&mut app);
    assert_eq!(entry(&after, "result").2, ["vase", "leg", "cloth"]);
    assert_eq!(entry(&after, "leg").2, ["screw"]);
    assert_eq!(entry(&after, "floor").2, ["rug"]);
}

#[test]
fn sources_that_stay_are_not_restored_a_second_time() {
    for cut in [false, true] {
        let mut app = app();
        let before = scene(&mut app);
        merge(&mut app, &["table", "chair"], false, cut);
        let after = scene(&mut app);
        assert_eq!(after.len(), before.len() + 1);
        assert_same(&undo(&mut app), &before);
        assert_same(&redo(&mut app), &after);
    }
}

#[test]
fn redo_takes_along_an_object_that_was_put_under_a_source_since() {
    let mut app = app();
    merge(&mut app, &["table", "leg"], true, false);
    undo(&mut app);
    let (chair, table) = (find(&mut app, "chair"), find(&mut app, "table"));
    app.world_mut().entity_mut(chair).insert(ChildOf(table));
    let pose = entry(&scene(&mut app), "chair").3;
    let after = redo(&mut app);
    assert_eq!(entry(&after, "chair").1.as_deref(), Some("result"));
    assert!(entry(&after, "chair").3.abs_diff_eq(pose, 1e-3));
    // No step holds the move, so undo leaves the chair where it is in the world.
    let undone = undo(&mut app);
    assert_eq!(entry(&undone, "chair").1, None);
    assert!(entry(&undone, "chair").3.abs_diff_eq(pose, 1e-3));
}

#[test]
fn a_child_that_cannot_be_deleted_survives_the_merge() {
    let mut app = app();
    let vase = find(&mut app, "vase");
    app.world_mut().entity_mut(vase).insert(Undeletable);
    let before = scene(&mut app);
    merge(&mut app, &["table", "chair"], true, false);
    assert!(app.world().get_entity(vase).is_ok());
    assert_same(&undo(&mut app), &before);
}

#[test]
fn the_geometry_of_a_nested_source_is_placed_where_the_object_is_in_the_world() {
    let mut app = app();
    let scene = scene(&mut app);
    for id in ["chair", "table", "screw"] {
        let entity = find(&mut app, id);
        let pose = app
            .world_mut()
            .run_system_once(move |tree: SourceHierarchy| tree.world_pose(entity).to_matrix())
            .unwrap();
        assert!(pose.abs_diff_eq(entry(&scene, id).3, 1e-3), "'{id}' is placed wrongly");
    }
}

#[test]
fn a_source_under_another_source_is_recorded_as_deleted_and_not_as_moved() {
    let mut app = app();
    merge(&mut app, &["table", "leg"], true, false);
    let action = app.world_mut().resource_mut::<HistoryStack>().pop_undo();
    let Some(UndoableAction::CombineMeshes { replaced, .. }) = action else { panic!("no merge was recorded") };
    let deleted: Vec<_> = replaced.deleted.iter().map(|d| d.snapshot.entity_id.as_str()).collect();
    let moved: Vec<_> = replaced.moved.iter().map(|m| (m.entity_id.as_str(), m.parent_id.as_str(), m.sibling_index)).collect();
    assert_eq!(deleted, ["table", "leg"]);
    assert_eq!(moved, [("vase", "table", 0), ("cloth", "table", 2), ("screw", "leg", 0)]);
}

fn put_under(app: &mut App, child: &str, parent: &str) {
    let (child, parent) = (find(app, child), find(app, parent));
    app.world_mut().entity_mut(child).insert(ChildOf(parent));
}

/// Moving an object is not a history step, so the old parent of a child can be under
/// that child when the merge is undone. A scene with a loop cannot be opened.
#[test]
fn undo_makes_no_loop_when_the_old_parent_is_under_the_child_now() {
    for cut in [false, true] {
        let mut app = app();
        merge(&mut app, &["table", "chair"], true, cut);
        put_under(&mut app, "floor", "vase");
        let moved = scene(&mut app);
        let undone = undo(&mut app);
        // The vase cannot go back under the table, so it stays where it is.
        assert_eq!(entry(&undone, "vase").1, None);
        assert_eq!(entry(&undone, "floor").1.as_deref(), Some("vase"));
        assert_eq!(entry(&undone, "table").1.as_deref(), Some("floor"));
        assert_eq!(entry(&undone, "table").2, ["leg", "cloth"]);
        for id in ["vase", "floor", "rug"] {
            assert!(entry(&undone, id).3.abs_diff_eq(entry(&moved, id).3, 1e-3), "'{id}' moved");
        }
        redo(&mut app);
        undo(&mut app);
    }
}

/// Two children that lead to a loop only together: the first goes back, the second stays.
#[test]
fn undo_makes_no_loop_across_two_moved_children() {
    let mut app = app();
    spawn(&mut app, "shed", 9.0, None);
    put_under(&mut app, "chair", "shed");
    spawn(&mut app, "cushion", 1.0, Some("chair"));
    merge(&mut app, &["table", "chair"], true, false);
    put_under(&mut app, "floor", "cushion");
    put_under(&mut app, "shed", "vase");
    let undone = undo(&mut app);
    let parents = ["vase", "table", "floor", "cushion", "chair", "shed"].map(|id| entry(&undone, id).1.as_deref());
    assert_eq!(parents, [Some("table"), Some("floor"), Some("cushion"), None, Some("shed"), Some("vase")]);
}

/// Nothing may make a loop. If one is there, a delete must end and not hang the tab.
#[test]
fn a_delete_ends_when_the_hierarchy_has_a_loop() {
    use crate::core::entity_tree::{collect_trees, despawn_recorded};
    let mut world = World::new();
    let [a, b, c] = ["a", "b", "c"].map(|id| world.spawn((EntityId(id.into()), Transform::default())).id());
    for (child, parent) in [(a, b), (b, c), (c, b)] {
        world.entity_mut(child).insert(ChildOf(parent));
    }
    let trees = world.run_system_once(move |tree: Query<(Option<&ChildOf>, Option<&Children>)>| collect_trees(&[a], &tree, |_| true));
    assert_eq!(trees.unwrap().len(), 1);
    let pose = world.run_system_once(move |tree: SourceHierarchy| tree.world_pose(a));
    assert_eq!(pose.unwrap(), GlobalTransform::default());
    despawn_recorded(&mut world.commands(), vec!["a".into(), "b".into(), "c".into()]);
    world.flush();
    assert_eq!(world.query::<&EntityId>().iter(&world).count(), 0);
}

/// A shelf that is wider than high, with a cube on it that is turned by 45 degrees. The
/// cube is drawn as a flat diamond, which no `Transform` can hold (#10631).
fn turned_cube_under_uneven_scale(app: &mut App) -> Entity {
    let shelf = Transform::from_xyz(1.0, 0.0, 0.0).with_scale(Vec3::new(2.0, 1.0, 1.0));
    let turned = Transform::from_xyz(0.5, 2.0, 0.0).with_rotation(Quat::from_rotation_z(45f32.to_radians()));
    for (id, transform, parent) in [
        ("shelf", shelf, None),
        ("diamond", turned, Some("shelf")),
        // Not turned back exactly, so it is skewed too. The tray lies as the shelf does.
        ("cup", Transform::from_rotation(Quat::from_rotation_z(0.3)), Some("diamond")),
        ("tray", Transform::from_xyz(0.0, 1.0, 0.0), Some("shelf")),
    ] {
        spawn(app, id, 0.0, parent);
        let entity = find(app, id);
        app.world_mut().entity_mut(entity).insert(transform);
    }
    app.update();
    find(app, "diamond")
}

#[test]
fn a_skewed_source_is_merged_and_cut_as_it_is_drawn() {
    use crate::core::csg::{bevy_mesh_to_csg, csg_to_bevy_mesh, perform_csg, CsgOperation};
    use crate::core::procedural_mesh::{combine_meshes_data, mesh_geometry};
    let mut app = app();
    let diamond = turned_cube_under_uneven_scale(&mut app);
    let drawn = *app.world().get::<GlobalTransform>(diamond).unwrap();
    let pose = app.world_mut().run_system_once(move |tree: SourceHierarchy| tree.world_pose(diamond)).unwrap();

    let cube = Mesh::from(Cuboid::from_length(1.0));
    let (positions, normals, indices) = mesh_geometry(&cube).unwrap();
    let corners: Vec<Vec3> = positions.iter().map(|p| drawn.transform_point(Vec3::from(*p))).collect();
    let merged = combine_meshes_data(vec![(positions, normals, indices, pose)]);

    let far = bevy_mesh_to_csg(&cube, Transform::from_xyz(50.0, 0.0, 0.0)).unwrap();
    let whole = perform_csg(&bevy_mesh_to_csg(&cube, pose).unwrap(), &far, CsgOperation::Subtract).unwrap();
    let (_, cut) = csg_to_bevy_mesh(&whole).unwrap();

    for (what, (positions, normals, indices)) in [("merge", merged), ("cut", (cut.positions, cut.normals, cut.indices))] {
        let points: Vec<Vec3> = positions.into_iter().map(Vec3::from).collect();
        for corner in &corners {
            assert!(points.iter().any(|p| p.distance(*corner) < 1e-4), "{what}: no point at {corner}");
        }
        for point in &points {
            assert!(corners.iter().any(|c| c.distance(*point) < 1e-4), "{what}: {point} is no corner");
        }
        for face in indices.chunks(3) {
            let [a, b, c] = [0, 1, 2].map(|i| points[face[i] as usize]);
            let out = (b - a).cross(c - a).normalize();
            for i in face {
                assert!(Vec3::from(normals[*i as usize]).dot(out) > 0.9999, "{what}: a face is lit wrongly");
            }
        }
    }
}

#[test]
fn children_whose_shape_cannot_be_kept_are_named() {
    let mut app = app();
    turned_cube_under_uneven_scale(&mut app);
    // The vase and the others under the table have even scales above them.
    for (source, names) in [("shelf", vec!["diamond"]), ("diamond", vec!["cup"]), ("table", vec![])] {
        let entity = find(&mut app, source);
        let reshaped = app.world_mut().run_system_once(move |tree: SourceHierarchy| {
            let source = EntitySnapshot::new("source".into(), EntityType::Cube, "source".into(), TransformSnapshot::from(&Transform::IDENTITY));
            tree.reshaped(&tree.record(vec![(entity, source)]).moved)
        });
        assert_eq!(reshaped.unwrap(), names, "of '{source}'");
    }
}
