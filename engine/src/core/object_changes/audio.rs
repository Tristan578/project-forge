use bevy::prelude::*;

use super::{Applied, ApplyToObject};
use crate::core::audio::{AudioData, AudioEnabled};
use crate::core::component_resync::ComponentResync;
use crate::core::history::UndoableAction;

/// The values of a sound that change. An absent one keeps its value.
#[derive(Debug, Clone, Default)]
pub struct AudioPatch {
    pub asset_id: Option<String>,
    pub volume: Option<f32>,
    pub pitch: Option<f32>,
    pub loop_audio: Option<bool>,
    pub spatial: Option<bool>,
    pub max_distance: Option<f32>,
    pub ref_distance: Option<f32>,
    pub rolloff_factor: Option<f32>,
    pub autoplay: Option<bool>,
    pub bus: Option<String>,
}

impl AudioPatch {
    fn apply_to(self, base: AudioData) -> AudioData {
        AudioData {
            asset_id: self.asset_id.or(base.asset_id),
            volume: self.volume.unwrap_or(base.volume),
            pitch: self.pitch.unwrap_or(base.pitch),
            loop_audio: self.loop_audio.unwrap_or(base.loop_audio),
            spatial: self.spatial.unwrap_or(base.spatial),
            max_distance: self.max_distance.unwrap_or(base.max_distance),
            ref_distance: self.ref_distance.unwrap_or(base.ref_distance),
            rolloff_factor: self.rolloff_factor.unwrap_or(base.rolloff_factor),
            autoplay: self.autoplay.unwrap_or(base.autoplay),
            bus: self.bus.unwrap_or(base.bus),
        }
    }
}

#[derive(Debug, Clone)]
pub enum AudioChange {
    Set(AudioPatch),
    Remove,
}

impl ApplyToObject for AudioChange {
    fn apply_to(self, entity_id: &str, object: &mut EntityWorldMut) -> Option<Applied> {
        let old_audio = object.get::<AudioData>().cloned();
        let new_audio = match self {
            Self::Set(patch) => {
                let audio = patch.apply_to(old_audio.clone().unwrap_or_default());
                object.insert((audio.clone(), AudioEnabled));
                Some(audio)
            }
            Self::Remove => {
                object.remove::<(AudioData, AudioEnabled)>();
                None
            }
        };
        let undo = (old_audio.is_some() || new_audio.is_some()).then(|| UndoableAction::AudioChange {
            entity_id: entity_id.into(),
            old_audio,
            new_audio: new_audio.clone(),
        });
        Some(Applied { undo, report: ComponentResync::Audio { entity_id: entity_id.into(), data: new_audio } })
    }

    #[cfg(test)]
    fn samples() -> super::tests::Samples {
        use serde_json::json;
        super::tests::Samples {
            set: vec![
                ("set_audio", json!({ "assetId": "bell", "volume": 0.25 })),
                ("set_audio", json!({ "pitch": 2.0 })),
            ],
            remove: ("remove_audio", json!({})),
            state: |object| object.get::<AudioData>().map(|audio| format!("{audio:?}")),
        }
    }
}
