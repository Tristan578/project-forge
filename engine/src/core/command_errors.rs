//! A command for an object that was just deleted must not end the engine (#10721).
//!
//! Systems change objects through queued commands. When another system deletes the object
//! in the same frame, a plain `insert` finds nothing, and Bevy's default answer to that is
//! a panic. In the browser a panic is the end of the engine and of what was not saved.
//!
//! [`keep_running_without_the_object`] takes exactly this error lightly, and leaves every
//! other one to Bevy's default. The web build installs it (`bridge::init_engine`). Native
//! tests and debug builds do not, so a system that can meet a deleted object still fails
//! there, and gets a `try_insert`.

use std::cell::RefCell;

use bevy::ecs::error::{match_severity, BevyError, ErrorContext};
use bevy::ecs::entity::{EntityNotSpawnedError, InvalidEntityError};
use bevy::ecs::system::entity_command::EntityCommandError;
use bevy::ecs::world::error::{EntityDespawnError, EntityMutableFetchError};
use bevy::prelude::*;

/// Different kinds that are told to the editor in one session. One system that is wrong
/// makes one kind, so more than this is one fault in many places.
const MAX_KINDS: usize = 32;

/// The name of a kind is made of type names. Some are very long.
const MAX_KIND_CHARS: usize = 200;

#[derive(Default)]
struct Kinds {
    seen: Vec<String>,
    unreported: Vec<String>,
}

// An error handler is a plain function without access to the world.
thread_local! {
    static KINDS: RefCell<Kinds> = RefCell::default();
}

/// Does this error say that an entity is gone?
fn is_for_deleted_entity(error: &BevyError) -> bool {
    // A command that returns a `Result` has its error wrapped, with the type of that error in
    // the name. `Result` alone is Bevy's, and the one that commands here return.
    if let Some(wrapped) = error.downcast_ref::<EntityCommandError<BevyError>>() {
        return match wrapped {
            EntityCommandError::EntityFetchError(error) => matches!(error, EntityMutableFetchError::NotSpawned(_)),
            EntityCommandError::CommandFailed(error) => is_for_deleted_entity(error),
        };
    }
    matches!(error.downcast_ref(), Some(EntityMutableFetchError::NotSpawned(_)))
        || error.is::<EntityNotSpawnedError>()
        || error.is::<InvalidEntityError>()
        || error.is::<EntityDespawnError>()
}

/// Bevy's error handler for the web build: see the module.
pub fn keep_running_without_the_object(error: BevyError, context: ErrorContext) {
    if !matches!(context, ErrorContext::Command { .. }) || !is_for_deleted_entity(&error) {
        match_severity(error, context);
        return;
    }
    // The name of the command says which system to repair. The error itself is left out: it
    // holds nothing more than the number of the entity.
    let kind: String = context.name().to_string().chars().take(MAX_KIND_CHARS).collect();
    KINDS.with_borrow_mut(|kinds| {
        if kinds.seen.len() < MAX_KINDS && !kinds.seen.contains(&kind) {
            // Only here: a script can cause the same thing many times in every frame.
            tracing::warn!("Skipped a command for an object that was deleted: {kind}");
            kinds.seen.push(kind.clone());
            kinds.unreported.push(kind);
        }
    });
}

/// The kinds that happened for the first time in this session since the last call.
pub fn take_new_kinds() -> Vec<String> {
    KINDS.with_borrow_mut(|kinds| std::mem::take(&mut kinds.unreported))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Component)]
    struct Marker;

    #[derive(Component)]
    struct Other;

    #[derive(Resource, Default)]
    struct Frames(u32);

    /// Each frame, a deleted object gets two components and is deleted again.
    fn app() -> App {
        let mut app = App::new();
        app.init_resource::<Frames>().add_systems(
            Update,
            |mut commands: Commands, mut frames: ResMut<Frames>| {
                let object = commands.spawn_empty().id();
                commands.entity(object).despawn();
                commands.entity(object).insert(Marker);
                commands.entity(object).insert(Other);
                frames.0 += 1;
            },
        );
        app
    }

    #[test]
    fn the_app_goes_on_and_each_kind_is_told_once() {
        let mut app = app();
        app.set_error_handler(keep_running_without_the_object);
        for _ in 0..3 {
            app.update();
        }
        assert_eq!(app.world().resource::<Frames>().0, 3);
        let kinds = take_new_kinds();
        assert_eq!(kinds.len(), 2, "{kinds:?}");
        assert!(kinds[0].contains("Marker") && kinds[1].contains("Other"), "{kinds:?}");
        assert!(take_new_kinds().is_empty());
        app.update();
        assert!(take_new_kinds().is_empty(), "not again in the same session");
    }

    /// Runs `command` in an app that has the handler, for an object that is already deleted.
    fn run_for_deleted(command: fn(EntityWorldMut) -> Result) {
        let mut app = App::new();
        app.set_error_handler(keep_running_without_the_object);
        app.add_systems(Update, move |mut commands: Commands| {
            let object = commands.spawn_empty().id();
            commands.entity(object).despawn();
            commands.entity(object).queue(command);
            let other = commands.spawn_empty().id();
            commands.entity(other).queue(command);
        });
        app.update();
    }

    #[test]
    fn a_command_that_returns_a_result_is_skipped_too() {
        run_for_deleted(|_| Ok(()));
        // And one that itself looks for an object that is gone.
        run_for_deleted(|mut object| {
            object.world_scope(|world| {
                let gone = world.spawn_empty().id();
                world.despawn(gone);
                world.get_entity_mut(gone)?;
                Ok(())
            })
        });
        assert_eq!(take_new_kinds().len(), 1, "both have the same type");
    }

    #[test]
    #[should_panic(expected = "something else")]
    fn another_error_in_a_result_still_ends_it() {
        run_for_deleted(|_| Err("something else".into()));
    }

    #[test]
    #[should_panic]
    fn without_the_handler_it_ends() {
        app().update();
    }

    #[test]
    #[should_panic(expected = "something else")]
    fn another_error_of_a_command_is_not_taken_lightly() {
        let mut app = App::new();
        app.set_error_handler(keep_running_without_the_object);
        app.add_systems(Update, |mut commands: Commands| {
            commands.queue(|_: &mut World| -> Result { Err("something else".into()) });
        });
        app.update();
    }
}
