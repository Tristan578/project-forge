//! Undo for the settings of the whole scene (#10844).
//!
//! These settings are resources that many commands write. The history does not listen to
//! each command: at the end of a frame it compares the settings with the ones that it saw
//! last, and a difference is a step. So a new command for them is undoable from the start.

use std::cell::Cell;

use bevy::ecs::system::SystemParam;
use bevy::light::Skybox;
use bevy::prelude::*;

use super::camera::EditorCamera;
use super::entity_factory::Undeletable;
use super::entity_id::EntityId;
use super::environment::EnvironmentSettings;
use super::history::{HistoryStack, UndoableAction};
use super::input::InputMap;
use super::pending::sprites::SetProjectTypeRequest;
use super::pending_commands::{DeleteRequest, PendingCommands};
use super::post_processing::PostProcessingSettings;
use super::project_type::ProjectType;

/// The settings that a step of the history holds.
#[derive(Debug, Clone, PartialEq)]
pub struct SceneSettings {
    /// Colour and brightness.
    ambient_light: (Color, f32),
    /// Fog, background colour, and what the sky is called.
    environment: EnvironmentSettings,
    /// The picture of the sky and its brightness. The picture itself, because one that the
    /// person uploaded is kept nowhere else.
    sky: Option<(Option<Handle<Image>>, f32)>,
    /// Bloom and the others.
    effects: PostProcessingSettings,
    controls: InputMap,
    /// 2D or 3D.
    project_type: ProjectType,
}

/// The same settings where the engine keeps them.
#[derive(SystemParam)]
pub struct LiveSettings<'w, 's> {
    ambient_light: Res<'w, GlobalAmbientLight>,
    environment: Res<'w, EnvironmentSettings>,
    sky: Query<'w, 's, &'static Skybox, With<EditorCamera>>,
    effects: Res<'w, PostProcessingSettings>,
    controls: Res<'w, InputMap>,
    project_type: Res<'w, ProjectType>,
    pending: Res<'w, PendingCommands>,
}

impl LiveSettings<'_, '_> {
    fn is_changed(&self) -> bool {
        // The sky never changes without the environment.
        self.ambient_light.is_changed()
            || self.environment.is_changed()
            || self.effects.is_changed()
            || self.controls.is_changed()
            || self.project_type.is_changed()
    }

    fn read(&self) -> SceneSettings {
        SceneSettings {
            ambient_light: (self.ambient_light.color, self.ambient_light.brightness),
            environment: self.environment.clone(),
            sky: self.sky.iter().next().map(|sky| (sky.image.clone(), sky.brightness)),
            effects: self.effects.clone(),
            controls: self.controls.clone(),
            // An undo asks the bridge to switch, which happens in the next frame at the latest.
            project_type: self.pending.set_project_type_requests.iter().rev()
                .find_map(|request| request.project_type)
                .unwrap_or(*self.project_type),
        }
    }
}

impl SceneSettings {
    /// What the Undo button calls the change from `old` to `new`.
    pub fn name_of_change(old: &Self, new: &Self) -> &'static str {
        let changed = [
            (old.ambient_light != new.ambient_light, "Ambient Light Change"),
            (old.environment != new.environment || old.sky != new.sky, "Environment Change"),
            (old.effects != new.effects, "Effects Change"),
            (old.controls != new.controls, "Controls Change"),
            (old.project_type != new.project_type, "2D/3D Change"),
        ];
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
        if self.environment != from.environment || self.sky != from.sky {
            *world.resource_mut::<EnvironmentSettings>() = self.environment.clone();
            let mut camera = world.query_filtered::<Entity, With<EditorCamera>>();
            if let Ok(camera) = camera.single(world) {
                let mut camera = world.entity_mut(camera);
                match self.sky.clone() {
                    Some((image, brightness)) => camera.insert(Skybox { image, brightness, ..default() }),
                    None => camera.remove::<Skybox>(),
                };
            }
            if let Some(known) = &mut known {
                known.environment = self.environment.clone();
                known.sky = self.sky.clone();
            }
        }
        if self.effects != from.effects {
            *world.resource_mut::<PostProcessingSettings>() = self.effects.clone();
            if let Some(known) = &mut known {
                known.effects = self.effects.clone();
            }
        }
        if self.controls != from.controls {
            *world.resource_mut::<InputMap>() = self.controls.clone();
            if let Some(known) = &mut known {
                known.controls = self.controls.clone();
            }
        }
        if self.project_type != from.project_type {
            // Not written here: the bridge also switches the cameras.
            world
                .resource_mut::<PendingCommands>()
                .queue_set_project_type(SetProjectTypeRequest { project_type: Some(self.project_type) });
            if let Some(known) = &mut known {
                known.project_type = self.project_type;
            }
        }
        world.resource_mut::<HistoryStack>().known_settings = known;
    }
}

thread_local! {
    static HELD: Cell<bool> = const { Cell::new(false) };
}

/// A slider changes a setting on every frame while it is dragged. The browser says so, and
/// the change becomes a step when it is let go.
pub fn hold_scene_settings(held: bool) {
    HELD.set(held);
}

/// Run condition of [`record_setting_changes`]. A system that is skipped still finds, when it
/// runs again, what has changed since it ran last.
pub fn no_setting_is_held() -> bool {
    !HELD.get()
}

/// Make a step of what this frame has changed.
///
/// Runs in `Last`, before the group of the frame ends, and before each undo and redo, also
/// while a slider is dragged.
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

/// Delete every object, and put the look and the controls back to those of a new scene.
///
/// Runs before the commands of its frame: the delete is applied by them, as a step, and what
/// they put into the empty scene stays.
pub fn apply_clear_scene(
    mut pending: ResMut<PendingCommands>,
    objects: Query<&EntityId, Without<Undeletable>>,
    camera: Query<Entity, With<EditorCamera>>,
    mut ambient_light: ResMut<GlobalAmbientLight>,
    mut environment: ResMut<EnvironmentSettings>,
    mut effects: ResMut<PostProcessingSettings>,
    mut controls: ResMut<InputMap>,
    mut commands: Commands,
) {
    if !std::mem::take(&mut pending.clear_scene_requested) {
        return;
    }
    pending.delete_requests.push(DeleteRequest { entity_ids: objects.iter().map(|id| id.0.clone()).collect() });
    // As `apply_new_scene`.
    (ambient_light.color, ambient_light.brightness) = (Color::WHITE, 300.0);
    *environment = EnvironmentSettings::default();
    for camera in &camera {
        commands.entity(camera).remove::<Skybox>();
    }
    *effects = PostProcessingSettings::default();
    *controls = InputMap::default();
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::engine_mode::EngineMode;
    use crate::core::entity_factory::{
        apply_ambient_light_updates, apply_delete_requests, apply_redo_requests, apply_spawn_requests, apply_undo_requests,
    };
    use crate::core::history::{
        close_history_group, follow_engine_mode, open_history_group, queue_group_request_from_bridge,
        queue_redo_from_bridge, queue_undo_from_bridge, GroupRequest,
    };
    use crate::core::input::InputPreset;
    use crate::core::pending_commands::{AmbientLightUpdate, EntityType, SpawnRequest};
    use crate::core::quality::QualitySettings;

    /// The engine's order: begin, edits, undo and redo, record, end.
    fn app() -> App {
        let mut app = App::new();
        app.insert_resource(PendingCommands::default())
            .init_resource::<HistoryStack>()
            .insert_resource(EngineMode::Edit)
            .insert_resource(Assets::<Mesh>::default())
            .insert_resource(Assets::<StandardMaterial>::default())
            .insert_resource(Assets::<Image>::default())
            .insert_resource(QualitySettings::default())
            .insert_resource(GlobalAmbientLight { brightness: 300.0, ..default() })
            .insert_resource(EnvironmentSettings::default())
            .insert_resource(PostProcessingSettings::default())
            .insert_resource(InputMap::default())
            .insert_resource(ProjectType::ThreeD)
            .add_systems(First, (follow_engine_mode, open_history_group).chain())
            .add_systems(Update, (apply_ambient_light_updates, apply_undo_requests, apply_redo_requests).chain())
            .add_systems(Last, (record_setting_changes.run_if(no_setting_is_held), close_history_group).chain());
        app.world_mut().spawn(EditorCamera);
        app.update();
        app
    }

    fn environment(app: &mut App) -> Mut<'_, EnvironmentSettings> {
        app.world_mut().resource_mut::<EnvironmentSettings>()
    }

    /// As the bridge does it: the name into the settings, the picture onto the camera.
    fn set_sky(app: &mut App, name: Option<&str>, image: Handle<Image>) {
        environment(app).skybox_asset_id = name.map(str::to_string);
        let world = app.world_mut();
        let camera = world.query_filtered::<Entity, With<EditorCamera>>().single(world).unwrap();
        if name.is_some() {
            world.entity_mut(camera).insert(Skybox { image: Some(image), brightness: 1000.0, ..default() });
        } else {
            world.entity_mut(camera).remove::<Skybox>();
        }
        app.update();
    }

    fn sky_of(app: &mut App) -> (Option<String>, Option<Handle<Image>>) {
        let name = environment(app).skybox_asset_id.clone();
        let world = app.world_mut();
        let image = world.query::<&Skybox>().iter(world).next().and_then(|sky| sky.image.clone());
        (name, image)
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
    fn fog_and_background_are_undone_and_redone() {
        let mut app = app();
        environment(&mut app).fog_enabled = true;
        app.update();
        environment(&mut app).clear_color = [1.0, 0.0, 0.0];
        app.update();
        assert_eq!(next_undo(&app).as_deref(), Some("Environment Change"));
        undo(&mut app);
        let now = environment(&mut app).clone();
        assert!(now.fog_enabled && now.clear_color == EnvironmentSettings::default().clear_color);
        undo(&mut app);
        assert_eq!(*environment(&mut app), EnvironmentSettings::default());
        redo(&mut app);
        redo(&mut app);
        let now = environment(&mut app).clone();
        assert!(now.fog_enabled && now.clear_color == [1.0, 0.0, 0.0]);
    }

    #[test]
    fn undo_brings_back_the_picture_of_the_sky_with_its_name() {
        let mut app = app();
        let mut images = Assets::<Image>::default();
        let (first, second) = (images.add(Image::default()), images.add(Image::default()));
        set_sky(&mut app, Some("first"), first.clone());
        set_sky(&mut app, Some("second"), second.clone());
        set_sky(&mut app, None, second.clone());
        undo(&mut app);
        assert_eq!(sky_of(&mut app), (Some("second".into()), Some(second)));
        undo(&mut app);
        assert_eq!(sky_of(&mut app), (Some("first".into()), Some(first.clone())));
        undo(&mut app);
        assert_eq!(sky_of(&mut app), (None, None));
        assert_eq!(next_undo(&app), None);
        redo(&mut app);
        assert_eq!(sky_of(&mut app), (Some("first".into()), Some(first)));
    }

    #[test]
    fn effects_and_controls_are_undone_and_redone() {
        let mut app = app();
        app.world_mut().resource_mut::<PostProcessingSettings>().bloom.enabled = true;
        app.update();
        assert_eq!(next_undo(&app).as_deref(), Some("Effects Change"));
        app.world_mut().resource_mut::<InputMap>().apply_preset(1, InputPreset::Racing);
        app.update();
        assert_eq!(next_undo(&app).as_deref(), Some("Controls Change"));
        let changed = app.world().resource::<InputMap>().clone();
        undo(&mut app);
        assert_eq!(*app.world().resource::<InputMap>(), InputMap::default());
        assert!(app.world().resource::<PostProcessingSettings>().bloom.enabled);
        undo(&mut app);
        assert_eq!(*app.world().resource::<PostProcessingSettings>(), PostProcessingSettings::default());
        redo(&mut app);
        redo(&mut app);
        assert!(app.world().resource::<PostProcessingSettings>().bloom.enabled);
        assert_eq!(*app.world().resource::<InputMap>(), changed);
    }

    /// The bridge may do what an undo asks for in the same frame or in the next one.
    #[test]
    fn the_choice_between_2d_and_3d_is_undone_and_redone() {
        fn switch(mut pending: ResMut<PendingCommands>, mut project_type: ResMut<ProjectType>) {
            for request in pending.set_project_type_requests.drain(..) {
                *project_type = project_type.apply_request(request.project_type).0;
            }
        }
        for is_first in [true, false] {
            let mut app = app();
            if is_first {
                app.add_systems(Update, switch.before(apply_undo_requests));
            } else {
                app.add_systems(Update, switch.after(apply_redo_requests));
            }
            app.world_mut()
                .resource_mut::<PendingCommands>()
                .queue_set_project_type(SetProjectTypeRequest { project_type: Some(ProjectType::TwoD) });
            app.update();
            assert_eq!(next_undo(&app).as_deref(), Some("2D/3D Change"));
            for _ in 0..2 {
                undo(&mut app);
                assert_eq!(next_undo(&app), None);
                redo(&mut app);
                assert_eq!(next_undo(&app).as_deref(), Some("2D/3D Change"));
            }
            undo(&mut app);
            app.update();
            assert_eq!(*app.world().resource::<ProjectType>(), ProjectType::ThreeD);
            assert!(app.world().resource::<HistoryStack>().can_redo(), "the switch is no change of its own");
        }
    }

    #[test]
    fn two_settings_that_change_together_are_one_step() {
        let mut app = app();
        light(&mut app, None, Some(500.0));
        environment(&mut app).fog_enabled = true;
        app.update();
        assert_eq!(next_undo(&app).as_deref(), Some("Scene Settings Change"));
        undo(&mut app);
        assert_eq!(brightness(&app), 300.0);
        assert!(!environment(&mut app).fog_enabled);
        assert_eq!(next_undo(&app), None);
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
    fn one_drag_of_a_slider_is_one_step() {
        let mut app = app();
        light(&mut app, None, Some(400.0));
        app.update();
        hold_scene_settings(true);
        for value in [410.0, 420.0, 430.0] {
            light(&mut app, None, Some(value));
            app.update();
        }
        // Held still, and let go in a frame without a change.
        app.update();
        hold_scene_settings(false);
        app.update();
        undo(&mut app);
        assert_eq!(brightness(&app), 400.0);
        redo(&mut app);
        assert_eq!(brightness(&app), 430.0);

        // The next drag of the same slider is a step of its own.
        hold_scene_settings(true);
        light(&mut app, None, Some(440.0));
        hold_scene_settings(false);
        app.update();
        undo(&mut app);
        assert_eq!(brightness(&app), 430.0);
    }

    #[test]
    fn an_undo_during_a_drag_takes_back_the_drag_so_far() {
        let mut app = app();
        light(&mut app, None, Some(400.0));
        app.update();
        hold_scene_settings(true);
        light(&mut app, None, Some(500.0));
        app.update();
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

    #[test]
    fn a_scene_that_is_cleared_and_built_anew_comes_back_with_one_undo() {
        fn objects(app: &mut App) -> Vec<String> {
            let world = app.world_mut();
            let mut ids: Vec<String> = world.query::<&EntityId>().iter(world).map(|id| id.0.clone()).collect();
            ids.sort();
            ids
        }
        fn spawn(app: &mut App, id: &str) {
            app.world_mut().resource_mut::<PendingCommands>().spawn_requests.push(SpawnRequest {
                entity_type: EntityType::Cube, name: Some(id.into()), position: None, id: Some(id.into()),
            });
        }
        let mut app = app();
        app.add_systems(Update, (apply_clear_scene, (apply_delete_requests, apply_spawn_requests)).chain()
            .before(apply_ambient_light_updates));
        let sky = app.world_mut().resource_mut::<Assets<Image>>().add(Image::default());
        spawn(&mut app, "old");
        environment(&mut app).fog_enabled = true;
        app.world_mut().resource_mut::<PostProcessingSettings>().bloom.enabled = true;
        set_sky(&mut app, Some("night"), sky.clone());

        queue_group_request_from_bridge(GroupRequest::Begin("Create scene".into()));
        app.world_mut().resource_mut::<PendingCommands>().clear_scene_requested = true;
        light(&mut app, None, Some(900.0));
        spawn(&mut app, "new");
        queue_group_request_from_bridge(GroupRequest::End);
        app.update();
        let is_new = |app: &mut App| {
            assert_eq!(objects(app), ["new"]);
            assert_eq!(brightness(app), 900.0, "a light that is set with the new scene stays");
            assert_eq!(sky_of(app), (None, None));
            assert_eq!(*environment(app), EnvironmentSettings::default());
            assert!(!app.world().resource::<PostProcessingSettings>().bloom.enabled);
        };
        is_new(&mut app);
        undo(&mut app);
        assert_eq!(objects(&mut app), ["old"]);
        assert_eq!(brightness(&app), 300.0);
        assert_eq!(sky_of(&mut app), (Some("night".into()), Some(sky)));
        assert!(environment(&mut app).fog_enabled);
        assert!(app.world().resource::<PostProcessingSettings>().bloom.enabled);
        redo(&mut app);
        is_new(&mut app);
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
