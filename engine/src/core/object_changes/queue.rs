//! The queue of all changes to objects, and the system that empties it.
//!
//! In a file without tests: `pending::runtime_drains` reads a source up to its first test.

use std::collections::{HashMap, HashSet};

use bevy::prelude::*;

use super::{Applied, ObjectChange};
use crate::core::entity_id::EntityId;
use crate::core::history::HistoryStack;
use crate::core::pending::PendingCommands;

/// How many frames a change waits for an object that is not there yet. Most are made before
/// [`apply_object_changes`] runs, but some take a frame longer, and an unknown id must not be
/// carried for ever (#10007).
pub const WAIT_FRAMES: u8 = 3;

#[derive(Debug, Clone)]
pub struct QueuedObjectChange {
    pub entity_id: String,
    pub change: ObjectChange,
    /// Frames it has waited for its object.
    waited: u8,
}

impl PendingCommands {
    pub fn queue_object_change(&mut self, entity_id: String, change: ObjectChange) {
        self.object_changes.push(QueuedObjectChange { entity_id, change, waited: 0 });
    }
}

/// Queue a change for the object. Used by the commands.
pub fn change_object(entity_id: String, change: impl Into<ObjectChange>) -> Result<(), String> {
    crate::core::pending::with_pending(|pending| pending.queue_object_change(entity_id, change.into()))
        .ok_or_else(|| "PendingCommands resource not initialized".to_string())
}

/// Apply all queued changes, one after the other, directly to the world.
pub fn apply_object_changes(world: &mut World) {
    let Some(mut pending) = world.get_resource_mut::<PendingCommands>() else { return };
    if pending.object_changes.is_empty() {
        return;
    }
    let changes: Vec<QueuedObjectChange> = pending.object_changes.drain(..).collect();

    let wanted: HashSet<&str> = changes.iter().map(|queued| queued.entity_id.as_str()).collect();
    let mut objects: HashMap<String, Entity> = HashMap::new();
    for (entity, id) in world.query::<(Entity, &EntityId)>().iter(world) {
        if wanted.contains(id.0.as_str()) {
            objects.entry(id.0.clone()).or_insert(entity);
        }
    }

    let mut waiting = Vec::new();
    for mut queued in changes {
        let Some(&entity) = objects.get(&queued.entity_id) else {
            if queued.waited < WAIT_FRAMES {
                queued.waited += 1;
                waiting.push(queued);
            } else {
                tracing::warn!("There is no object '{}' for {:?}", queued.entity_id, queued.change);
            }
            continue;
        };
        let applied = queued.change.apply_to(&queued.entity_id, &mut world.entity_mut(entity));
        let Some(Applied { undo, report }) = applied else { continue };
        if let Some(step) = undo {
            world.resource_mut::<HistoryStack>().push(step);
        }
        world.resource_mut::<PendingCommands>().queue_component_resync(report);
    }
    if !waiting.is_empty() {
        // Before anything that is sent from now on.
        world.resource_mut::<PendingCommands>().object_changes.splice(0..0, waiting);
    }
}
