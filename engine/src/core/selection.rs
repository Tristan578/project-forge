//! Selection system for entity picking.
//!
//! Supports multi-selection with primary/secondary distinction.
//! Primary selection is the last clicked entity, used for Inspector focus.

use bevy::prelude::*;
use std::collections::HashSet;

use super::entity_id::EntityId;

/// Currently selected entities (supports multi-selection).
#[derive(Resource, Default, Debug)]
pub struct Selection {
    /// All selected entities (Bevy Entity handles).
    pub entities: HashSet<Entity>,
    /// All selected entity IDs (String IDs for bridge communication).
    pub entity_ids: HashSet<String>,
    /// Primary selection (last clicked, used for Inspector focus).
    pub primary: Option<Entity>,
    /// Primary entity ID for bridge communication.
    pub primary_id: Option<String>,
}

impl Selection {
    /// Select a single entity, clearing previous selection.
    pub fn select_one(&mut self, entity: Entity, id: String) {
        self.entities.clear();
        self.entity_ids.clear();
        self.entities.insert(entity);
        self.entity_ids.insert(id.clone());
        self.primary = Some(entity);
        self.primary_id = Some(id);
    }

    /// Add entity to selection (Ctrl+Click behavior).
    pub fn add(&mut self, entity: Entity, id: String) {
        self.entities.insert(entity);
        self.entity_ids.insert(id.clone());
        self.primary = Some(entity);
        self.primary_id = Some(id);
    }

    /// Remove entity from selection (Ctrl+Click on already selected).
    pub fn remove(&mut self, entity: Entity, id: &str) {
        self.entities.remove(&entity);
        self.entity_ids.remove(id);
        // Update primary if we removed it
        if self.primary == Some(entity) {
            self.primary = self.entities.iter().next().copied();
            self.primary_id = self.entity_ids.iter().next().cloned();
        }
    }

    /// Toggle entity selection (Ctrl+Click).
    pub fn toggle(&mut self, entity: Entity, id: String) {
        if self.entities.contains(&entity) {
            self.remove(entity, &id);
        } else {
            self.add(entity, id);
        }
    }

    /// Clear all selections.
    pub fn clear(&mut self) {
        self.entities.clear();
        self.entity_ids.clear();
        self.primary = None;
        self.primary_id = None;
    }

    /// Check if entity is selected.
    pub fn is_selected(&self, entity: Entity) -> bool {
        self.entities.contains(&entity)
    }

    /// Check if entity ID is selected.
    pub fn is_id_selected(&self, id: &str) -> bool {
        self.entity_ids.contains(id)
    }

    /// Get count of selected entities.
    pub fn count(&self) -> usize {
        self.entities.len()
    }

    /// Check if selection is empty.
    pub fn is_empty(&self) -> bool {
        self.entities.is_empty()
    }

    /// Get all selected entity IDs as a Vec for serialization.
    pub fn selected_ids(&self) -> Vec<String> {
        self.entity_ids.iter().cloned().collect()
    }
}

/// Message fired when selection changes, used to trigger bridge events.
#[derive(Message)]
pub struct SelectionChangedEvent {
    pub selected_ids: Vec<String>,
    pub primary_id: Option<String>,
    pub primary_name: Option<String>,
}

/// Take objects that are gone out of the selection, and tell the browser.
///
/// A delete removes its objects from the selection itself. But one that is selected later in
/// the same frame is still there for the query that looks it up, and stayed selected for good
/// (#10721). Runs in `PostUpdate`, when both have been applied.
pub fn forget_deleted_objects(
    mut selection: ResMut<Selection>,
    ids: Query<&EntityId>,
    mut changed: MessageWriter<SelectionChangedEvent>,
) {
    if selection.entities.iter().all(|&entity| ids.contains(entity)) {
        return;
    }
    let left: Vec<(Entity, String)> =
        selection.entities.iter().filter_map(|&entity| Some((entity, ids.get(entity).ok()?.0.clone()))).collect();
    let primary = left.iter().find(|(entity, _)| Some(*entity) == selection.primary).or(left.first()).cloned();
    selection.clear();
    for (entity, id) in left {
        selection.add(entity, id);
    }
    if let Some((entity, id)) = primary {
        selection.add(entity, id);
    }
    changed.write(SelectionChangedEvent {
        selected_ids: selection.selected_ids(),
        primary_id: selection.primary_id.clone(),
        primary_name: None,
    });
}

#[cfg(test)]
mod deleted_tests {
    use super::*;

    #[test]
    fn a_deleted_object_does_not_stay_selected() {
        let mut app = App::new();
        app.init_resource::<Selection>()
            .add_message::<SelectionChangedEvent>()
            .add_systems(PostUpdate, forget_deleted_objects);
        let [kept, gone] = ["kept", "gone"].map(|id| app.world_mut().spawn(EntityId(id.into())).id());
        let mut selection = app.world_mut().resource_mut::<Selection>();
        selection.add(kept, "kept".into());
        selection.add(gone, "gone".into());
        app.update();
        assert!(app.world().resource::<Messages<SelectionChangedEvent>>().is_empty(), "nothing is told without a reason");

        app.world_mut().despawn(gone);
        app.update();
        let selection = app.world().resource::<Selection>();
        assert_eq!((selection.primary, selection.primary_id.as_deref()), (Some(kept), Some("kept")));
        assert_eq!((selection.entities.len(), selection.selected_ids()), (1, vec!["kept".to_string()]));

        app.world_mut().despawn(kept);
        app.update();
        assert!(app.world().resource::<Selection>().is_empty());
        let mut messages = app.world_mut().resource_mut::<Messages<SelectionChangedEvent>>();
        let last = messages.drain().last().expect("the browser is told");
        assert_eq!((last.selected_ids, last.primary_id), (vec![], None));
    }
}
