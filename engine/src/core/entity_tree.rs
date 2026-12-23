//! Deleting an object and everything under it, and bringing it all back (#10579).
//!
//! Despawning a parent despawns its children with it. A history step that names
//! only the object it was asked about therefore loses the rest, and nothing can
//! bring them back. So a delete records the whole tree ([`collect_trees`]), undo
//! rebuilds the hierarchy ([`attach_restored`]), and nothing here ever despawns
//! an object that no history step holds ([`despawn_recorded`]).

use bevy::ecs::system::SystemParam;
use bevy::prelude::*;
use std::collections::{HashMap, HashSet};

use super::entity_id::EntityId;
use super::history::{DeletedEntity, EntitySnapshot, MovedChild, ReplacedSources, TransformSnapshot};

/// The objects of one delete, parents before their children.
///
/// `requested` that sit under another requested object come with that object.
/// Only `Children` are followed, in their order, and without recursion: a scene
/// file can nest deeper than the WASM stack. `is_recordable` says no for what a
/// delete must leave alone; nothing under such an object is collected.
///
/// Returns each entity with its position among its siblings, for the objects at
/// the top of a tree. The others are restored in the order they are listed in.
pub fn collect_trees(
    requested: &[Entity],
    hierarchy: &Query<(Option<&ChildOf>, Option<&Children>)>,
    is_recordable: impl Fn(Entity) -> bool,
) -> Vec<(Entity, Option<usize>)> {
    let wanted: HashSet<Entity> = requested.iter().copied().collect();
    let parent_of = |entity: Entity| hierarchy.get(entity).ok().and_then(|(parent, _)| parent.map(ChildOf::parent));

    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for &root in requested {
        if std::iter::successors(parent_of(root), |e| parent_of(*e)).any(|e| wanted.contains(&e)) {
            continue;
        }
        let index = parent_of(root)
            .and_then(|parent| hierarchy.get(parent).ok())
            .and_then(|(_, siblings)| siblings?.iter().position(|e| e == root));
        let mut stack = vec![(root, index)];
        while let Some((entity, index)) = stack.pop() {
            if !is_recordable(entity) || !seen.insert(entity) {
                continue;
            }
            out.push((entity, index));
            if let Ok((_, Some(children))) = hierarchy.get(entity) {
                stack.extend(children.iter().rev().map(|child| (child, None)));
            }
        }
    }
    out
}

/// The hierarchy as a merge or a cut needs to read it before it changes it.
#[derive(SystemParam)]
pub struct SourceHierarchy<'w, 's> {
    ids: Query<'w, 's, &'static EntityId>,
    links: Query<'w, 's, (Option<&'static ChildOf>, Option<&'static Children>)>,
    transforms: Query<'w, 's, &'static Transform>,
}

impl SourceHierarchy<'_, '_> {
    /// The parent, if it has an id, and the position among its children.
    fn place(&self, entity: Entity) -> Option<(String, usize)> {
        let parent = self.links.get(entity).ok()?.0?.parent();
        let index = self.links.get(parent).ok()?.1?.iter().position(|e| e == entity)?;
        Some((self.ids.get(parent).ok()?.0.clone(), index))
    }

    /// The pose of an object in the world. `Transform` is relative to the parent,
    /// and the geometry of a result is in world space.
    pub fn world_transform(&self, entity: Entity) -> Transform {
        let local = |e: Entity| self.transforms.get(e).copied().unwrap_or_default();
        let parent_of = |e: Entity| Some(self.links.get(e).ok()?.0?.parent());
        std::iter::successors(parent_of(entity), |e| parent_of(*e))
            .fold(local(entity), |pose, ancestor| local(ancestor).mul_transform(pose))
    }

    /// Record the sources of a merge or a cut that will be deleted, and the
    /// children that [`replace_sources`] will move from them to the result.
    pub fn record(&self, sources: Vec<(Entity, EntitySnapshot)>) -> ReplacedSources {
        let doomed: HashSet<Entity> = sources.iter().map(|(entity, _)| *entity).collect();
        let mut recorded = HashSet::new();
        let mut out = ReplacedSources::default();
        for (entity, mut snapshot) in sources {
            // The same object can be named twice.
            if !recorded.insert(entity) {
                continue;
            }
            let place = self.place(entity);
            snapshot.parent_id = place.as_ref().map(|(parent_id, _)| parent_id.clone());
            let parent_id = snapshot.entity_id.clone();
            out.deleted.push(DeletedEntity { snapshot, sibling_index: place.map(|(_, index)| index) });

            let children = self.links.get(entity).ok().and_then(|(_, children)| children);
            for (sibling_index, child) in children.into_iter().flat_map(|c| c.iter()).enumerate() {
                if doomed.contains(&child) {
                    continue;
                }
                if let (Ok(id), Ok(transform)) = (self.ids.get(child), self.transforms.get(child)) {
                    out.moved.push(MovedChild {
                        entity_id: id.0.clone(),
                        parent_id: parent_id.clone(),
                        sibling_index,
                        transform: TransformSnapshot::from(transform),
                    });
                }
            }
        }
        out
    }
}

/// Despawn the sources of a merge or a cut, and move what was under them to the
/// result, where it is in the world (#10607).
///
/// Used for the first time and for redo. Redo looks at the children again, so an
/// object that was put under a source since the undo moves too.
pub fn replace_sources(commands: &mut Commands, replaced: &ReplacedSources, result: Entity) {
    let sources: HashSet<String> = replaced.deleted.iter().map(|d| d.snapshot.entity_id.clone()).collect();
    if sources.is_empty() {
        return;
    }
    let ids = sources.iter().cloned().collect();
    commands.queue(move |world: &mut World| {
        let mut query = world.query::<(Entity, &EntityId, Option<&Children>)>();
        let doomed: Vec<(Entity, Vec<Entity>)> = query
            .iter(world)
            .filter(|(_, id, _)| sources.contains(&id.0))
            .map(|(entity, _, children)| (entity, children.map(|c| c.iter().collect()).unwrap_or_default()))
            .collect();
        let entities: HashSet<Entity> = doomed.iter().map(|(entity, _)| *entity).collect();
        for child in doomed.into_iter().flat_map(|(_, children)| children) {
            if world.get::<EntityId>(child).is_some() && !entities.contains(&child) {
                world.entity_mut(child).set_parent_in_place(result);
            }
        }
    });
    despawn_recorded(commands, ids);
}

/// Give the children that moved to a result their old pose, and list the links
/// that put them back. [`attach_restored`] makes the links, together with those
/// of the sources: they share parents, and one order gives all of them their
/// old position.
fn moved_links(
    commands: &mut Commands,
    moved: &[MovedChild],
    restored: &HashMap<&str, Entity>,
    live_entity: &impl Fn(&str) -> Option<Entity>,
) -> Vec<(Entity, Entity, usize)> {
    let mut links = Vec::new();
    for child in moved {
        let parent = restored.get(child.parent_id.as_str()).copied().or_else(|| live_entity(&child.parent_id));
        if let (Some(parent), Some(entity)) = (parent, live_entity(&child.entity_id)) {
            commands.entity(entity).insert(child.transform.to_transform());
            links.push((parent, entity, child.sibling_index));
        }
    }
    links
}

/// Put restored objects back under their parents, and `moved` children too.
///
/// `restored` maps the ids this undo spawned. Objects go back to their old
/// position among their siblings, lowest first, so that each position still
/// means what it meant when it was recorded. Transforms are local, so an object
/// under its old parent is where it was in the world. A parent that is gone
/// leaves the object at the top level.
pub fn attach_restored(
    commands: &mut Commands,
    deleted: &[DeletedEntity],
    moved: &[MovedChild],
    restored: &HashMap<&str, Entity>,
    live_entity: impl Fn(&str) -> Option<Entity>,
) {
    let mut links = moved_links(commands, moved, restored, &live_entity);
    for entry in deleted {
        let Some(parent_id) = entry.snapshot.parent_id.as_deref() else { continue };
        let Some(&child) = restored.get(entry.snapshot.entity_id.as_str()) else { continue };
        match restored.get(parent_id).copied().or_else(|| live_entity(parent_id)) {
            Some(parent) => links.push((parent, child, entry.sibling_index.unwrap_or(usize::MAX))),
            None => tracing::warn!(
                "undo: the parent '{}' of '{}' no longer exists; restored at the top level",
                parent_id,
                entry.snapshot.entity_id,
            ),
        }
    }
    // Stable, so objects without a position keep the order they were recorded in.
    links.sort_by_key(|(_, _, index)| *index);
    for (parent, child, index) in links {
        // An index past the end appends.
        commands.entity(parent).insert_children(index, &[child]);
    }
}

/// Despawn exactly the objects with these ids.
///
/// Despawning is recursive, and `ids` may not be all there is under them: moving
/// an object in the hierarchy is not a history step, so the person can have put
/// one there since, and the editor camera can never be deleted. Such an object
/// moves to the top level, where it is in the world. Children without an
/// `EntityId` (tile sprites, particle emitters) belong to their parent and go.
pub fn despawn_recorded(commands: &mut Commands, ids: Vec<String>) {
    commands.queue(move |world: &mut World| {
        let ids: HashSet<String> = ids.into_iter().collect();
        let mut query = world.query::<(Entity, &EntityId, Option<&ChildOf>)>();
        let mut doomed = HashSet::new();
        let mut children = Vec::new();
        for (entity, id, parent) in query.iter(world) {
            if ids.contains(&id.0) {
                doomed.insert(entity);
            } else if let Some(parent) = parent {
                children.push((entity, parent.parent()));
            }
        }
        for (child, parent) in children {
            if doomed.contains(&parent) {
                world.entity_mut(child).remove_parent_in_place();
            }
        }
        for entity in doomed {
            // Already gone when its parent went first.
            if let Ok(entity) = world.get_entity_mut(entity) {
                entity.despawn();
            }
        }
    });
}
