//! Undo for the settings of the whole scene (#10844).
//!
//! These settings are resources that many commands write. The history does not listen to
//! each command: at the end of a frame it compares the settings with the ones that it saw
//! last, and a difference is a step. So a new command for them is undoable from the start.

use bevy::ecs::system::SystemParam;
use bevy::prelude::*;

use super::history::{HistoryStack, UndoableAction};

/// The settings that a step of the history holds.
#[derive(Debug, Clone, PartialEq)]
pub struct SceneSettings {
    /// Colour and brightness.
    ambient_light: (Color, f32),
}

/// The same settings where the engine keeps them.
#[derive(SystemParam)]
pub struct LiveSettings<'w> {
    ambient_light: Res<'w, GlobalAmbientLight>,
}

impl LiveSettings<'_> {
    fn is_changed(&self) -> bool {
        self.ambient_light.is_changed()
    }

    fn read(&self) -> SceneSettings {
        SceneSettings { ambient_light: (self.ambient_light.color, self.ambient_light.brightness) }
    }
}

impl SceneSettings {
    /// What the Undo button calls the change from `old` to `new`.
    pub fn name_of_change(old: &Self, new: &Self) -> &'static str {
        let changed = [(old.ambient_light != new.ambient_light, "Ambient Light Change")];
        let mut names = changed.into_iter().filter_map(|(is_changed, name)| is_changed.then_some(name));
        match (names.next(), names.next()) {
            (Some(only), None) => only,
            _ => "Scene Settings Change",
        }
    }

    /// Go from the state `from` to this one. What is the same in both is not written.
    ///
    /// The history learns it here too, so that it does not take it for a new change.
    pub fn restore(&self, from: &Self, world: &mut World) {
        let mut known = world.resource_mut::<HistoryStack>().known_settings.take();
        if self.ambient_light != from.ambient_light {
            let mut ambient = world.resource_mut::<GlobalAmbientLight>();
            (ambient.color, ambient.brightness) = self.ambient_light;
            if let Some(known) = &mut known {
                known.ambient_light = self.ambient_light;
            }
        }
        world.resource_mut::<HistoryStack>().known_settings = known;
    }
}

/// Make a step of what this frame has changed.
///
/// Runs in `Last`, before the group of the frame ends, and before each undo and redo.
pub fn record_setting_changes(live: LiveSettings, mut history: ResMut<HistoryStack>) {
    if !live.is_changed() && history.known_settings.is_some() {
        return;
    }
    let new = live.read();
    // Nothing is known in a scene that was just opened: it begins with these settings.
    let Some(old) = history.known_settings.replace(new.clone()) else { return };
    if old != new {
        history.push(UndoableAction::SettingsChange { old: Box::new(old), new: Box::new(new) });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::engine_mode::EngineMode;
    use crate::core::entity_factory::{apply_ambient_light_updates, apply_redo_requests, apply_undo_requests};
    use crate::core::history::{
        close_history_group, follow_engine_mode, open_history_group, queue_group_request_from_bridge,
        queue_redo_from_bridge, queue_undo_from_bridge, GroupRequest,
    };
    use crate::core::pending_commands::{AmbientLightUpdate, PendingCommands};
    use crate::core::quality::QualitySettings;

    /// The engine's order: begin, edits, undo and redo, record, end.
    fn app() -> App {
        let mut app = App::new();
        app.insert_resource(PendingCommands::default())
            .init_resource::<HistoryStack>()
            .insert_resource(EngineMode::Edit)
            .insert_resource(Assets::<Mesh>::default())
            .insert_resource(Assets::<StandardMaterial>::default())
            .insert_resource(QualitySettings::default())
            .insert_resource(GlobalAmbientLight { brightness: 300.0, ..default() })
            .add_systems(First, (follow_engine_mode, open_history_group).chain())
            .add_systems(Update, (apply_ambient_light_updates, apply_undo_requests, apply_redo_requests).chain())
            .add_systems(Last, (record_setting_changes, close_history_group).chain());
        app.update();
        app
    }

    fn light(app: &mut App, color: Option<[f32; 3]>, brightness: Option<f32>) {
        app.world_mut().resource_mut::<PendingCommands>().ambient_light_updates.push(AmbientLightUpdate { color, brightness });
    }

    fn undo(app: &mut App) {
        queue_undo_from_bridge();
        app.update();
    }

    fn redo(app: &mut App) {
        queue_redo_from_bridge();
        app.update();
    }

    fn brightness(app: &App) -> f32 {
        app.world().resource::<GlobalAmbientLight>().brightness
    }

    fn next_undo(app: &App) -> Option<String> {
        app.world().resource::<HistoryStack>().undo_description()
    }

    #[test]
    fn the_ambient_light_is_undone_and_redone() {
        let mut app = app();
        assert_eq!(next_undo(&app), None, "a scene begins without a step");
        light(&mut app, None, Some(500.0));
        app.update();
        light(&mut app, Some([1.0, 0.0, 0.0]), None);
        app.update();
        assert_eq!(next_undo(&app).as_deref(), Some("Ambient Light Change"));

        for _ in 0..2 {
            undo(&mut app);
            assert_eq!(app.world().resource::<GlobalAmbientLight>().color, Color::WHITE);
            assert_eq!(brightness(&app), 500.0);
            undo(&mut app);
            assert_eq!(brightness(&app), 300.0);
            assert_eq!(next_undo(&app), None, "what undo writes is no change of its own");
            redo(&mut app);
            assert_eq!(brightness(&app), 500.0);
            redo(&mut app);
            assert_eq!(app.world().resource::<GlobalAmbientLight>().color, Color::linear_rgb(1.0, 0.0, 0.0));
        }
    }

    #[test]
    fn what_changes_nothing_is_no_step_and_leaves_redo_alone() {
        let mut app = app();
        light(&mut app, None, Some(500.0));
        app.update();
        undo(&mut app);
        light(&mut app, None, Some(300.0));
        app.update();
        assert_eq!(next_undo(&app), None);
        assert!(app.world().resource::<HistoryStack>().can_redo());
    }

    #[test]
    fn an_undo_in_the_frame_of_the_change_takes_back_that_change() {
        let mut app = app();
        light(&mut app, None, Some(400.0));
        app.update();
        light(&mut app, None, Some(500.0));
        undo(&mut app);
        assert_eq!(brightness(&app), 400.0);
    }

    #[test]
    fn a_change_inside_a_group_is_a_part_of_it() {
        let mut app = app();
        queue_group_request_from_bridge(GroupRequest::Begin("Apply style".into()));
        light(&mut app, None, Some(500.0));
        queue_group_request_from_bridge(GroupRequest::End);
        app.update();
        assert_eq!(next_undo(&app).as_deref(), Some("Apply style"));
        undo(&mut app);
        assert_eq!(brightness(&app), 300.0);
        redo(&mut app);
        assert_eq!(brightness(&app), 500.0);
    }

    #[test]
    fn a_scene_that_is_opened_begins_with_its_own_settings() {
        let mut app = app();
        light(&mut app, None, Some(500.0));
        app.update();
        // As `apply_scene_load`.
        app.world_mut().resource_mut::<HistoryStack>().clear();
        app.world_mut().resource_mut::<GlobalAmbientLight>().brightness = 900.0;
        app.update();
        assert_eq!(next_undo(&app), None);
        light(&mut app, None, Some(1000.0));
        app.update();
        undo(&mut app);
        assert_eq!(brightness(&app), 900.0);
    }

    /// Stop does not put the settings back, so a change made during Play is a step like any other.
    #[test]
    fn a_change_during_play_can_be_undone_after_stop() {
        let mut app = app();
        app.insert_resource(EngineMode::Play);
        light(&mut app, None, Some(500.0));
        app.update();
        app.insert_resource(EngineMode::Edit);
        undo(&mut app);
        assert_eq!(brightness(&app), 300.0);
    }
}
