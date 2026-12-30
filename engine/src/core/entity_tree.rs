//! Deleting an object and everything under it, and bringing it all back (#10579).
//!
//! Despawning a parent despawns its children with it. A history step that names
//! only the object it was asked about therefore loses the rest, and nothing can
//! bring them back. So a delete records the whole tree ([`collect_trees`]), undo
//! rebuilds the hierarchy ([`attach_restored`]), and nothing here ever despawns
//! an object that no history step holds ([`despawn_recorded`]).

use bevy::ecs::system::SystemParam;
use bevy::prelude::*;
use std::borrow::Cow;
use std::collections::{HashMap, HashSet};

use super::entity_id::{EntityId, EntityName};
use super::history::{DeletedEntity, EntitySnapshot, MovedChild, ReplacedSources, TransformSnapshot};
use super::selection::{Selection, SelectionChangedEvent};

/// The objects of one delete, parents before their children.
///
/// `requested` that sit under another requested object come with that object.
/// Only `Children` are followed, in their order, and without recursion: a scene
/// file can nest deeper than the WASM stack. A child without an `EntityId` ends
/// its branch. Only parts of an object lack one (tile sprites, the nodes of an
/// imported model), and nothing a person made can be put under them. `is_recordable` says no for what a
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
        if ancestors(root, parent_of).any(|e| wanted.contains(&e)) {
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

/// The parent of `entity`, the parent of that one, and so on.
///
/// Nothing may make a loop in the hierarchy. If there is one all the same, this
/// ends instead of hanging the tab: after `entity` would come round again, or any
/// other object would for the second time.
fn ancestors(entity: Entity, parent: impl Fn(Entity) -> Option<Entity>) -> impl Iterator<Item = Entity> {
    let mut seen = HashSet::from([entity]);
    let mut current = entity;
    std::iter::from_fn(move || {
        current = parent(current).filter(|e| seen.insert(*e))?;
        Some(current)
    })
}

/// The hierarchy as a merge or a cut needs to read it before it changes it.
#[derive(SystemParam)]
pub struct SourceHierarchy<'w, 's> {
    ids: Query<'w, 's, &'static EntityId>,
    names: Query<'w, 's, (Entity, &'static EntityId, &'static EntityName)>,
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

    fn world_matrix(&self, entity: Entity) -> Option<Mat4> {
        let local = |e| self.transforms.get(e).ok().copied();
        world_matrix(entity, local, |e| Some(self.links.get(e).ok()?.0?.parent()))
    }

    /// The pose of an object in the world as it is drawn. The geometry of a result is
    /// in world space. A turned object under an uneven scale is skewed, which a
    /// `Transform` cannot hold (#10631).
    pub fn world_pose(&self, entity: Entity) -> GlobalTransform {
        match self.world_matrix(entity).filter(|pose| Transform::from_matrix(*pose).is_finite()) {
            Some(pose) => pose.into(),
            None => self.transforms.get(entity).copied().unwrap_or_default().into(),
        }
    }

    /// The names of the `moved` children that will look different under the result,
    /// because their pose is kept as a `Transform`.
    pub fn reshaped(&self, moved: &[MovedChild]) -> Vec<String> {
        let reshaped = |child: &MovedChild| {
            let (entity, _, name) = self.names.iter().find(|(_, id, _)| id.0 == child.entity_id)?;
            is_skewed(self.world_matrix(entity)?).then(|| name.0.clone())
        };
        moved.iter().filter_map(reshaped).collect()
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
            out.deleted.push(DeletedEntity {
                snapshot,
                sibling_index: place.map(|(_, index)| index),
                world_transform: Some(TransformSnapshot::from(&self.world_pose(entity).compute_transform())),
            });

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
                // The result has no parent and no transform of its own, so a pose at
                // the top level is the same pose under the result.
                move_to_top_level(world, child);
                world.entity_mut(child).insert(ChildOf(result));
            }
        }
    });
    despawn_recorded(commands, ids);
}

/// Put restored objects back under their parents, and `moved` children too.
///
/// `restored` maps the ids this undo spawned. Objects go back to their old
/// position among their siblings, lowest first, so that each position still
/// means what it meant when it was recorded. Transforms are local, so an object
/// under its old parent is where it was in the world. A parent that is gone
/// leaves the object at the top level: see [`snapshot_to_restore`].
///
/// Moving an object in the hierarchy is not a history step, so the old parent of a
/// `moved` child can be under that child by now. That link would make a loop, and
/// a scene with a loop cannot be opened. Such a child stays where it is in the
/// world. The links of `deleted` cannot make one: nothing is under an object that
/// was spawned just now, except what this links to it.
pub fn attach_restored(
    commands: &mut Commands,
    deleted: &[DeletedEntity],
    moved: &[MovedChild],
    restored: &HashMap<&str, Entity>,
    live_entity: impl Fn(&str) -> Option<Entity>,
) {
    let mut links = Vec::new();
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
    let find = |id: &str| restored.get(id).copied().or_else(|| live_entity(id));
    let moved: Vec<(Entity, Entity, usize, Transform)> = moved
        .iter()
        .filter_map(|child| {
            let transform = child.transform.to_transform();
            Some((find(&child.parent_id)?, live_entity(&child.entity_id)?, child.sibling_index, transform))
        })
        .collect();
    // In the world as it is once the result of a merge is gone.
    commands.queue(move |world: &mut World| {
        let mut parents: HashMap<Entity, Entity> = links.iter().map(|(parent, child, _)| (*child, *parent)).collect();
        for (parent, child, index, transform) in moved {
            let parent_of = |e: Entity| parents.get(&e).copied().or_else(|| world.get::<ChildOf>(e).map(ChildOf::parent));
            if parent == child || ancestors(parent, parent_of).any(|e| e == child) {
                tracing::warn!("undo: {:?} keeps its place; its old parent is under it now", child);
                continue;
            }
            if let Ok(mut entity) = world.get_entity_mut(child) {
                entity.insert(transform);
                parents.insert(child, parent);
                links.push((parent, child, index));
            }
        }
        // Stable, so objects without a position keep the order they were recorded in.
        links.sort_by_key(|(_, _, index)| *index);
        for (parent, child, index) in links {
            // An index past the end appends.
            if let Ok(mut parent) = world.get_entity_mut(parent) {
                parent.insert_children(index, &[child]);
            }
        }
    });
}

/// The snapshot to respawn `entry` from.
///
/// Its transform is relative to its parent. Without that parent it would appear
/// somewhere else, so it gets its pose in the world instead.
pub fn snapshot_to_restore(entry: &DeletedEntity, parent_exists: impl Fn(&str) -> bool) -> Cow<'_, EntitySnapshot> {
    match (&entry.snapshot.parent_id, &entry.world_transform) {
        (Some(parent_id), Some(world_transform)) if !parent_exists(parent_id) => {
            let mut snapshot = entry.snapshot.clone();
            snapshot.transform = world_transform.clone();
            Cow::Owned(snapshot)
        }
        _ => Cow::Borrowed(&entry.snapshot),
    }
}

/// The pose of an object in the world, from the transforms of this moment.
///
/// `GlobalTransform` is that of the last frame. Returns `None` when the pose has
/// no transform of its own, as under a parent with a scale of zero: the result
/// would hold NaN, which JSON writes as null, and the saved scene could not be
/// opened again.
pub fn world_transform(
    entity: Entity,
    local: impl Fn(Entity) -> Option<Transform>,
    parent: impl Fn(Entity) -> Option<Entity>,
) -> Option<Transform> {
    world_matrix(entity, local, parent).map(Transform::from_matrix).filter(Transform::is_finite)
}

fn world_matrix(
    entity: Entity,
    local: impl Fn(Entity) -> Option<Transform>,
    parent: impl Fn(Entity) -> Option<Entity>,
) -> Option<Mat4> {
    let mut pose = local(entity)?.to_matrix();
    for ancestor in ancestors(entity, parent) {
        pose = local(ancestor).unwrap_or_default().to_matrix() * pose;
    }
    Some(pose)
}

/// Whether an object in this pose would look different once it is a `Transform`.
fn is_skewed(pose: Mat4) -> bool {
    let size = pose.x_axis.length().max(pose.y_axis.length()).max(pose.z_axis.length());
    !Transform::from_matrix(pose).to_matrix().abs_diff_eq(pose, size * 1e-3)
}

/// Put every object back under its parent, and the children of each parent back in
/// their order, after a game has ended (#10608).
///
/// `parents` lists every object, with `None` for the top level. Children without an
/// `EntityId` are parts of their parent and keep their position.
pub fn restore_hierarchy(
    commands: &mut Commands,
    parents: Vec<(String, Option<String>)>,
    children: Vec<(String, Vec<String>)>,
) {
    commands.queue(move |world: &mut World| {
        let mut query = world.query::<(Entity, &EntityId)>();
        let entities: HashMap<String, Entity> = query.iter(world).map(|(e, id)| (id.0.clone(), e)).collect();

        // The editor camera can have children, but is not in `parents`. A game can
        // have put it under one of them, and that link would close a loop.
        let recorded: HashSet<&str> = parents.iter().map(|(id, _)| id.as_str()).collect();
        for (id, ids) in &children {
            let Some(&entity) = entities.get(id).filter(|_| !recorded.contains(id.as_str()) && !ids.is_empty()) else { continue };
            let Some(parent) = world.get::<ChildOf>(entity).map(ChildOf::parent) else { continue };
            let stays = children.iter().any(|(old, ids)| ids.contains(id) && entities.get(old) == Some(&parent));
            if !stays {
                move_to_top_level(world, entity);
            }
        }

        for (id, parent_id) in &parents {
            let Some(&entity) = entities.get(id) else { continue };
            let parent = parent_id.as_ref().and_then(|id| entities.get(id)).copied();
            if parent == world.get::<ChildOf>(entity).map(ChildOf::parent) {
                continue;
            }
            match parent {
                Some(parent) => world.entity_mut(entity).insert(ChildOf(parent)),
                None => world.entity_mut(entity).remove::<ChildOf>(),
            };
        }

        for (parent_id, ids) in &children {
            let Some(&parent) = entities.get(parent_id) else { continue };
            let Some(now) = world.get::<Children>(parent) else { continue };
            let now: Vec<Entity> = now.iter().collect();
            // The editor camera is not in `parents`, so it can be listed and not be here.
            let here: HashSet<Entity> = now.iter().copied().collect();
            let ordered: Vec<Entity> =
                ids.iter().filter_map(|id| entities.get(id)).copied().filter(|e| here.contains(e)).collect();
            // The slots of the listed children, filled in the old order.
            let listed: HashSet<Entity> = ordered.iter().copied().collect();
            let mut next = ordered.into_iter();
            let wanted: Vec<Entity> =
                now.iter().map(|e| if listed.contains(e) { next.next().unwrap_or(*e) } else { *e }).collect();
            if wanted != now {
                for (index, child) in wanted.into_iter().enumerate() {
                    world.entity_mut(parent).insert_child(index, child);
                }
            }
        }
    });
}

/// Despawn exactly the objects with these ids, and take them out of the selection.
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
        let mut others = Vec::new();
        for (entity, id, parent) in query.iter(world) {
            if ids.contains(&id.0) {
                doomed.insert(entity);
            } else if let Some(parent) = parent {
                others.push((entity, parent.parent()));
            }
        }
        for (child, parent) in others {
            if doomed.contains(&parent) {
                move_to_top_level(world, child);
            }
        }

        // Children before their parents. Bevy despawns what is left under an
        // object by recursion, and a scene can nest deeper than the stack.
        let is_top = |e: &Entity| world.get::<ChildOf>(*e).is_none_or(|parent| !doomed.contains(&parent.parent()));
        // The others come second, for objects in a loop: none of those is at the top.
        let mut stack: Vec<Entity> = doomed.iter().copied().collect();
        stack.extend(doomed.iter().copied().filter(is_top));
        let mut order = Vec::with_capacity(doomed.len());
        let mut seen = HashSet::new();
        while let Some(entity) = stack.pop() {
            if !seen.insert(entity) {
                continue;
            }
            order.push(entity);
            if let Some(children) = world.get::<Children>(entity) {
                stack.extend(children.iter().filter(|child| doomed.contains(child)));
            }
        }
        for entity in order.into_iter().rev() {
            world.despawn(entity);
        }
        deselect(world, &doomed, &ids);
    });
}

fn move_to_top_level(world: &mut World, entity: Entity) {
    let pose = world_transform(
        entity,
        |e| world.get::<Transform>(e).copied(),
        |e| world.get::<ChildOf>(e).map(ChildOf::parent),
    );
    let mut entity = world.entity_mut(entity);
    entity.remove::<ChildOf>();
    if let Some(pose) = pose {
        entity.insert(pose);
    }
}

fn deselect(world: &mut World, entities: &HashSet<Entity>, ids: &HashSet<String>) {
    let Some(mut selection) = world.get_resource_mut::<Selection>() else { return };
    if !selection.entity_ids.iter().any(|id| ids.contains(id)) {
        return;
    }
    selection.entity_ids.retain(|id| !ids.contains(id));
    selection.entities.retain(|entity| !entities.contains(entity));
    if selection.primary_id.as_ref().is_some_and(|id| ids.contains(id)) {
        selection.primary = selection.entities.iter().next().copied();
        selection.primary_id = None;
        if let Some(primary) = selection.primary {
            let id = world.get::<EntityId>(primary).map(|id| id.0.clone());
            world.resource_mut::<Selection>().primary_id = id;
        }
    }
    let selection = world.resource::<Selection>();
    let event = SelectionChangedEvent {
        selected_ids: selection.selected_ids(),
        primary_id: selection.primary_id.clone(),
        primary_name: None, // Will be populated by the event system
    };
    world.write_message(event);
}
