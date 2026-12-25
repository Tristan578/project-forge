//! The order of the objects at the top level of the hierarchy (#10709).
//!
//! An object in a parent has its place in Bevy's `Children`. The top level has no such list,
//! and a query returns objects by the components they have, so adding a component moved an
//! object to another row.

use std::collections::{HashMap, HashSet};

use bevy::ecs::lifecycle::HookContext;
use bevy::ecs::world::DeferredWorld;
use bevy::prelude::*;

use super::engine_mode::EngineMode;
use super::entity_factory::Undeletable;
use super::entity_id::EntityId;
use super::history::EntitySnapshot;

/// The ids of the top level, in their order. New objects go to the end.
///
/// Objects that were deleted stay in it. So whatever brings one back, undo or Stop, finds its
/// old place, and the places that the history recorded stay true. A running game does not
/// change it, because Stop takes back what the game did.
#[derive(Resource, Default, Debug)]
pub struct RootOrder {
    ids: Vec<String>,
    known: HashSet<String>,
}

impl RootOrder {
    fn add(&mut self, id: &str) {
        if self.known.insert(id.to_string()) {
            self.ids.push(id.to_string());
        }
    }

    /// Where `id` is among all ids, deleted ones too. This is what the history records.
    pub fn place_of(&self, id: &str) -> Option<usize> {
        self.ids.iter().position(|other| other == id)
    }

    /// The place, counted without `id`, that is directly before `next`, or else the last one.
    pub fn place_before(&self, id: &str, next: Option<&str>) -> usize {
        let others = || self.ids.iter().filter(|other| *other != id);
        others().position(|other| Some(other.as_str()) == next).unwrap_or_else(|| others().count())
    }

    pub fn remove(&mut self, id: &str) {
        if self.known.remove(id) {
            self.ids.retain(|other| other != id);
        }
    }

    /// Puts `id` at a place that is counted without it.
    pub fn put(&mut self, id: &str, place: usize) {
        self.remove(id);
        self.known.insert(id.to_string());
        self.ids.insert(place.min(self.ids.len()), id.to_string());
    }

    /// How many of `roots` stand before `id`.
    pub fn row_among<'a>(&self, id: &str, roots: impl Iterator<Item = &'a str>) -> usize {
        let Some(at) = self.place_of(id) else { return 0 };
        let before: HashSet<&str> = self.ids[..at].iter().map(String::as_str).collect();
        roots.filter(|root| before.contains(root)).count()
    }

    /// Sorts top-level objects. Those that it does not know come last, as they were.
    pub fn sort(&self, ids: &mut [String]) {
        let place: HashMap<&str, usize> = self.ids.iter().enumerate().map(|(at, id)| (id.as_str(), at)).collect();
        ids.sort_by_key(|id| place.get(id.as_str()).copied().unwrap_or(usize::MAX));
    }
}

/// Runs for every object that gets an `EntityId`, in the order in which they are made. On
/// `insert` and not on `add`: a new object can get the id that the browser chose as its second.
pub fn on_new_object(mut world: DeferredWorld, context: HookContext) {
    if world.get_resource::<EngineMode>().is_some_and(|mode| !mode.is_edit()) {
        return;
    }
    let Some(id) = world.get::<EntityId>(context.entity).map(|id| id.0.clone()) else { return };
    if let Some(mut order) = world.get_resource_mut::<RootOrder>() {
        order.add(&id);
    }
}

/// Another scene: `roots` with the editor camera behind the first `camera_row` of them, or
/// before all. Call it after the old objects are despawned and before the new ones are spawned.
pub fn start_over(commands: &mut Commands, roots: Vec<String>, camera_row: Option<usize>) {
    commands.queue(move |world: &mut World| {
        let mut order = RootOrder::default();
        roots.iter().for_each(|id| order.add(id));
        for id in world.query_filtered::<&EntityId, With<Undeletable>>().iter(world) {
            order.put(&id.0, camera_row.unwrap_or(0));
        }
        world.insert_resource(order);
    });
}

/// The objects at the top level that the hierarchy shows, in their order.
///
/// Also corrects the list: something other than a move can have put an object into a parent
/// or out of one.
pub fn shown_roots(world: &mut World) -> Vec<String> {
    let mut roots = Vec::new();
    let mut inside = Vec::new();
    let mut objects = world.query::<(&EntityId, Option<&ChildOf>)>();
    for (id, parent) in objects.iter(world) {
        let is_inside = parent.is_some_and(|parent| world.get::<EntityId>(parent.parent()).is_some());
        if is_inside { &mut inside } else { &mut roots }.push(id.0.clone());
    }
    let mut order = world.get_resource_or_init::<RootOrder>();
    if inside.iter().any(|id| order.known.contains(id)) {
        let inside: HashSet<String> = inside.into_iter().collect();
        order.ids.retain(|id| !inside.contains(id));
        order.known.retain(|id| !inside.contains(id));
    }
    roots.iter().for_each(|id| order.add(id));
    order.sort(&mut roots);
    roots
}

/// The objects of a scene file in the order of the hierarchy: each one before what is in it.
///
/// Opening a scene gives siblings the order in which the file lists them. `children` has the
/// ids in each parent. An object that neither names is kept, at the end.
pub fn in_hierarchy_order(
    mut entities: Vec<EntitySnapshot>,
    order: &RootOrder,
    children: &HashMap<String, Vec<String>>,
) -> Vec<EntitySnapshot> {
    let ids: HashSet<&str> = entities.iter().map(|entity| entity.entity_id.as_str()).collect();
    let mut roots: Vec<String> = entities.iter()
        .filter(|entity| entity.parent_id.as_deref().is_none_or(|parent| !ids.contains(parent)))
        .map(|entity| entity.entity_id.clone())
        .collect();
    order.sort(&mut roots);

    // A list and not recursion: a scene can nest deeper than the stack.
    let mut place: HashMap<String, usize> = HashMap::with_capacity(entities.len());
    let mut open: Vec<&str> = roots.iter().rev().map(String::as_str).collect();
    while let Some(id) = open.pop() {
        if place.contains_key(id) {
            continue;
        }
        place.insert(id.to_string(), place.len());
        open.extend(children.get(id).into_iter().flatten().rev().map(String::as_str));
    }
    entities.sort_by_key(|entity| place.get(&entity.entity_id).copied().unwrap_or(usize::MAX));
    entities
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::history::TransformSnapshot;
    use crate::core::pending_commands::EntityType;

    fn world() -> World {
        let mut world = World::new();
        world.init_resource::<RootOrder>();
        world
    }

    fn object(world: &mut World, id: &str) -> Entity {
        world.spawn(EntityId(id.into())).id()
    }

    #[test]
    fn a_component_does_not_move_an_object_and_new_ones_go_to_the_end() {
        let mut world = world();
        let a = object(&mut world, "a");
        object(&mut world, "b");
        world.entity_mut(a).insert(EntityType::Cube);
        object(&mut world, "c");
        assert_eq!(shown_roots(&mut world), ["a", "b", "c"]);
    }

    #[test]
    fn an_object_whose_id_is_replaced_keeps_the_order_in_which_it_was_made() {
        let mut world = world();
        // The kinds differ, so that a query would list them the other way round.
        world.spawn((EntityId("b".into()), EntityType::Cube)).insert(EntityId("chosen".into()));
        object(&mut world, "a");
        world.spawn((EntityId("d".into()), EntityType::Cube)).insert(EntityId("last".into()));
        assert_eq!(shown_roots(&mut world), ["chosen", "a", "last"]);
    }

    #[test]
    fn an_object_that_comes_back_has_its_old_place() {
        let mut world = world();
        let a = object(&mut world, "a");
        object(&mut world, "b");
        world.despawn(a);
        assert_eq!(shown_roots(&mut world), ["b"]);
        object(&mut world, "c");
        object(&mut world, "a");
        assert_eq!(shown_roots(&mut world), ["a", "b", "c"]);
    }

    #[test]
    fn what_a_game_makes_does_not_stay_in_the_list() {
        let mut world = world();
        object(&mut world, "a");
        world.insert_resource(EngineMode::Play);
        object(&mut world, "bullet");
        assert_eq!(world.resource::<RootOrder>().ids, ["a"]);
    }

    #[test]
    fn follows_objects_that_got_or_lost_a_parent_without_a_move() {
        let mut world = world();
        let [a, b] = ["a", "b"].map(|id| object(&mut world, id));
        object(&mut world, "c");
        world.entity_mut(a).insert(ChildOf(b));
        assert_eq!(shown_roots(&mut world), ["b", "c"]);
        world.entity_mut(a).remove::<ChildOf>();
        assert_eq!(shown_roots(&mut world), ["b", "c", "a"]);
    }

    #[test]
    fn another_scene_has_the_order_of_its_file_after_the_editor_camera() {
        let mut world = world();
        world.spawn((EntityId("camera".into()), Undeletable));
        for id in ["b", "a"] {
            object(&mut world, id);
        }
        let old: Vec<Entity> = world.query_filtered::<Entity, (With<EntityId>, Without<Undeletable>)>().iter(&world).collect();
        old.into_iter().for_each(|entity| { world.despawn(entity); });
        // The ids are the same when a scene is opened again. In a running game too.
        world.insert_resource(EngineMode::Play);
        start_over(&mut world.commands(), vec!["a".into(), "b".into()], None);
        world.flush();
        for id in ["b", "a"] {
            object(&mut world, id);
        }
        assert_eq!(shown_roots(&mut world), ["camera", "a", "b"]);

        // The camera is not in the file, only its row.
        start_over(&mut world.commands(), vec!["a".into(), "b".into()], Some(1));
        world.flush();
        assert_eq!(shown_roots(&mut world), ["a", "camera", "b"]);
        assert_eq!(world.resource::<RootOrder>().row_among("camera", ["b", "a"].into_iter()), 1);
    }

    #[test]
    fn a_file_lists_objects_as_the_hierarchy_shows_them() {
        let entity = |id: &str, parent: Option<&str>| {
            let mut entity = EntitySnapshot::new(
                id.into(), EntityType::Cube, id.into(), TransformSnapshot::from(&Transform::default()),
            );
            entity.parent_id = parent.map(str::to_string);
            entity
        };
        let mut order = RootOrder::default();
        ["b", "a"].iter().for_each(|id| order.add(id));
        let children = HashMap::from([
            ("a".to_string(), vec!["a2".to_string(), "a1".to_string()]),
            ("a1".to_string(), vec!["deep".to_string()]),
        ]);
        let entities = vec![
            entity("deep", Some("a1")), entity("lost", Some("camera")), entity("a", None),
            entity("a1", Some("a")), entity("b", None), entity("a2", Some("a")),
        ];
        let ids: Vec<String> = in_hierarchy_order(entities, &order, &children).into_iter().map(|e| e.entity_id).collect();
        assert_eq!(ids, ["b", "a", "a2", "a1", "deep", "lost"]);
    }
}
