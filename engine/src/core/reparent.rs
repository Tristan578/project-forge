//! Entity reparenting system.
//!
//! Handles reparenting entities in the scene hierarchy, including validation
//! for circular references and proper ChildOf/Children component management.

use std::collections::HashMap;

use bevy::prelude::*;

use super::entity_factory::Undeletable;
use super::entity_id::EntityId;
use super::pending_commands::{PendingCommands, ReparentRequest};
#[cfg(target_arch = "wasm32")]
use crate::bridge::events::emit_event;

/// System that processes reparent requests from the bridge.
///
/// It has the world to itself, so that each request is checked against what the ones before
/// it have done. With `Commands`, "A under B" and "B under A" in one frame both passed, and
/// made a loop (#10629).
pub fn apply_reparent_requests(world: &mut World) {
    let mut pending = world.resource_mut::<PendingCommands>();
    let requests = std::mem::take(&mut pending.reparent_requests);
    if requests.is_empty() {
        return;
    }
    // A move changes no id, so one map serves all of them.
    let mut ids = HashMap::new();
    for (entity, id) in world.query::<(Entity, &EntityId)>().iter(world) {
        ids.entry(id.0.clone()).or_insert(entity);
    }
    for request in requests {
        let error = process_reparent(world, &ids, &request).err();
        emit_reparent_result(&request, error);
    }
}

/// Process a single reparent request. The error is shown to the person.
fn process_reparent(world: &mut World, ids: &HashMap<String, Entity>, request: &ReparentRequest) -> Result<(), String> {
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
    world.entity_mut(entity).remove::<ChildOf>();
    if let Some(parent) = new_parent {
        let index = place_in(world, parent, request.insert_index);
        world.entity_mut(parent).insert_children(index, &[entity]);
    }
    Ok(())
}

/// Where in the `Children` of `parent` the place `wanted` is. A place counts only what the
/// hierarchy shows, which has an `EntityId`. An imported model, a tilemap and an effect also
/// have children without one. No place, or one past the end, is after all of them.
fn place_in(world: &World, parent: Entity, wanted: Option<usize>) -> usize {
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
fn emit_reparent_result(request: &ReparentRequest, error: Option<String>) {
    let payload = serde_json::json!({
        "success": error.is_none(),
        "entityId": request.entity_id,
        "requestId": request.request_id,
        "error": error,
    });

    emit_event("REPARENT_RESULT", &payload);
}

/// No-op on non-wasm targets.
#[cfg(not(target_arch = "wasm32"))]
fn emit_reparent_result(_request: &ReparentRequest, _error: Option<String>) {}

#[cfg(test)]
mod tests {
    use super::*;

    fn world(ids: &[&str]) -> (World, Vec<Entity>) {
        let mut world = World::new();
        world.insert_resource(PendingCommands::default());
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

    #[test]
    fn refuses_with_a_reason() {
        let (mut world, e) = world(&["a", "b"]);
        let ids = HashMap::from([("a".to_string(), e[0]), ("b".to_string(), e[1])]);
        let mut refusal = |entity: &str, parent: &str| {
            let request = ReparentRequest {
                entity_id: entity.into(), new_parent_id: Some(parent.into()), insert_index: None, request_id: None,
            };
            process_reparent(&mut world, &ids, &request).unwrap_err()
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
        let reason = process_reparent(&mut world, &ids, &request).unwrap_err();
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
