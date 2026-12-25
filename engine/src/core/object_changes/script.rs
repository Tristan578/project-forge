use bevy::prelude::*;

use super::{Applied, ApplyToObject};
use crate::core::component_resync::ComponentResync;
use crate::core::history::UndoableAction;
use crate::core::scripting::ScriptData;

/// `None` removes the script (#10748).
#[derive(Debug, Clone)]
pub struct ScriptChange(pub Option<ScriptData>);

impl ApplyToObject for ScriptChange {
    fn apply_to(self, entity_id: &str, object: &mut EntityWorldMut) -> Option<Applied> {
        let Self(script) = self;
        let old_script = object.take::<ScriptData>();
        if let Some(script) = &script {
            object.insert(script.clone());
        }
        // Removing where there was none is no step of undo.
        let undo = (old_script.is_some() || script.is_some()).then(|| UndoableAction::ScriptChange {
            entity_id: entity_id.into(),
            old_script,
            new_script: script.clone(),
        });
        Some(Applied { undo, report: ComponentResync::Script { entity_id: entity_id.into(), data: script } })
    }

    #[cfg(test)]
    fn samples() -> super::tests::Samples {
        use serde_json::json;
        super::tests::Samples {
            set: vec![
                ("set_script", json!({ "source": "one()" })),
                ("set_script", json!({ "source": "two()", "enabled": false })),
            ],
            remove: ("remove_script", json!({})),
            state: |object| object.get::<ScriptData>().map(|script| format!("{script:?}")),
        }
    }
}
