//! Audio data component for entity audio.
//!
//! Stores audio configuration on entities. All playback execution happens in JS
//! via the Web Audio API. This component is metadata-only.

use super::pending::audio::AudioBusChange;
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
    /// The edit of the sound: trim, gain, fades and loop (`AudioClipDocument` in
    /// `audioClipDocument.ts`). The engine keeps it as it is, and the browser checks it
    /// when it reads it, so that a damaged edit cannot stop a scene from loading.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clip: Option<serde_json::Value>,
}

impl AudioData {
    /// The clip after an update. An edit belongs to its sound, so another sound starts without one.
    pub fn updated_clip(
        &self,
        asset_id: Option<&String>,
        clip: Option<serde_json::Value>,
    ) -> Option<serde_json::Value> {
        let same_sound = asset_id.is_none() || asset_id == self.asset_id.as_ref();
        clip.or_else(|| self.clip.clone().filter(|_| same_sound))
    }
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
            clip: None,
        }
    }
}

/// Marker component: entity has active audio enabled.
/// Separate from AudioData to allow toggling audio on/off without losing config.
#[derive(Component, Debug, Clone)]
pub struct AudioEnabled;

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
mod clip_tests {
    use super::*;
    use serde_json::json;

    /// A sound as every scene file before the clip editor has it.
    fn old_scene() -> serde_json::Value {
        json!({
            "assetId": "beep", "volume": 0.5, "pitch": 1.0, "loopAudio": false, "spatial": false,
            "maxDistance": 50.0, "refDistance": 1.0, "rolloffFactor": 1.0, "autoplay": false, "bus": "sfx"
        })
    }

    #[test]
    fn a_scene_without_an_edit_is_saved_as_it_was() {
        let audio: AudioData = serde_json::from_value(old_scene()).unwrap();
        assert_eq!(serde_json::to_value(&audio).unwrap(), old_scene());
    }

    #[test]
    fn an_edit_is_saved_and_loaded_and_a_damaged_one_does_not_stop_the_scene() {
        for clip in [json!({ "trimStartSec": 0.123456789012345, "trimEndSec": 1 }), json!("damaged")] {
            let mut scene = old_scene();
            scene["clip"] = clip;
            let audio: AudioData = serde_json::from_str(&scene.to_string()).unwrap();
            assert_eq!(serde_json::to_value(&audio).unwrap(), scene);
        }
    }

    #[test]
    fn an_edit_stays_with_its_sound() {
        let clip = Some(json!({ "gainDb": -6 }));
        let base = AudioData { asset_id: Some("beep".into()), clip: clip.clone(), ..Default::default() };
        // A new volume, or the same sound chosen again.
        assert_eq!(base.updated_clip(None, None), clip);
        assert_eq!(base.updated_clip(Some(&"beep".into()), None), clip);
        // Another sound, alone and with its own edit.
        assert_eq!(base.updated_clip(Some(&"boom".into()), None), None);
        let other = Some(json!({ "gainDb": 3 }));
        assert_eq!(base.updated_clip(Some(&"boom".into()), other.clone()), other);
    }
}
