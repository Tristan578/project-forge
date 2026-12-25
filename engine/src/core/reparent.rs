//! Entity reparenting system.
//!
//! Handles reparenting entities in the scene hierarchy, including validation
//! for circular references and proper ChildOf/Children component management.

use std::collections::HashMap;

use bevy::prelude::*;

use super::entity_factory::Undeletable;
use super::entity_id::{EntityId, EntityName};
use super::history::{HierarchyMove, HierarchyPlace, HistoryStack, UndoableAction};
use super::pending_commands::{PendingCommands, ReparentRequest};
use super::root_order::{shown_roots, RootOrder};
#[cfg(target_arch = "wasm32")]
use crate::bridge::events::emit_event;

/// System that processes reparent requests from the bridge.
///
/// It has the world to itself, so that each request is checked against what the ones before
/// it have done. With `Commands`, "A under B" and "B under A" in one frame both passed, and
/// made a loop (#10629).
///
/// In the frame of Stop it leaves them for the next one. The history still belongs to the game
/// then, and a move that the author made during Play could not be undone.
pub fn apply_reparent_requests(world: &mut World) {
    if world.get_resource::<HistoryStack>().is_some_and(HistoryStack::is_playing) {
        return;
    }
    let mut pending = world.resource_mut::<PendingCommands>();
    let requests = std::mem::take(&mut pending.reparent_requests);
    if requests.is_empty() {
        return;
    }
    // Before any place is recorded: this also corrects the order of the top level.
    shown_roots(world);
    // A move changes no id, so one map serves all of them.
    let ids = entities_by_id(world);
    let mut moves = Vec::new();
    for request in requests {
        let from = ids.get(&request.entity_id).and_then(|entity| place_of(world, *entity));
        let error = process_reparent(world, &ids, &request, Place::Shown(request.insert_index)).err();
        let to = ids.get(&request.entity_id).and_then(|entity| place_of(world, *entity));
        if let (Some(from), Some(to)) = (from, to) {
            if from != to {
                let name = ids.get(&request.entity_id).and_then(|entity| world.get::<EntityName>(*entity));
                let name = name.map_or_else(|| "Entity".to_string(), |name| name.0.clone());
                moves.push(HierarchyMove { entity_id: request.entity_id.clone(), name, from, to });
            }
        }
        emit_reparent_result(&request.entity_id, request.request_id.as_deref(), error);
    }
    // One step: objects that are selected move together, and come back together.
    if !moves.is_empty() {
        if let Some(mut history) = world.get_resource_mut::<HistoryStack>() {
            history.push(UndoableAction::Reparent { moves });
        }
    }
}

fn entities_by_id(world: &mut World) -> HashMap<String, Entity> {
    let mut ids = HashMap::new();
    for (entity, id) in world.query::<(Entity, &EntityId)>().iter(world) {
        ids.entry(id.0.clone()).or_insert(entity);
    }
    ids
}

/// Where an object is now. `None` when its parent has no id, so that no history step could name it.
fn place_of(world: &World, entity: Entity) -> Option<HierarchyPlace> {
    let Some(parent) = world.get::<ChildOf>(entity).map(ChildOf::parent) else {
        let index = world.get_resource::<RootOrder>()?.place_of(&world.get::<EntityId>(entity)?.0)?;
        return Some(HierarchyPlace { parent_id: None, index });
    };
    let parent_id = Some(world.get::<EntityId>(parent)?.0.clone());
    let index = world.get::<Children>(parent)?.iter()
        .take_while(|child| *child != entity)
        .filter(|child| world.entity(*child).contains::<EntityId>())
        .count();
    Some(HierarchyPlace { parent_id, index })
}

/// Undo or redo of moves: puts each object at its place, one after the other.
///
/// The same rules hold as for a move by the author. A move that is refused leaves its object
/// where it is, and the author hears of it. The history goes back in order, so that happens
/// only when a step was lost.
pub struct PutBack(pub Vec<(String, HierarchyPlace)>);

impl Command for PutBack {
    type Out = ();

    fn apply(self, world: &mut World) {
        let ids = entities_by_id(world);
        for (entity_id, place) in self.0 {
            let request = ReparentRequest {
                insert_index: Some(place.index),
                entity_id,
                new_parent_id: place.parent_id,
                request_id: None,
            };
            if let Err(error) = process_reparent(world, &ids, &request, Place::Recorded(place.index)) {
                tracing::warn!("undo or redo of a move: '{}': {error}", request.entity_id);
                emit_reparent_result(&request.entity_id, None, Some(error));
            }
        }
    }
}

/// How a place at the top level is counted. In a parent both count alike.
enum Place {
    /// Among the rows that the hierarchy shows, without the object itself. `None`: after them.
    Shown(Option<usize>),
    /// As in [`HierarchyPlace`].
    Recorded(usize),
}

/// Process a single reparent request. The error is shown to the person.
fn process_reparent(
    world: &mut World,
    ids: &HashMap<String, Entity>,
    request: &ReparentRequest,
    place: Place,
) -> Result<(), String> {
    let find = |id: &str| ids.get(id).copied();
    let entity = find(&request.entity_id).ok_or("It is no longer in the scene")?;
    let new_parent = match &request.new_parent_id {
        Some(id) => Some(find(id).ok_or("The object to put it in is no longer in the scene")?),
        None => None,
    };

    if let Some(parent) = new_parent {
        // Whatever removes an object removes what is in it: another scene, a deletion, an
        // undo. None of them may take the editor camera along (#10629).
        if world.entity(entity).contains::<Undeletable>() {
            return Err("The editor camera cannot be put into an object".to_string());
        }
        if is_in(world, parent, entity) {
            return Err("An object cannot be put into itself, or into an object that it contains".to_string());
        }
    }

    // Also when the parent stays: the place counts the other children.
    let was_inside = world.entity_mut(entity).take::<ChildOf>().is_some();
    if let Some(parent) = new_parent {
        let index = place_in(world, parent, request.insert_index);
        world.entity_mut(parent).insert_children(index, &[entity]);
        world.get_resource_or_init::<RootOrder>().remove(&request.entity_id);
        return Ok(());
    }
    let index = match place {
        Place::Recorded(index) => Some(index),
        Place::Shown(wanted) => place_at_top(world, &request.entity_id, was_inside, wanted),
    };
    if let Some(index) = index {
        world.get_resource_or_init::<RootOrder>().put(&request.entity_id, index);
    }
    Ok(())
}

/// The place in [`RootOrder`], without `id`, that puts it at `wanted` among the rows shown.
/// `None` when it is there already: with a deleted object next to it, another place could
/// look the same, and make a step in the history that changes nothing.
fn place_at_top(world: &mut World, id: &str, was_inside: bool, wanted: Option<usize>) -> Option<usize> {
    let mut rows = shown_roots(world);
    let now = rows.iter().position(|row| row == id)?;
    rows.remove(now);
    let wanted = wanted.unwrap_or(rows.len()).min(rows.len());
    if wanted == now && !was_inside {
        return None;
    }
    let next = rows.get(wanted).map(String::as_str);
    Some(world.resource::<RootOrder>().place_before(id, next))
}

/// Where in the `Children` of `parent` the place `wanted` is. A place counts only what the
/// hierarchy shows, which has an `EntityId`. An imported model, a tilemap and an effect also
/// have children without one. No place, or one past the end, is after all of them.
pub(super) fn place_in(world: &World, parent: Entity, wanted: Option<usize>) -> usize {
    let children = world.get::<Children>(parent).map_or(&[][..], |children| children);
    let mut shown = (0..children.len()).filter(|index| world.entity(children[*index]).contains::<EntityId>());
    wanted.and_then(|wanted| shown.nth(wanted)).unwrap_or(children.len())
}

/// Whether `entity` is `container`, or somewhere inside it.
fn is_in(world: &World, entity: Entity, container: Entity) -> bool {
    let mut current = entity;
    loop {
        if current == container {
            return true;
        }
        match world.get::<ChildOf>(current) {
            Some(child_of) => current = child_of.parent(),
            None => return false,
        }
    }
}

/// Emit reparent result event to JavaScript.
#[cfg(target_arch = "wasm32")]
fn emit_reparent_result(entity_id: &str, request_id: Option<&str>, error: Option<String>) {
    let payload = serde_json::json!({
        "success": error.is_none(),
        "entityId": entity_id,
        "requestId": request_id,
        "error": error,
    });

    emit_event("REPARENT_RESULT", &payload);
}

/// No-op on non-wasm targets.
#[cfg(not(target_arch = "wasm32"))]
fn emit_reparent_result(_entity_id: &str, _request_id: Option<&str>, _error: Option<String>) {}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::entity_factory::{apply_redo_requests, apply_undo_requests};
    use crate::core::history::{queue_redo_from_bridge, queue_undo_from_bridge};

    fn world(ids: &[&str]) -> (World, Vec<Entity>) {
        let mut world = World::new();
        world.insert_resource(PendingCommands::default());
        world.init_resource::<RootOrder>();
        let entities = ids.iter().map(|id| world.spawn(EntityId(id.to_string())).id()).collect();
        (world, entities)
    }

    /// Ask for these moves in one frame: what, into what, at which place.
    fn ask(world: &mut World, moves: &[(&str, Option<&str>, Option<usize>)]) {
        for (entity, parent, index) in moves {
            world.resource_mut::<PendingCommands>().queue_reparent(ReparentRequest {
                entity_id: entity.to_string(),
                new_parent_id: parent.map(str::to_string),
                insert_index: *index,
                request_id: None,
            });
        }
        world.run_system_cached(apply_reparent_requests).unwrap();
    }

    fn parent(world: &World, entity: Entity) -> Option<Entity> {
        world.get::<ChildOf>(entity).map(ChildOf::parent)
    }

    fn children(world: &World, entity: Entity) -> Vec<Entity> {
        world.get::<Children>(entity).map(|children| children.to_vec()).unwrap_or_default()
    }

    #[test]
    fn two_moves_in_one_frame_cannot_make_a_loop() {
        let (mut world, e) = world(&["a", "b"]);
        ask(&mut world, &[("a", Some("b"), None), ("b", Some("a"), None)]);
        assert_eq!((parent(&world, e[0]), parent(&world, e[1])), (Some(e[1]), None));

        let (mut world, e) = self::world(&["a", "b", "c"]);
        ask(&mut world, &[("a", Some("b"), None), ("b", Some("c"), None), ("c", Some("a"), None)]);
        assert_eq!([e[0], e[1], e[2]].map(|x| parent(&world, x)), [Some(e[1]), Some(e[2]), None]);
    }

    #[test]
    fn a_later_move_builds_on_an_earlier_one() {
        // b is in a, so a can go into b only once b is out.
        let (mut world, e) = world(&["a", "b"]);
        ask(&mut world, &[("b", Some("a"), None)]);
        ask(&mut world, &[("b", None, None), ("a", Some("b"), None)]);
        assert_eq!((parent(&world, e[0]), parent(&world, e[1])), (Some(e[1]), None));
    }

    /// Undo or redo the last step with the systems of the editor.
    fn step(world: &mut World, undo: bool) {
        world.init_resource::<Assets<Mesh>>();
        world.init_resource::<Assets<StandardMaterial>>();
        world.init_resource::<crate::core::quality::QualitySettings>();
        if undo {
            queue_undo_from_bridge();
            world.run_system_cached(apply_undo_requests).unwrap();
        } else {
            queue_redo_from_bridge();
            world.run_system_cached(apply_redo_requests).unwrap();
        }
        world.flush();
    }

    #[test]
    fn undo_puts_moved_objects_back_at_their_places_and_redo_moves_them_again() {
        let (mut world, e) = world(&["p", "q", "a", "b", "c"]);
        ask(&mut world, &[("a", Some("p"), None), ("b", Some("p"), None), ("c", Some("p"), None)]);
        // As in an imported model: a child that no command can name.
        let hidden = world.spawn_empty().id();
        world.entity_mut(e[0]).insert_children(0, &[hidden]);
        world.insert_resource(HistoryStack::default());
        let before = children(&world, e[0]);

        // Two selected objects go into another one, in one step.
        ask(&mut world, &[("a", Some("q"), None), ("b", Some("q"), None)]);
        assert_eq!((children(&world, e[0]), children(&world, e[1])), (vec![hidden, e[4]], vec![e[2], e[3]]));
        step(&mut world, true);
        assert_eq!((children(&world, e[0]), children(&world, e[1])), (before.clone(), vec![]));
        step(&mut world, false);
        assert_eq!((children(&world, e[0]), children(&world, e[1])), (vec![hidden, e[4]], vec![e[2], e[3]]));
        step(&mut world, true);

        // Up within its parent, and out to the top level.
        ask(&mut world, &[("c", Some("p"), Some(0))]);
        assert_ne!(children(&world, e[0]), before);
        step(&mut world, true);
        assert_eq!(children(&world, e[0]), before);
        ask(&mut world, &[("b", None, None)]);
        assert_eq!(parent(&world, e[3]), None);
        step(&mut world, true);
        assert_eq!(children(&world, e[0]), before);
    }

    #[test]
    fn objects_at_the_top_level_go_to_their_place_and_back() {
        let (mut world, e) = world(&["a", "b", "c", "d"]);
        world.insert_resource(HistoryStack::default());
        let mut seen = vec![shown_roots(&mut world)];
        let mut act = |world: &mut World, moves: &[(&str, Option<&str>, Option<usize>)], after: &[&str]| {
            ask(world, moves);
            assert_eq!(shown_roots(world), after);
            seen.push(shown_roots(world));
        };
        act(&mut world, &[("c", None, Some(0))], &["c", "a", "b", "d"]);
        // Two together, down behind the last one.
        act(&mut world, &[("c", None, Some(3)), ("a", None, Some(3))], &["b", "d", "c", "a"]);
        act(&mut world, &[("d", Some("b"), None)], &["b", "c", "a"]);
        act(&mut world, &[("d", None, Some(1))], &["b", "d", "c", "a"]);
        act(&mut world, &[("b", None, None)], &["d", "c", "a", "b"]);
        for before in seen.iter().rev().skip(1) {
            step(&mut world, true);
            assert_eq!(&shown_roots(&mut world), before);
        }
        for after in &seen[1..] {
            step(&mut world, false);
            assert_eq!(&shown_roots(&mut world), after);
        }
        assert_eq!(parent(&world, e[3]), None);
    }

    /// A deleted object keeps its place, which must not show in the places that people name.
    #[test]
    fn a_deleted_object_does_not_count_at_the_top_level() {
        let (mut world, e) = world(&["a", "gone", "b", "c", "late"]);
        world.despawn(e[1]);
        world.despawn(e[4]);
        world.insert_resource(HistoryStack::default());
        ask(&mut world, &[("b", None, Some(1)), ("c", None, Some(2)), ("c", None, None)]);
        assert!(!world.resource::<HistoryStack>().can_undo());
        ask(&mut world, &[("a", None, Some(1))]);
        assert_eq!(shown_roots(&mut world), ["b", "a", "c"]);
        step(&mut world, true);
        world.spawn(EntityId("gone".into()));
        assert_eq!(shown_roots(&mut world), ["a", "gone", "b", "c"]);
    }

    #[test]
    fn a_move_that_is_refused_or_changes_nothing_is_no_step() {
        let (mut world, _) = world(&["a", "b"]);
        ask(&mut world, &[("b", Some("a"), None)]);
        world.insert_resource(HistoryStack::default());
        ask(&mut world, &[("a", Some("b"), None), ("b", Some("a"), None), ("a", None, None)]);
        assert!(!world.resource::<HistoryStack>().can_undo());
    }

    #[test]
    fn a_move_in_the_frame_of_stop_waits_and_can_be_undone() {
        use crate::core::engine_mode::EngineMode;
        use crate::core::history::follow_engine_mode;
        let (mut world, e) = world(&["a", "b"]);
        world.insert_resource(HistoryStack::default());
        world.insert_resource(EngineMode::Play);
        world.run_system_cached(follow_engine_mode).unwrap();
        // Stop comes after `First`, and the editor's systems run in the same frame.
        world.insert_resource(EngineMode::Edit);
        ask(&mut world, &[("b", Some("a"), None)]);
        assert_eq!(parent(&world, e[1]), None);
        world.run_system_cached(follow_engine_mode).unwrap();
        ask(&mut world, &[]);
        assert_eq!(parent(&world, e[1]), Some(e[0]));
        step(&mut world, true);
        assert_eq!(parent(&world, e[1]), None);
    }

    /// Neither can happen while the history is whole: these steps are made up.
    #[test]
    fn undo_makes_no_loop_and_keeps_the_editor_camera_out_of_objects() {
        let (mut world, e) = world(&["a", "b", "camera"]);
        world.entity_mut(e[2]).insert(Undeletable);
        ask(&mut world, &[("b", Some("a"), None)]);
        let top = || HierarchyPlace { parent_id: None, index: 0 };
        let lost = |id: &str, parent: &str| HierarchyMove {
            entity_id: id.into(), name: id.into(), from: HierarchyPlace { parent_id: Some(parent.into()), index: 0 }, to: top(),
        };
        let mut history = HistoryStack::default();
        history.push(UndoableAction::Reparent { moves: vec![lost("a", "b"), lost("camera", "a")] });
        world.insert_resource(history);
        step(&mut world, true);
        assert_eq!([e[0], e[1], e[2]].map(|x| parent(&world, x)), [None, Some(e[0]), None]);
    }

    /// The hidden children of a tilemap and an effect are made anew, before or behind the others.
    #[test]
    fn undo_counts_the_place_without_hidden_children() {
        let (mut world, e) = world(&["p", "a", "b"]);
        ask(&mut world, &[("a", Some("p"), None), ("b", Some("p"), None)]);
        world.insert_resource(HistoryStack::default());
        ask(&mut world, &[("b", None, None)]);
        let hidden = world.spawn_empty().id();
        world.entity_mut(e[0]).insert_children(0, &[hidden]);
        step(&mut world, true);
        assert_eq!(children(&world, e[0]), [hidden, e[1], e[2]]);
        ask(&mut world, &[("a", None, None)]);
        step(&mut world, true);
        assert_eq!(children(&world, e[0]), [hidden, e[1], e[2]]);
    }

    #[test]
    fn the_undo_button_names_what_moved() {
        let (mut world, e) = world(&["a", "b", "c"]);
        world.entity_mut(e[1]).insert(EntityName("Door".to_string()));
        world.insert_resource(HistoryStack::default());
        ask(&mut world, &[("b", Some("a"), None)]);
        assert_eq!(world.resource::<HistoryStack>().undo_description().unwrap(), "Move 'Door' in the hierarchy");
        ask(&mut world, &[("b", None, None), ("c", Some("a"), None)]);
        assert_eq!(world.resource::<HistoryStack>().undo_description().unwrap(), "Move 2 objects in the hierarchy");
    }

    #[test]
    fn undo_leaves_out_an_object_whose_parent_is_gone() {
        let (mut world, e) = world(&["p", "a", "b"]);
        ask(&mut world, &[("a", Some("p"), None), ("b", Some("p"), None)]);
        world.insert_resource(HistoryStack::default());
        ask(&mut world, &[("a", None, None)]);
        world.despawn(e[0]);
        step(&mut world, true);
        assert_eq!(parent(&world, e[1]), None);
    }

    #[test]
    fn refuses_with_a_reason() {
        let (mut world, e) = world(&["a", "b"]);
        let ids = HashMap::from([("a".to_string(), e[0]), ("b".to_string(), e[1])]);
        let mut refusal = |entity: &str, parent: &str| {
            let request = ReparentRequest {
                entity_id: entity.into(), new_parent_id: Some(parent.into()), insert_index: None, request_id: None,
            };
            process_reparent(&mut world, &ids, &request, Place::Shown(None)).unwrap_err()
        };
        assert!(refusal("a", "a").contains("into itself"));
        assert!(refusal("x", "a").contains("no longer in the scene"));
        assert!(refusal("a", "x").contains("no longer in the scene"));
        assert_eq!(parent(&world, e[0]), None);
    }

    #[test]
    fn puts_an_object_at_its_place() {
        let (mut world, e) = world(&["p", "a", "b", "c"]);
        ask(&mut world, &[("a", Some("p"), None), ("b", Some("p"), None), ("c", Some("p"), Some(0))]);
        assert_eq!(children(&world, e[0]), [e[3], e[1], e[2]]);
        // Within the same parent, and past the end.
        ask(&mut world, &[("c", Some("p"), Some(1)), ("a", Some("p"), Some(9))]);
        assert_eq!(children(&world, e[0]), [e[3], e[2], e[1]]);
    }

    /// Moving A down in [hidden, A, B] changed nothing, and was announced as done.
    #[test]
    fn a_place_counts_only_what_the_hierarchy_shows() {
        let (mut world, e) = world(&["p", "a", "b"]);
        let [first, last] = [world.spawn_empty().id(), world.spawn_empty().id()];
        world.entity_mut(e[0]).add_children(&[first, e[1], e[2], last]);
        let mut shown_after = |entity: &str, index: usize| {
            ask(&mut world, &[(entity, Some("p"), Some(index))]);
            let all = children(&world, e[0]);
            assert_eq!(all.len(), 4);
            all.into_iter().filter(|child| ![first, last].contains(child)).collect::<Vec<_>>()
        };
        assert_eq!(shown_after("a", 1), [e[2], e[1]]);
        assert_eq!(shown_after("a", 0), [e[1], e[2]]);
        assert_eq!(shown_after("b", 0), [e[2], e[1]]);
        assert_eq!(shown_after("b", 9), [e[1], e[2]]);
    }

    /// Opening or creating a scene removes every object that is not `Undeletable`, with what
    /// is in it. So the camera must never be in one.
    #[test]
    fn the_editor_camera_outlives_the_scene() {
        let (mut world, e) = world(&["a", "camera"]);
        world.entity_mut(e[1]).insert(Undeletable);
        let request = ReparentRequest { entity_id: "camera".into(), new_parent_id: Some("a".into()), insert_index: None, request_id: None };
        let ids = HashMap::from([("a".to_string(), e[0]), ("camera".to_string(), e[1])]);
        let reason = process_reparent(&mut world, &ids, &request, Place::Shown(None)).unwrap_err();
        assert_eq!(reason, "The editor camera cannot be put into an object");
        assert_eq!(parent(&world, e[1]), None);

        let scene: Vec<Entity> = world
            .query_filtered::<Entity, (With<EntityId>, Without<Undeletable>)>().iter(&world).collect();
        for entity in scene {
            world.despawn(entity);
        }
        assert!(world.get_entity(e[1]).is_ok());
    }
}
