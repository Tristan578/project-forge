use bevy::prelude::*;

use super::{Applied, ApplyToObject};
use crate::core::component_resync::ComponentResync;
use crate::core::history::UndoableAction;
use crate::core::particles::{ParticleChange, ParticleData, ParticleEnabled};

#[derive(Debug, Clone)]
pub enum ParticleEffectChange {
    /// A preset, or single values.
    Set(ParticleChange),
    /// On or off. The effect keeps its values.
    Switch(bool),
    Remove,
}

impl ApplyToObject for ParticleEffectChange {
    fn apply_to(self, entity_id: &str, object: &mut EntityWorldMut) -> Option<Applied> {
        let old_particle = object.get::<ParticleData>().cloned();
        let played = object.contains::<ParticleEnabled>();
        let is_switch = matches!(self, Self::Switch(_));
        let (new_particle, plays) = match self {
            Self::Set(change) => {
                let data = match change.apply_to(old_particle.as_ref()) {
                    Ok(data) => data,
                    // The command checked the types already.
                    Err(error) => {
                        tracing::warn!("set_particle was not applied to {entity_id}: {error}");
                        return None;
                    }
                };
                // A preset and a new effect play; a change of values leaves a stopped one stopped.
                let plays = played || old_particle.is_none() || matches!(change, ParticleChange::Preset(_));
                (Some(data), plays)
            }
            Self::Switch(true) => (Some(old_particle.clone().unwrap_or_default()), true),
            Self::Switch(false) => (old_particle.clone(), false),
            Self::Remove => (None, false),
        };
        match &new_particle {
            // Switching leaves the values alone, so that nothing takes them for changed.
            Some(_) if is_switch && old_particle.is_some() => {}
            Some(data) => { object.insert(data.clone()); }
            None => { object.remove::<ParticleData>(); }
        }
        if plays && !played {
            object.insert(ParticleEnabled);
        } else if !plays {
            object.remove::<ParticleEnabled>();
        }
        let undo = (!is_switch && (old_particle.is_some() || new_particle.is_some())).then(|| UndoableAction::ParticleChange {
            entity_id: entity_id.into(),
            old_particle,
            new_particle: new_particle.clone(),
        });
        Some(Applied {
            undo,
            report: ComponentResync::Particle { entity_id: entity_id.into(), data: new_particle, enabled: plays },
        })
    }

    #[cfg(test)]
    fn samples() -> super::tests::Samples {
        use serde_json::json;
        super::tests::Samples {
            set: vec![
                ("set_particle_preset", json!({ "preset": "fire" })),
                ("set_particle", json!({ "maxParticles": 500 })),
                ("toggle_particle", json!({ "enabled": false })),
            ],
            remove: ("remove_particle", json!({})),
            state: |object| {
                let plays = object.contains::<ParticleEnabled>();
                object.get::<ParticleData>().map(|data| format!("{data:?}, plays: {plays}"))
            },
        }
    }
}
