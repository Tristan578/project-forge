//! The 2D view: its settings, and how it follows the player in Play.

use bevy::prelude::*;
use serde::{Deserialize, Serialize};

use super::engine_mode::EngineMode;
use super::entity_id::EntityId;
use super::game_camera::{
    clamp_ordered, follow_lerp_factor, shake_offset, ActiveGameCamera, GameCameraData, GameCameraMode,
};
use super::pending_commands::PendingCommands;
use super::project_type::ProjectType;

/// Camera configuration for 2D projects.
#[derive(Component, Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Camera2dData {
    /// Zoom level (1.0 = default, <1.0 = zoomed out, >1.0 = zoomed in)
    pub zoom: f32,
    /// In Play the view moves in whole pixels of the screen ([`hold_view_on_pixels`])
    pub pixel_perfect: bool,
    /// Optional camera movement bounds
    pub bounds: Option<CameraBounds>,
}

/// Bounds for restricting camera movement.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct CameraBounds {
    pub min_x: f32,
    pub max_x: f32,
    pub min_y: f32,
    pub max_y: f32,
}

impl CameraBounds {
    /// The same limits with the smaller number first, or `None` if one is no number.
    ///
    /// Nothing on the way in checks them: not the inspector, and not a scene file.
    /// Reversed limits ended the engine at every Play, and one that is no number is
    /// saved as `null`, with which the scene does not open again (#10464).
    pub fn usable(&self) -> Option<Self> {
        let all = [self.min_x, self.max_x, self.min_y, self.max_y];
        all.iter().all(|limit| limit.is_finite()).then(|| Self {
            min_x: self.min_x.min(self.max_x),
            max_x: self.min_x.max(self.max_x),
            min_y: self.min_y.min(self.max_y),
            max_y: self.min_y.max(self.max_y),
        })
    }

    /// The point inside the limits that is nearest to `centre`. `f32::clamp` panics on
    /// limits that are not usable, and those hold nothing.
    pub fn hold(&self, centre: Vec2) -> Vec2 {
        self.usable().map_or(centre, |limits| {
            centre.clamp(Vec2::new(limits.min_x, limits.min_y), Vec2::new(limits.max_x, limits.max_y))
        })
    }
}

impl Default for Camera2dData {
    fn default() -> Self {
        Self {
            zoom: 1.0,
            pixel_perfect: false,
            bounds: None,
        }
    }
}

/// Marker component indicating 2D camera is enabled.
#[derive(Component)]
pub struct Camera2dEnabled;

/// Marker component for the managed orthographic 2D camera entity.
/// This is placed on the Bevy Camera entity that renders 2D content.
#[derive(Component)]
pub struct Managed2dCamera;

/// Present on the 2D camera while Play drives it.
#[derive(Component, Debug, Clone, Copy)]
pub struct Play2dView {
    /// Where the editor's view was, to go back to on Stop.
    editor_position: Vec3,
    /// The followed point before shake, so a shake never adds up.
    centre: Vec2,
}

/// Apply `update_camera_2d` and the view a loaded scene states.
///
/// The camera only exists in a 2D project and is spawned by the project type
/// change, which a scene load and a generated game both send just before this.
/// An update that arrives first waits for the camera; in a 3D project there
/// will be none, so it is dropped.
pub fn apply_camera_2d_updates(
    mut pending: ResMut<PendingCommands>,
    project_type: Res<ProjectType>,
    mut cameras: Query<&mut Camera2dData, With<Managed2dCamera>>,
) {
    if pending.camera_2d_data_updates.is_empty() {
        return;
    }
    let Ok(mut camera) = cameras.single_mut() else {
        if *project_type != ProjectType::TwoD {
            pending.camera_2d_data_updates.clear();
        }
        return;
    };
    for update in pending.camera_2d_data_updates.drain(..) {
        if let Some(zoom) = update.zoom.filter(|zoom| zoom.is_finite()) {
            camera.zoom = zoom.max(0.01);
        }
        if let Some(pixel_perfect) = update.pixel_perfect {
            camera.pixel_perfect = pixel_perfect;
        }
        if let Some(bounds) = update.bounds {
            camera.bounds = bounds.and_then(|b| {
                CameraBounds { min_x: b.min_x, max_x: b.max_x, min_y: b.min_y, max_y: b.max_y }.usable()
            });
        }
    }
}

/// The point the 2D view should be centred on, and how fast to get there
/// (`None`: at once).
///
/// A 2D view looks straight at the level, so a mode's distance, height or angle
/// has no meaning here; what is left of each mode is whom it follows. Where it follows
/// nobody it stays on the entity that carries the camera.
fn wanted_centre(mode: &GameCameraMode, target: Option<Vec2>, carrier: Vec2) -> (Vec2, Option<f32>) {
    let Some(target) = target else {
        return (carrier, None);
    };
    match mode {
        GameCameraMode::SideScroller { follow_y, y_bounds, damping, .. } => {
            let y = match (follow_y, y_bounds) {
                (false, _) => carrier.y,
                (true, Some((min, max))) => clamp_ordered(target.y, *min, *max),
                (true, None) => target.y,
            };
            (Vec2::new(target.x, y), Some(*damping))
        }
        GameCameraMode::ThirdPersonFollow { damping, .. } | GameCameraMode::TopDown { damping, .. } => {
            (target, Some(*damping))
        }
        GameCameraMode::Fixed { .. } => (carrier, None),
        GameCameraMode::FirstPerson { .. } | GameCameraMode::Orbital { .. } => (target, None),
    }
}

/// Point the 2D view where the active game camera says, during Play.
///
/// The game camera is a component on some entity of the scene, and in 3D that
/// entity can be the camera that renders. A 2D game renders through the one
/// managed 2D camera instead, which nothing moved: the player walked out of the
/// picture (#10464).
pub fn follow_with_2d_camera(
    mut commands: Commands,
    time: Res<Time>,
    game_camera: Query<(&GameCameraData, &Transform), (With<ActiveGameCamera>, Without<Managed2dCamera>)>,
    targets: Query<(&EntityId, &Transform), (Without<ActiveGameCamera>, Without<Managed2dCamera>)>,
    mut views: Query<(Entity, &mut Transform, Option<&mut Play2dView>), With<Managed2dCamera>>,
) {
    let (Ok((camera, carrier)), Ok((entity, mut view, play))) = (game_camera.single(), views.single_mut()) else {
        return;
    };
    let target = camera.target_entity.as_ref().and_then(|id| {
        targets
            .iter()
            .find(|(entity_id, _)| entity_id.0 == *id)
            .map(|(_, transform)| transform.translation.truncate())
    });
    let (wanted, damping) = wanted_centre(&camera.mode, target, carrier.translation.truncate());

    let centre = match play {
        Some(mut play) => {
            play.centre = match damping {
                Some(damping) => play.centre.lerp(wanted, follow_lerp_factor(damping, time.delta_secs())),
                None => wanted,
            };
            play.centre
        }
        // Play opens on the player rather than gliding in from the editor's view.
        None => {
            commands.entity(entity).insert(Play2dView { editor_position: view.translation, centre: wanted });
            wanted
        }
    };
    // The entity that carries the camera is shaken already (`game_camera_system`), so a
    // view that takes its place from there must not be shaken a second time.
    let follows = |mode: &GameCameraMode| target.is_some() && !matches!(mode, GameCameraMode::Fixed { .. });
    let shake = if follows(&camera.mode) {
        shake_offset(camera, time.elapsed_secs()).unwrap_or(Vec3::ZERO).truncate()
    } else {
        Vec2::ZERO
    };
    if (centre + shake).is_finite() {
        view.translation = (centre + shake).extend(view.translation.z);
    }
}

/// `centre`, moved to the nearest whole pixel of a screen that shows a unit as so many pixels.
fn on_whole_pixels(centre: Vec2, pixels_per_unit: f32) -> Vec2 {
    (centre * pixels_per_unit).round() / pixels_per_unit
}

/// With Pixel Perfect, the view stands on whole pixels, so what stands still in the level does
/// not shimmer while the view follows somebody.
///
/// Only the view: a sprite's position belongs to the game. It used to be rounded here, to whole
/// units, so a character moved in jumps of a metre or not at all (#10773). The smooth centre of
/// the view is in [`Play2dView`], so slow movement is not rounded away either.
pub fn hold_view_on_pixels(mut views: Query<(&Camera2dData, Option<&Camera>, &mut Transform), With<Managed2dCamera>>) {
    for (settings, camera, mut view) in &mut views {
        if !settings.pixel_perfect {
            continue;
        }
        // The canvas can have several pixels for one of the page.
        let density = camera.and_then(Camera::target_scaling_factor).unwrap_or(1.0);
        let held = on_whole_pixels(view.translation.truncate(), settings.zoom.max(0.01) * density);
        if held.is_finite() {
            view.translation = held.extend(view.translation.z);
        }
    }
}

/// Give the editor its own view back after Stop.
pub fn restore_2d_camera_after_play(
    mut commands: Commands,
    mode: Res<EngineMode>,
    mut views: Query<(Entity, &mut Transform, &Play2dView), With<Managed2dCamera>>,
) {
    if !mode.is_edit() {
        return;
    }
    for (entity, mut view, play) in &mut views {
        view.translation = play.editor_position;
        commands.entity(entity).remove::<Play2dView>();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::pending_commands::Camera2dDataUpdate;

    fn side_scroller(target: Option<&str>) -> GameCameraData {
        GameCameraData {
            mode: GameCameraMode::from_flat("sideScroller", &serde_json::json!({})).unwrap(),
            target_entity: target.map(str::to_string),
            ..Default::default()
        }
    }

    fn app(camera: GameCameraData) -> (App, Entity, Entity) {
        let mut app = App::new();
        app.init_resource::<Time>();
        app.insert_resource(EngineMode::Play);
        app.add_systems(
            Update,
            ((follow_with_2d_camera, hold_view_on_pixels).chain().run_if(|mode: Res<EngineMode>| *mode == EngineMode::Play), restore_2d_camera_after_play).chain(),
        );
        let player = app
            .world_mut()
            .spawn((EntityId::new("fox"), Transform::from_xyz(-17.0, 0.5, 100.0)))
            .id();
        app.world_mut().spawn((EntityId::new("carrier"), camera, ActiveGameCamera, Transform::from_xyz(3.0, 4.0, 100.0)));
        let view = app
            .world_mut()
            .spawn((Managed2dCamera, Camera2dData::default(), Transform::from_xyz(1.0, 2.0, 999.9)))
            .id();
        (app, player, view)
    }

    fn position(app: &App, entity: Entity) -> Vec3 {
        app.world().get::<Transform>(entity).unwrap().translation
    }

    #[test]
    fn play_opens_on_the_player_and_keeps_up_with_it() {
        let (mut app, player, view) = app(side_scroller(Some("fox")));
        app.update();
        assert_eq!(position(&app, view), Vec3::new(-17.0, 0.5, 999.9), "centred at once, at the camera's own depth");

        app.world_mut().get_mut::<Transform>(player).unwrap().translation.x = 12.0;
        for _ in 0..120 {
            app.world_mut().resource_mut::<Time>().advance_by(std::time::Duration::from_millis(16));
            app.update();
        }
        assert!((position(&app, view).x - 12.0).abs() < 0.1, "got {}", position(&app, view).x);
    }

    /// Walk with the fox at 5 units in a second, and return where the view was in each frame.
    fn walk(zoom: f32, pixel_perfect: bool) -> Vec<f32> {
        let (mut app, player, view) = app(side_scroller(Some("fox")));
        *app.world_mut().get_mut::<Camera2dData>(view).unwrap() = Camera2dData { zoom, pixel_perfect, bounds: None };
        (0..240)
            .map(|_| {
                app.world_mut().get_mut::<Transform>(player).unwrap().translation.x += 5.0 * 0.016;
                app.world_mut().resource_mut::<Time>().advance_by(std::time::Duration::from_millis(16));
                app.update();
                position(&app, view).x
            })
            .collect()
    }

    #[test]
    fn a_pixel_perfect_view_follows_in_steps_of_a_pixel() {
        for zoom in [1.0, 48.0] {
            let (smooth, held) = (walk(zoom, false), walk(zoom, true));
            for (smooth, held) in smooth.iter().zip(&held) {
                let pixel = held * zoom;
                assert!((pixel - pixel.round()).abs() < 1e-2, "zoom {zoom}: {pixel} is no whole pixel");
                assert!((smooth - held).abs() * zoom < 0.51, "zoom {zoom}: {held} is not next to {smooth}");
            }
        }
        // 48 pixels for one unit, so it moves in nearly every frame, and not once in a unit.
        let held = walk(48.0, true);
        assert!(held.windows(2).skip(60).all(|pair| pair[1] - pair[0] > 0.0 && pair[1] - pair[0] < 0.15));
    }

    #[test]
    fn whole_pixels_are_those_of_the_screen() {
        // Two pixels of the screen for one of the page, at zoom 48.
        assert_eq!(on_whole_pixels(Vec2::new(0.013, -1.0), 96.0), Vec2::new(1.0 / 96.0, -1.0));
    }

    #[test]
    fn stop_gives_the_editor_its_view_back() {
        let (mut app, _, view) = app(side_scroller(Some("fox")));
        app.update();
        app.insert_resource(EngineMode::Edit);
        app.update();
        assert_eq!(position(&app, view), Vec3::new(1.0, 2.0, 999.9));
        assert!(app.world().get::<Play2dView>(view).is_none());
    }

    #[test]
    fn with_nobody_to_follow_the_view_stays_on_the_camera_entity() {
        for camera in [side_scroller(None), side_scroller(Some("gone"))] {
            let (mut app, _, view) = app(camera);
            app.update();
            assert_eq!(position(&app, view), Vec3::new(3.0, 4.0, 999.9));
        }
    }

    #[test]
    fn a_shake_moves_the_view_and_does_not_add_up() {
        let mut camera = side_scroller(Some("fox"));
        camera.shake_intensity = 0.5;
        camera.shake_duration = 1000.0;
        camera.shake_timer = 1000.0;
        let (mut app, _, view) = app(camera);
        for _ in 0..200 {
            app.world_mut().resource_mut::<Time>().advance_by(std::time::Duration::from_millis(16));
            app.update();
            let off = position(&app, view).truncate() - Vec2::new(-17.0, 0.5);
            assert!(off.length() < 0.75, "drifted {off}");
        }
    }

    #[test]
    fn a_view_held_by_reversed_limits_does_not_panic() {
        let mut limits = CameraBounds { min_x: 20.0, max_x: -20.0, min_y: 9.0, max_y: 0.0 };
        assert_eq!(limits.hold(Vec2::new(50.0, -3.0)), Vec2::new(20.0, 0.0));
        limits.min_y = f32::NAN;
        assert_eq!(limits.hold(Vec2::new(50.0, -3.0)), Vec2::new(50.0, -3.0));
    }

    #[test]
    fn a_view_without_anybody_to_follow_is_shaken_once() {
        let mut camera = side_scroller(None);
        camera.shake_intensity = 0.5;
        camera.shake_duration = 1000.0;
        camera.shake_timer = 1000.0;
        // Nothing shakes the carrier here, so any movement would be the second shake.
        let (mut app, _, view) = app(camera);
        for _ in 0..20 {
            app.world_mut().resource_mut::<Time>().advance_by(std::time::Duration::from_millis(16));
            app.update();
            assert_eq!(position(&app, view), Vec3::new(3.0, 4.0, 999.9));
        }
    }

    fn settings_app(project_type: ProjectType) -> App {
        let mut app = App::new();
        app.init_resource::<PendingCommands>();
        app.insert_resource(project_type);
        app.add_systems(Update, apply_camera_2d_updates);
        app.world_mut()
            .resource_mut::<PendingCommands>()
            .camera_2d_data_updates
            .push(Camera2dDataUpdate { zoom: Some(48.0), pixel_perfect: None, bounds: None });
        app
    }

    #[test]
    fn settings_sent_before_the_camera_exists_wait_for_it() {
        let mut app = settings_app(ProjectType::TwoD);
        app.update();
        let camera = app.world_mut().spawn((Managed2dCamera, Camera2dData::default())).id();
        app.update();
        assert_eq!(app.world().get::<Camera2dData>(camera).unwrap().zoom, 48.0);
        assert!(app.world().resource::<PendingCommands>().camera_2d_data_updates.is_empty());
    }

    #[test]
    fn a_3d_project_has_no_2d_camera_to_wait_for() {
        let mut app = settings_app(ProjectType::ThreeD);
        app.update();
        assert!(app.world().resource::<PendingCommands>().camera_2d_data_updates.is_empty());
    }
}
