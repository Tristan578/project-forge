//! Visibility system for syncing EntityVisible with Bevy's Visibility.
//!
//! The EntityVisible component is the "source of truth" for whether an entity
//! should be rendered. This system syncs it with Bevy's Visibility component.

use bevy::prelude::*;

use super::entity_id::{EntityId, EntityVisible};

/// System that syncs EntityVisible component with Bevy's Visibility component.
/// Runs whenever EntityVisible is changed, and when an object gets its `Visibility`
/// later than that, as one does whose picture or model is attached after it was made.
pub fn sync_visibility(
    mut query: Query<(&EntityVisible, &mut Visibility), Or<(Changed<EntityVisible>, Added<Visibility>)>>,
) {
    for (entity_visible, mut visibility) in query.iter_mut() {
        *visibility = if entity_visible.0 {
            Visibility::Inherited
        } else {
            Visibility::Hidden
        };
    }
}

/// Handle set_visibility command from React.
/// Returns Ok(()) if entity was found and updated, Err with message otherwise.
pub fn handle_set_visibility(
    entity_id: &str,
    visible: bool,
    query: &mut Query<(&EntityId, &mut EntityVisible)>,
) -> Result<(), String> {
    for (eid, mut ev) in query.iter_mut() {
        if eid.0 == entity_id {
            ev.0 = visible;
            return Ok(());
        }
    }
    Err(format!("Entity not found: {}", entity_id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use bevy::camera::visibility::{VisibilityPlugin, VisibilitySystems};
    use bevy::mesh::skinning::SkinnedMeshInverseBindposes;

    /// Registered as in `bridge/mod.rs`, with Bevy's own systems that decide what is drawn.
    fn app() -> App {
        let mut app = App::new();
        app.add_plugins((bevy::asset::AssetPlugin::default(), VisibilityPlugin))
            .init_asset::<Mesh>()
            .init_asset::<SkinnedMeshInverseBindposes>()
            .add_systems(PostUpdate, sync_visibility.before(VisibilitySystems::VisibilityPropagate));
        app
    }

    fn drawn(app: &App, entity: Entity) -> bool {
        app.world().get::<InheritedVisibility>(entity).unwrap().get()
    }

    #[test]
    fn a_hidden_object_is_not_drawn_in_its_first_frame_and_a_shown_one_is_again() {
        let mut app = app();
        // As a saved scene brings it back: hidden, with the default of Bevy.
        let entity = app.world_mut().spawn((EntityVisible(false), Visibility::default())).id();
        let part = app.world_mut().spawn((Visibility::default(), ChildOf(entity))).id();
        app.update();
        assert!(!drawn(&app, entity) && !drawn(&app, part));

        for shown in [true, false] {
            app.world_mut().get_mut::<EntityVisible>(entity).unwrap().0 = shown;
            app.update();
            assert_eq!((drawn(&app, entity), drawn(&app, part)), (shown, shown));
        }
    }

    #[test]
    fn an_object_stays_hidden_when_its_picture_comes_later() {
        let mut app = app();
        let entity = app.world_mut().spawn(EntityVisible(false)).id();
        app.update();
        app.world_mut().entity_mut(entity).insert(Visibility::default());
        app.update();
        assert!(!drawn(&app, entity));
    }
}
