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
    /// Call [`Selection::repick_primary`] afterwards.
    pub fn remove(&mut self, entity: Entity, id: &str) {
        self.entities.remove(&entity);
        self.entity_ids.remove(id);
    }

    /// Choose another primary if it is no longer selected.
    ///
    /// The entity and its id come from ONE object. The two sets have no common order,
    /// so taking the first of each named one object and reported the values of another
    /// (#10665).
    pub fn repick_primary(&mut self, id_of: impl Fn(Entity) -> Option<String>) {
        if self.primary.is_some_and(|entity| self.entities.contains(&entity)) {
            return;
        }
        let next = self.entities.iter().find_map(|&entity| Some((entity, id_of(entity)?)));
        self.primary = next.as_ref().map(|(entity, _)| *entity);
        self.primary_id = next.map(|(_, id)| id);
    }

    /// Toggle entity selection (Ctrl+Click).
    /// Call [`Selection::repick_primary`] afterwards.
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

    /// Can the components of the selected object be read yet?
    ///
    /// An object that was made and selected in the same frame is spawned a little later,
    /// and one made by combining two is at first known only by its id. Reporting then
    /// would report nothing, and the Inspector would stay empty.
    pub fn primary_is_ready(selection: &mut ResMut<Selection>, objects: &Query<(Entity, &EntityId)>) -> bool {
        if let (None, Some(id)) = (selection.primary, selection.primary_id.as_ref()) {
            let Some(entity) = objects.iter().find_map(|(e, eid)| (eid.0 == *id).then_some(e)) else {
                return false;
            };
            selection.entities.insert(entity);
            selection.primary = Some(entity);
        }
        selection.primary.is_none_or(|entity| objects.contains(entity))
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

/// The browser has been told which object is selected; now report its components.
///
/// Written only by `emit_selection_events`. The browser forgets the last object when it
/// hears of a new one, so a component reported BEFORE that would be lost. Systems that
/// write [`SelectionChangedEvent`] run in no fixed order with the reporting ones, so a
/// report that listened to that message could come first (#10665).
#[derive(Message)]
pub struct SelectionReported;

#[cfg(test)]
mod tests {
    use super::*;

    fn scene(ids: &[&str]) -> (App, Vec<Entity>) {
        let mut app = App::new();
        app.init_resource::<Selection>();
        let entities = ids.iter().map(|id| app.world_mut().spawn(EntityId(id.to_string())).id()).collect();
        (app, entities)
    }

    #[derive(Resource, Default)]
    struct Ready(bool);

    fn check_ready(mut selection: ResMut<Selection>, objects: Query<(Entity, &EntityId)>, mut ready: ResMut<Ready>) {
        ready.0 = Selection::primary_is_ready(&mut selection, &objects);
    }

    #[test]
    fn the_next_primary_and_its_id_are_the_same_object() {
        let ids: Vec<String> = (0..24).map(|i| format!("object-{i}")).collect();
        let (app, entities) = scene(&ids.iter().map(String::as_str).collect::<Vec<_>>());
        let id_of = |e: Entity| app.world().get::<EntityId>(e).map(|id| id.0.clone());

        // The sets are hashed, so every step picks from another order.
        let mut selection = Selection::default();
        for (entity, id) in entities.iter().zip(&ids) {
            selection.add(*entity, id.clone());
        }
        while let Some(primary) = selection.primary {
            assert_eq!(selection.primary_id, id_of(primary));
            let id = selection.primary_id.clone().unwrap();
            selection.toggle(primary, id);
            selection.repick_primary(id_of);
        }
        assert!(selection.is_empty());
        assert_eq!(selection.primary_id, None);
    }

    #[test]
    fn removing_another_object_keeps_the_primary() {
        let (app, entities) = scene(&["a", "b"]);
        let mut selection = Selection::default();
        selection.add(entities[0], "a".into());
        selection.add(entities[1], "b".into());
        selection.remove(entities[0], "a");
        selection.repick_primary(|e| app.world().get::<EntityId>(e).map(|id| id.0.clone()));
        assert_eq!((selection.primary, selection.primary_id.as_deref()), (Some(entities[1]), Some("b")));
    }

    #[test]
    fn an_object_selected_by_id_before_it_exists_is_reported_once_it_does() {
        let (mut app, _) = scene(&["a"]);
        app.init_resource::<Ready>().add_systems(Update, check_ready);
        app.world_mut().resource_mut::<Selection>().primary_id = Some("combined".into());
        app.update();
        assert!(!app.world().resource::<Ready>().0);

        let combined = app.world_mut().spawn(EntityId("combined".into())).id();
        app.update();
        assert!(app.world().resource::<Ready>().0);
        assert_eq!(app.world().resource::<Selection>().primary, Some(combined));
    }

    #[test]
    fn no_selection_is_reported_at_once() {
        let (mut app, _) = scene(&["a"]);
        app.init_resource::<Ready>().add_systems(Update, check_ready);
        app.update();
        assert!(app.world().resource::<Ready>().0);
    }
}
