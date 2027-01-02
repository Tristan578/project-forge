//! Where the sounds of a running game are, and from where they are heard.
//!
//! The browser plays all sounds and knows no positions of its own. Without these, a
//! spatial sound and its listener are in one place, and distance and walls change nothing.

use super::audio::AudioData;
use super::camera::EditorCamera;
use super::engine_mode::EngineMode;
use super::entity_id::EntityId;
use bevy::prelude::*;
use serde::Serialize;
use std::collections::HashMap;

/// All positions are in the world, also those of objects inside another one.
#[derive(Serialize, Default, Debug, PartialEq)]
pub struct SoundPlaces {
    /// The view, or `None` when no game runs.
    pub listener: Option<Listener>,
    /// The objects that have a sound, by id.
    pub sources: HashMap<String, Vec3>,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Listener {
    pub position: Vec3,
    pub forward: Vec3,
}

/// The places for this frame, and once more without a listener after the game has ended.
///
/// A 2D game has none. Its unit is a pixel, and its camera is a thousand of them away.
pub fn sound_places(
    mode: Res<EngineMode>,
    view: Query<(&Camera, &GlobalTransform), With<EditorCamera>>,
    sounds: Query<(&EntityId, &GlobalTransform), With<AudioData>>,
    mut is_reported: Local<bool>,
) -> Option<SoundPlaces> {
    let view = view.single().ok().filter(|(camera, _)| camera.is_active && !mode.is_edit() && !sounds.is_empty());
    let was_reported = std::mem::replace(&mut *is_reported, view.is_some());
    let Some((_, view)) = view else {
        return was_reported.then(SoundPlaces::default);
    };
    Some(SoundPlaces {
        listener: Some(Listener { position: view.translation(), forward: *view.forward() }),
        sources: sounds.iter().map(|(id, place)| (id.0.clone(), place.translation())).collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use bevy::ecs::system::SystemId;

    struct Game {
        world: World,
        camera: Entity,
        report: SystemId<(), Option<SoundPlaces>>,
    }

    impl Game {
        fn new() -> Self {
            let mut world = World::new();
            world.insert_resource(EngineMode::Play);
            let view = Transform::from_xyz(0.0, 2.0, 10.0).looking_to(Vec3::X, Vec3::Y);
            let camera = world.spawn((EditorCamera, Camera::default(), GlobalTransform::from(view))).id();
            // In another object, so that its own transform is not its place in the world.
            world.spawn((
                EntityId("radio".into()),
                AudioData::default(),
                Transform::from_xyz(1.0, 0.0, 0.0),
                GlobalTransform::from_xyz(21.0, 0.0, 3.0),
            ));
            world.spawn((EntityId("rock".into()), GlobalTransform::default()));
            let report = world.register_system(sound_places);
            Self { world, camera, report }
        }

        fn report(&mut self) -> Option<serde_json::Value> {
            self.world.run_system(self.report).unwrap().map(|places| serde_json::to_value(places).unwrap())
        }
    }

    #[test]
    fn a_game_reports_its_view_and_the_places_of_its_sounds() {
        let places = Game::new().report().unwrap();
        assert_eq!(places["listener"]["position"], serde_json::json!([0.0, 2.0, 10.0]));
        assert!((places["listener"]["forward"][0].as_f64().unwrap() - 1.0).abs() < 1e-6);
        assert_eq!(places["sources"], serde_json::json!({ "radio": [21.0, 0.0, 3.0] }));
    }

    #[test]
    fn a_paused_game_keeps_its_places_and_an_ended_one_takes_them_back_once() {
        let mut game = Game::new();
        game.world.insert_resource(EngineMode::Paused);
        assert!(game.report().unwrap()["listener"].is_object());

        game.world.insert_resource(EngineMode::Edit);
        assert_eq!(game.report(), Some(serde_json::json!({ "listener": null, "sources": {} })));
        assert_eq!(game.report(), None);
    }

    #[test]
    fn a_2d_game_reports_nothing() {
        let mut game = Game::new();
        // A 2D project switches this camera off.
        game.world.get_mut::<Camera>(game.camera).unwrap().is_active = false;
        assert_eq!(game.report(), None);
    }
}
