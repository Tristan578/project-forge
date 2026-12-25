//! Another scene of the project, played as a level (#10786).
//!
//! `play` with a level takes the snapshot of the author's scene as every Play does, and
//! then puts the level in its place, in the same frame. So a level starts like any other
//! game, and until Stop the author's scene is in the snapshot: a save stores it, and Stop
//! brings it back. To go on to the next level, or to start one again, the browser sends
//! `stop` and `play` with that level.
//!
//! A scene is more than its objects. The rest ([`SceneSettings`]) is kept in the snapshot
//! as well while a level runs.

use std::collections::HashMap;

use bevy::ecs::system::SystemParam;
use bevy::prelude::*;

use super::asset_manager::AssetRegistry;
use super::audio::AudioBusConfig;
use super::component_resync::ResyncReport;
use super::custom_wgsl::CustomWgslSource;
use super::engine_mode::{EngineMode, ModeChangeRequest, SceneSnapshot};
use super::entity_factory::{spawn_from_snapshot, Undeletable};
use super::entity_id::EntityId;
use super::entity_tree::despawn_recorded;
use super::environment::EnvironmentSettings;
use super::input::InputMap;
use super::pending_commands::{CustomWgslSourceUpdate, PendingCommands};
use super::post_processing::PostProcessingSettings;
use super::quality::QualitySettings;
use super::scene_file::{SceneFile, SceneName};
use super::tileset::TilesetRegistry;

/// What a scene has besides its objects and its audio buses.
#[derive(Clone)]
pub struct SceneSettings {
    pub name: String,
    pub environment: EnvironmentSettings,
    pub ambient: GlobalAmbientLight,
    pub post_processing: PostProcessingSettings,
    pub quality: QualitySettings,
    pub input: InputMap,
    pub assets: AssetRegistry,
    /// Not part of a scene file, so a level has none, like any scene that is opened.
    pub tilesets: TilesetRegistry,
    pub custom_wgsl: CustomWgslSource,
}

/// The resources that hold [`SceneSettings`].
#[derive(SystemParam)]
pub struct SceneSettingsParam<'w> {
    name: ResMut<'w, SceneName>,
    environment: ResMut<'w, EnvironmentSettings>,
    ambient: ResMut<'w, GlobalAmbientLight>,
    post_processing: ResMut<'w, PostProcessingSettings>,
    quality: ResMut<'w, QualitySettings>,
    input: ResMut<'w, InputMap>,
    assets: ResMut<'w, AssetRegistry>,
    tilesets: ResMut<'w, TilesetRegistry>,
    custom_wgsl: ResMut<'w, CustomWgslSource>,
}

impl SceneSettingsParam<'_> {
    fn read(&self) -> SceneSettings {
        SceneSettings {
            name: self.name.0.clone(),
            environment: self.environment.clone(),
            ambient: self.ambient.clone(),
            post_processing: self.post_processing.clone(),
            quality: self.quality.clone(),
            input: self.input.clone(),
            assets: self.assets.clone(),
            tilesets: self.tilesets.clone(),
            custom_wgsl: self.custom_wgsl.clone(),
        }
    }

    fn write(&mut self, settings: SceneSettings, pending: &mut PendingCommands) {
        // Compiled again only when it is another one.
        if self.custom_wgsl.user_code != settings.custom_wgsl.user_code {
            pending.custom_wgsl_source_updates.push(CustomWgslSourceUpdate {
                user_code: settings.custom_wgsl.user_code.clone(),
                name: settings.custom_wgsl.name.clone(),
            });
        }
        self.name.0 = settings.name;
        *self.environment = settings.environment;
        *self.ambient = settings.ambient;
        *self.post_processing = settings.post_processing;
        *self.quality = settings.quality;
        *self.input = settings.input;
        *self.assets = settings.assets;
        *self.tilesets = settings.tilesets;
        *self.custom_wgsl = settings.custom_wgsl;
    }
}

/// The settings that a scene file states, as `apply_scene_load` reads them.
fn settings_of(file: &SceneFile) -> SceneSettings {
    let [red, green, blue] = file.ambient_light.color;
    SceneSettings {
        name: file.metadata.name.clone(),
        environment: file.environment.clone(),
        ambient: GlobalAmbientLight {
            color: Color::linear_rgb(red, green, blue),
            brightness: file.ambient_light.brightness,
            ..default()
        },
        post_processing: file.post_processing.clone(),
        quality: file.quality.clone(),
        // An empty map means that the file states none.
        input: if file.input_bindings.actions.is_empty() { InputMap::default() } else { file.input_bindings.clone() },
        assets: AssetRegistry { assets: file.assets.clone() },
        tilesets: TilesetRegistry::default(),
        custom_wgsl: file.custom_wgsl_source.clone().unwrap_or_default(),
    }
}

type SceneObjects<'w, 's> = Query<'w, 's, &'static EntityId, Without<Undeletable>>;

fn despawn_all(commands: &mut Commands, objects: &SceneObjects) {
    despawn_recorded(commands, objects.iter().map(|id| id.0.clone()).collect());
}

/// Before the change of mode: Stop ends a level. Its objects go first, because one of them
/// can have the id of an object of the author, as in a scene that was duplicated. Then the
/// restore brings every object of the author back whole.
pub fn close_level(
    mut pending: ResMut<PendingCommands>,
    mut snapshot: ResMut<SceneSnapshot>,
    mut settings: SceneSettingsParam,
    objects: SceneObjects,
    mut commands: Commands,
) {
    if snapshot.level.is_none() || !pending.mode_change_requests.contains(&ModeChangeRequest::Stop) {
        return;
    }
    if let Some(authored) = snapshot.level.take() {
        settings.write(*authored, &mut pending);
        despawn_all(&mut commands, &objects);
    }
}

/// After the change of mode, and before anything follows it: what starts now is the level.
/// Returns whether one was opened, for the browser, which plays the sound.
#[allow(clippy::too_many_arguments)]
pub fn open_level(
    mut pending: ResMut<PendingCommands>,
    mode: Res<EngineMode>,
    mut snapshot: ResMut<SceneSnapshot>,
    mut settings: SceneSettingsParam,
    mut buses: ResMut<AudioBusConfig>,
    objects: SceneObjects,
    mut commands: Commands,
    mut meshes: ResMut<Assets<Mesh>>,
    mut materials: ResMut<Assets<StandardMaterial>>,
) -> bool {
    // Looked at first, so that writing it does not count as a change in every frame.
    let starts = snapshot.game_starts;
    if starts {
        snapshot.game_starts = false;
    }
    let Some(level) = pending.play_level.take() else { return false };
    if !starts || !mode.is_playing() {
        tracing::warn!("A level was not opened, because no game started with it");
        return false;
    }

    snapshot.level = Some(Box::new(settings.read()));
    settings.write(settings_of(&level), &mut pending);
    *buses = level.audio_buses.repaired();
    despawn_all(&mut commands, &objects);

    let mut made: HashMap<&str, Entity> = HashMap::new();
    for object in &level.entities {
        // The browser has the file, and needs no report for each object.
        let entity = spawn_from_snapshot(&mut commands, &mut meshes, &mut materials, object, ResyncReport::Silent);
        made.insert(&object.entity_id, entity);
    }
    for object in &level.entities {
        let Some(parent) = object.parent_id.as_deref().and_then(|id| made.get(id)) else { continue };
        commands.entity(made[object.entity_id.as_str()]).insert(ChildOf(*parent));
    }
    tracing::info!("Level '{}' opened with {} objects", level.metadata.name, level.entities.len());
    true
}
