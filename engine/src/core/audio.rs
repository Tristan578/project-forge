//! Audio data component for entity audio.
//!
//! Stores audio configuration on entities. All playback execution happens in JS
//! via the Web Audio API. This component is metadata-only.

use super::entity_id::find_entity;
use super::history::{HistoryStack, UndoableAction};
use super::pending::audio::{AudioBusChange, AudioChange, AudioRemoval, AudioUpdate};
use super::pending::PendingCommands;
use bevy::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// Helper function to provide default bus name for serde.
fn default_bus() -> String {
    "sfx".to_string()
}

/// Audio data attached to an entity.
#[derive(Component, Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioData {
    /// Asset ID referencing an imported audio file
    pub asset_id: Option<String>,
    /// Volume (0.0 = silent, 1.0 = full)
    pub volume: f32,
    /// Playback rate (1.0 = normal, 0.5 = half speed, 2.0 = double)
    pub pitch: f32,
    /// Loop playback
    pub loop_audio: bool,
    /// Spatial (3D positional) audio
    pub spatial: bool,
    /// Max distance for spatial falloff
    pub max_distance: f32,
    /// Reference distance for spatial audio
    pub ref_distance: f32,
    /// Rolloff factor for distance attenuation
    pub rolloff_factor: f32,
    /// Auto-play when entering Play mode
    pub autoplay: bool,
    /// Bus name this entity routes to (default: "sfx")
    #[serde(default = "default_bus")]
    pub bus: String,
}

impl Default for AudioData {
    fn default() -> Self {
        Self {
            asset_id: None,
            volume: 1.0,
            pitch: 1.0,
            loop_audio: false,
            spatial: false,
            max_distance: 50.0,
            ref_distance: 1.0,
            rolloff_factor: 1.0,
            autoplay: false,
            bus: "sfx".to_string(),
        }
    }
}

/// Marker component: entity has active audio enabled.
/// Separate from AudioData to allow toggling audio on/off without losing config.
#[derive(Component, Debug, Clone)]
pub struct AudioEnabled;

/// Set and remove sounds in the order in which the changes were sent, so that the last one
/// counts (#10832). Returns what to tell the browser, in the same order.
pub fn apply_audio_changes(world: &mut World) -> Vec<(String, Option<AudioData>)> {
    let pending = &mut *world.resource_mut::<PendingCommands>();
    let changes = std::mem::take(&mut pending.audio_changes);
    let mut applied = Vec::new();
    for change in changes {
        let (AudioChange::Update(AudioUpdate { entity_id, .. }) | AudioChange::Remove(AudioRemoval { entity_id })) = &change;
        let entity_id = entity_id.clone();
        let Some(entity) = find_entity(world, &entity_id) else { continue };
        let mut object = world.entity_mut(entity);
        let old_audio = object.get::<AudioData>().cloned();
        let old_enabled = object.contains::<AudioEnabled>();
        let new_audio = match change {
            AudioChange::Update(update) => {
                // Merge partial update with existing data or defaults
                let base = old_audio.clone().unwrap_or_default();
                let audio = AudioData {
                    asset_id: update.asset_id.or(base.asset_id),
                    volume: update.volume.unwrap_or(base.volume),
                    pitch: update.pitch.unwrap_or(base.pitch),
                    loop_audio: update.loop_audio.unwrap_or(base.loop_audio),
                    spatial: update.spatial.unwrap_or(base.spatial),
                    max_distance: update.max_distance.unwrap_or(base.max_distance),
                    ref_distance: update.ref_distance.unwrap_or(base.ref_distance),
                    rolloff_factor: update.rolloff_factor.unwrap_or(base.rolloff_factor),
                    autoplay: update.autoplay.unwrap_or(base.autoplay),
                    bus: update.bus.unwrap_or(base.bus),
                };
                object.insert((audio.clone(), AudioEnabled));
                Some(audio)
            }
            AudioChange::Remove(_) => {
                object.remove::<(AudioData, AudioEnabled)>();
                None
            }
        };
        world.resource_mut::<HistoryStack>().push(UndoableAction::AudioChange {
            entity_id: entity_id.clone(),
            old_audio,
            new_audio: new_audio.clone(),
            old_enabled,
            new_enabled: new_audio.is_some(),
        });
        applied.push((entity_id, new_audio));
    }
    applied
}

// ---------------------------------------------------------------------------
// Audio Bus System (Phase A-1)
// ---------------------------------------------------------------------------

/// Audio bus configuration resource.
/// Stores metadata for all audio buses. JS owns the actual GainNode instances.
#[derive(Resource, Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioBusConfig {
    pub buses: Vec<AudioBusDef>,
}

impl Default for AudioBusConfig {
    fn default() -> Self {
        Self {
            buses: vec![
                AudioBusDef {
                    name: "master".to_string(),
                    volume: 1.0,
                    muted: false,
                    soloed: false,
                    effects: vec![],
                },
                AudioBusDef {
                    name: "sfx".to_string(),
                    volume: 1.0,
                    muted: false,
                    soloed: false,
                    effects: vec![],
                },
                AudioBusDef {
                    name: "music".to_string(),
                    volume: 0.8,
                    muted: false,
                    soloed: false,
                    effects: vec![],
                },
                AudioBusDef {
                    name: "ambient".to_string(),
                    volume: 0.7,
                    muted: false,
                    soloed: false,
                    effects: vec![],
                },
                AudioBusDef {
                    name: "voice".to_string(),
                    volume: 1.0,
                    muted: false,
                    soloed: false,
                    effects: vec![],
                },
            ],
        }
    }
}

/// Every sound ends in "master", and one without a bus of its own plays on "sfx".
pub const PERMANENT_BUSES: [&str; 2] = ["master", "sfx"];

impl AudioBusConfig {
    /// For a mixer from a scene file, which anything can have written. Names are the
    /// keys of the mixer, so a second bus with one name goes, and one without a name.
    /// Without "master" the volume of the last scene would stay. A missing "sfx" is
    /// left missing: its sounds play on "master".
    pub fn repaired(mut self) -> Self {
        let mut seen = std::collections::HashSet::new();
        self.buses.retain(|bus| !bus.name.is_empty() && seen.insert(bus.name.clone()));
        for bus in &mut self.buses {
            bus.volume = bus.volume.clamp(0.0, 1.0);
        }
        if !seen.contains("master") {
            self.buses.extend(Self::default().buses.into_iter().filter(|bus| bus.name == "master"));
        }
        self
    }

    /// Apply one change. A change of a bus that does not exist, a second bus with
    /// the same name and the deletion of a permanent bus do nothing.
    pub fn apply(&mut self, change: AudioBusChange) {
        match change {
            AudioBusChange::Update(update) => {
                let Some(bus) = self.bus_mut(&update.bus_name) else { return };
                if let Some(volume) = update.volume {
                    bus.volume = volume.clamp(0.0, 1.0);
                }
                bus.muted = update.muted.unwrap_or(bus.muted);
                bus.soloed = update.soloed.unwrap_or(bus.soloed);
            }
            AudioBusChange::Create(create) => {
                if self.bus_mut(&create.name).is_none() {
                    self.buses.push(AudioBusDef {
                        name: create.name,
                        volume: create.volume.clamp(0.0, 1.0),
                        muted: create.muted,
                        soloed: create.soloed,
                        effects: vec![],
                    });
                }
            }
            AudioBusChange::Delete(delete) => {
                self.buses.retain(|bus| PERMANENT_BUSES.contains(&bus.name.as_str()) || bus.name != delete.bus_name);
            }
            AudioBusChange::Effects(update) => {
                if let Some(bus) = self.bus_mut(&update.bus_name) {
                    bus.effects = update.effects;
                }
            }
        }
    }

    fn bus_mut(&mut self, name: &str) -> Option<&mut AudioBusDef> {
        self.buses.iter_mut().find(|bus| bus.name == name)
    }
}

/// Definition of a single audio bus.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioBusDef {
    pub name: String,
    pub volume: f32,
    pub muted: bool,
    pub soloed: bool,
    #[serde(default)]
    pub effects: Vec<AudioEffectDef>,
}

/// Definition of an audio effect on a bus (Phase A-2).
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioEffectDef {
    pub effect_type: String,
    pub params: HashMap<String, f32>,
    pub enabled: bool,
}

#[cfg(test)]
mod mixer_tests {
    use super::*;
    use crate::core::pending::audio::AudioBusDelete;

    fn names(mixer: &AudioBusConfig) -> Vec<&str> {
        mixer.buses.iter().map(|bus| bus.name.as_str()).collect()
    }

    #[test]
    fn the_buses_that_other_sounds_need_cannot_be_deleted() {
        let mut mixer = AudioBusConfig::default();
        for name in names(&AudioBusConfig::default()) {
            mixer.apply(AudioBusChange::Delete(AudioBusDelete { bus_name: name.into() }));
        }
        assert_eq!(names(&mixer), PERMANENT_BUSES);
    }

    #[test]
    fn an_odd_mixer_from_a_file_becomes_a_usable_one() {
        let bus = |name: &str, volume: f32| AudioBusDef { name: name.into(), volume, muted: false, soloed: false, effects: vec![] };
        let mixer = AudioBusConfig { buses: vec![bus("rain", 7.0), bus("", 0.5), bus("rain", 0.1), bus("wind", -1.0)] }.repaired();
        assert_eq!(names(&mixer), ["rain", "wind", "master"]);
        assert_eq!(mixer.buses.iter().map(|b| b.volume).collect::<Vec<_>>(), [1.0, 0.0, 1.0]);

        // Nothing changes in a mixer that the editor made.
        assert_eq!(names(&AudioBusConfig::default().repaired()), names(&AudioBusConfig::default()));
        assert_eq!(names(&AudioBusConfig { buses: vec![] }.repaired()), ["master"]);
    }
}

#[cfg(test)]
mod change_tests {
    use super::*;
    use crate::core::pending::world_with_object;

    fn update(asset_id: Option<&str>, volume: Option<f32>) -> AudioUpdate {
        AudioUpdate {
            entity_id: "a".into(), asset_id: asset_id.map(String::from), volume,
            pitch: None, loop_audio: None, spatial: None, max_distance: None, ref_distance: None,
            rolloff_factor: None, autoplay: None, bus: None,
        }
    }

    /// Send `changes` in one frame; `None` removes. Returns the volume that the object has
    /// then, the ones the browser is told, and the old and new one of each step of undo.
    #[allow(clippy::type_complexity)]
    fn send(first: Option<f32>, changes: &[Option<f32>]) -> (Option<f32>, Vec<Option<f32>>, Vec<(Option<f32>, Option<f32>)>) {
        let (mut world, object) = world_with_object("a");
        if let Some(volume) = first {
            world.entity_mut(object).insert((AudioData { volume, ..Default::default() }, AudioEnabled));
        }
        for change in changes {
            let mut pending = world.resource_mut::<PendingCommands>();
            match change {
                Some(volume) => pending.queue_audio_update(update(None, Some(*volume))),
                None => pending.queue_audio_removal(AudioRemoval { entity_id: "a".into() }),
            }
        }
        let volume = |audio: Option<&AudioData>| audio.map(|audio| audio.volume);
        let told = apply_audio_changes(&mut world).iter().map(|(_, audio)| volume(audio.as_ref())).collect();
        let has = volume(world.get::<AudioData>(object));
        assert_eq!(world.get::<AudioEnabled>(object).is_some(), has.is_some());
        let mut steps = Vec::new();
        while let Some(UndoableAction::AudioChange { old_audio, new_audio, .. }) = world.resource_mut::<HistoryStack>().pop_undo() {
            steps.insert(0, (volume(old_audio.as_ref()), volume(new_audio.as_ref())));
        }
        (has, told, steps)
    }

    #[test]
    fn the_last_of_setting_and_removing_a_sound_in_a_frame_counts() {
        let (old, new) = (Some(0.25), Some(0.5));
        assert_eq!(send(old, &[None, new]), (new, vec![None, new], vec![(old, None), (None, new)]));
        assert_eq!(send(old, &[new, None]), (None, vec![new, None], vec![(old, new), (new, None)]));
        // Nothing was there: still a step, as for a second removal in one frame (#10882).
        assert_eq!(send(None, &[None]), (None, vec![None], vec![(None, None)]));
    }

    #[test]
    fn two_changes_of_one_sound_in_a_frame_add_up() {
        let (mut world, object) = world_with_object("a");
        let mut pending = world.resource_mut::<PendingCommands>();
        pending.queue_audio_update(update(Some("step.ogg"), None));
        pending.queue_audio_update(update(None, Some(0.5)));
        apply_audio_changes(&mut world);
        let audio = world.get::<AudioData>(object).unwrap();
        assert_eq!((audio.asset_id.as_deref(), audio.volume), (Some("step.ogg"), 0.5));
    }
}
