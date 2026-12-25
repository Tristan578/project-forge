use bevy::prelude::*;

use super::{Applied, ApplyToObject};
use crate::core::component_resync::ComponentResync;
use crate::core::game_components::{build_game_component, GameComponents};
use crate::core::history::UndoableAction;

#[derive(Debug, Clone)]
pub enum GameComponentChange {
    /// Replaces one of the same type.
    Add { component_type: String, properties_json: String },
    /// As `Add`, but only for an object that has game components.
    Update { component_type: String, properties_json: String },
    Remove { component_name: String },
}

impl ApplyToObject for GameComponentChange {
    fn apply_to(self, entity_id: &str, object: &mut EntityWorldMut) -> Option<Applied> {
        // Published games bring their components with the scene, and cannot change them.
        if cfg!(feature = "runtime") {
            return None;
        }
        let old_components = object.get::<GameComponents>().cloned();
        let mut components = match (&old_components, &self) {
            (Some(components), _) => components.clone(),
            (None, Self::Add { .. }) => GameComponents::default(),
            (None, _) => return None,
        };
        match self {
            Self::Add { component_type, properties_json } | Self::Update { component_type, properties_json } => {
                match build_game_component(&component_type, &properties_json) {
                    Ok(component) => components.add(component),
                    Err(error) => {
                        tracing::warn!("A game component was not given to {entity_id}: {error}");
                        return None;
                    }
                }
            }
            Self::Remove { component_name } => {
                components.remove(&component_name);
            }
        }
        object.insert(components.clone());
        Some(Applied {
            report: ComponentResync::GameComponents {
                entity_id: entity_id.into(),
                components: components.components.clone(),
            },
            undo: Some(UndoableAction::GameComponentChange {
                entity_id: entity_id.into(),
                old_components,
                new_components: Some(components),
            }),
        })
    }

    #[cfg(test)]
    fn samples() -> super::tests::Samples {
        use serde_json::json;
        super::tests::Samples {
            set: vec![
                ("add_game_component", json!({ "componentType": "health", "properties": { "maxHp": 50 } })),
                ("update_game_component", json!({ "componentType": "health", "properties": { "maxHp": 80 } })),
                ("add_game_component", json!({ "componentType": "character_controller" })),
            ],
            remove: ("remove_game_component", json!({ "componentName": "health" })),
            state: |object| {
                let components = &object.get::<GameComponents>()?.components;
                (!components.is_empty()).then(|| format!("{components:?}"))
            },
        }
    }
}
