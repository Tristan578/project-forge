//! Deleting an object and everything under it, and bringing it all back (#10579).
//!
//! Despawning a parent despawns its children with it. A history step that names
//! only the object it was asked about therefore loses the rest, and nothing can
//! bring them back. So a delete records the whole tree ([`collect_trees`]), undo
//! rebuilds the hierarchy ([`attach_restored`]), and nothing here ever despawns
//! an object that no history step holds ([`despawn_recorded`]).

use bevy::prelude::*;
use std::collections::{HashMap, HashSet};

use super::entity_id::EntityId;
use super::history::DeletedEntity;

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

/// Put restored objects back under their parents.
///
/// `restored` maps the ids this undo spawned. Objects at the top of a tree go
/// back to their old position among their siblings, lowest first, so that each
/// position still means what it meant when it was recorded. Transforms are local,
/// so an object under its old parent is where it was in the world. A parent that
/// is gone leaves the object at the top level.
pub fn attach_restored(
    commands: &mut Commands,
    deleted: &[DeletedEntity],
    restored: &HashMap<&str, Entity>,
    live_entity: impl Fn(&str) -> Option<Entity>,
) {
    let mut links: Vec<(Entity, Entity, usize)> = Vec::new();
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
