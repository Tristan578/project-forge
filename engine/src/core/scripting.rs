//! Script data component for entity scripting.
//!
//! Stores TypeScript source code on entities. All execution happens in JS.

use std::fmt;

use bevy::prelude::*;
use serde::de::value::MapAccessDeserializer;
use serde::de::{MapAccess, Visitor};
use serde::{Deserialize, Deserializer, Serialize};

use super::entity_id::EntityId;
use super::history::{HistoryStack, UndoableAction};
use super::pending::ScriptChange;

/// Script data attached to an entity.
#[derive(Component, Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptData {
    pub source: String,
    pub enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub template: Option<String>,
}

/// Read only from an object. A derived `Deserialize` also reads a list of the fields in
/// order, so `["source", true]` would be a script that is on in a form that nothing
/// writes, and that the browser's checks for scripts in a stranger's scene can miss.
impl<'de> Deserialize<'de> for ScriptData {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Fields {
            source: String,
            enabled: bool,
            #[serde(default)]
            template: Option<String>,
        }

        struct ObjectOnly;
        impl<'de> Visitor<'de> for ObjectOnly {
            type Value = Fields;

            fn expecting(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
                formatter.write_str("a script object")
            }

            fn visit_map<A: MapAccess<'de>>(self, map: A) -> Result<Fields, A::Error> {
                Fields::deserialize(MapAccessDeserializer::new(map))
            }
        }

        let Fields { source, enabled, template } = deserializer.deserialize_map(ObjectOnly)?;
        Ok(ScriptData { source, enabled, template })
    }
}

/// Set and remove scripts in the order in which the changes were sent, so that the last one
/// counts (#10748). Each is a step of undo, except a removal where there was no script.
///
/// Returns what to tell the browser, in the same order.
pub fn apply_script_changes(
    changes: Vec<ScriptChange>,
    commands: &mut Commands,
    query: &Query<(Entity, &EntityId, Option<&ScriptData>)>,
    history: &mut HistoryStack,
) -> Vec<(String, Option<ScriptData>)> {
    // What the changes before made of an object: `commands` puts it there after this system.
    let mut changed: std::collections::HashMap<Entity, Option<ScriptData>> = Default::default();
    let mut applied = Vec::new();
    for ScriptChange { entity_id, script } in changes {
        let Some((entity, _, current)) = query.iter().find(|(_, id, _)| id.0 == entity_id) else {
            continue;
        };
        let old_script = changed.get(&entity).cloned().unwrap_or_else(|| current.cloned());
        match &script {
            Some(script) => { commands.entity(entity).insert(script.clone()); }
            None => { commands.entity(entity).remove::<ScriptData>(); }
        }
        if old_script.is_some() || script.is_some() {
            history.push(UndoableAction::ScriptChange {
                entity_id: entity_id.clone(),
                old_script,
                new_script: script.clone(),
            });
        }
        changed.insert(entity, script.clone());
        applied.push((entity_id, script));
    }
    applied
}

#[cfg(test)]
mod tests {
    use bevy::prelude::*;

    use super::{apply_script_changes, ScriptData};
    use crate::core::entity_id::EntityId;
    use crate::core::history::{HistoryStack, UndoableAction};
    use crate::core::pending::ScriptChange;

    fn script(source: &str) -> ScriptData {
        ScriptData { source: source.into(), enabled: true, template: None }
    }

    /// Send `changes` for one object in one frame. Returns the sources: what the object has
    /// then, what the browser is told, and the old and new one of each step of undo.
    #[allow(clippy::type_complexity)]
    fn send(first: Option<&str>, changes: &[Option<&str>]) -> (Option<String>, Vec<Option<String>>, Vec<(Option<String>, Option<String>)>) {
        #[derive(Resource)]
        struct Sent(Vec<ScriptChange>);
        #[derive(Resource, Default)]
        struct Told(Vec<(String, Option<ScriptData>)>);
        fn system(
            mut sent: ResMut<Sent>,
            mut told: ResMut<Told>,
            mut commands: Commands,
            query: Query<(Entity, &EntityId, Option<&ScriptData>)>,
            mut history: ResMut<HistoryStack>,
        ) {
            told.0 = apply_script_changes(std::mem::take(&mut sent.0), &mut commands, &query, &mut history);
        }

        let mut app = App::new();
        app.init_resource::<Told>().init_resource::<HistoryStack>().add_systems(Update, system);
        app.insert_resource(Sent(changes.iter()
            .map(|change| ScriptChange { entity_id: "a".into(), script: change.map(script) })
            .collect()));
        let entity = app.world_mut().spawn(EntityId("a".into())).id();
        if let Some(first) = first {
            app.world_mut().entity_mut(entity).insert(script(first));
        }
        app.update();

        let source = |script: Option<&ScriptData>| script.map(|script| script.source.clone());
        let world = app.world_mut();
        let has = source(world.entity(entity).get::<ScriptData>());
        let told = world.resource::<Told>().0.iter().map(|(_, script)| source(script.as_ref())).collect();
        let mut steps = Vec::new();
        while let Some(action) = world.resource_mut::<HistoryStack>().pop_undo() {
            let UndoableAction::ScriptChange { old_script, new_script, .. } = action else { panic!("not a script change") };
            steps.insert(0, (source(old_script.as_ref()), source(new_script.as_ref())));
        }
        (has, told, steps)
    }

    #[test]
    fn the_last_change_in_a_frame_counts() {
        let some = |source: &str| Some(source.to_string());
        assert_eq!(
            send(Some("old"), &[None, Some("new")]),
            (some("new"), vec![None, some("new")], vec![(some("old"), None), (None, some("new"))]),
        );
        assert_eq!(
            send(Some("old"), &[Some("new"), None]),
            (None, vec![some("new"), None], vec![(some("old"), some("new")), (some("new"), None)]),
        );
    }

    #[test]
    fn removing_where_there_is_no_script_is_no_step_of_undo() {
        assert_eq!(send(None, &[None]), (None, vec![None], vec![]));
    }

    #[test]
    fn reads_and_writes_an_object() {
        let full = r#"{"source":"a()","enabled":true,"template":"jump"}"#;
        let script: ScriptData = serde_json::from_str(full).expect("an object must load");
        assert_eq!(serde_json::to_string(&script).unwrap(), full);

        // No template, and one that is null, both read as none, which is not written.
        for json in [
            r#"{"source":"a()","enabled":false}"#,
            r#"{"source":"a()","enabled":false,"template":null,"unknown":[1]}"#,
        ] {
            let script: ScriptData = serde_json::from_str(json).expect("a template is optional");
            assert_eq!(serde_json::to_string(&script).unwrap(), r#"{"source":"a()","enabled":false}"#);
        }
    }

    #[test]
    fn refuses_a_list_of_its_fields_and_a_missing_field() {
        for json in [
            r#"["a()",true]"#,
            r#"["a()",true,null]"#,
            r#"{"source":"a()"}"#,
            r#"{"enabled":true}"#,
        ] {
            assert!(serde_json::from_str::<ScriptData>(json).is_err(), "{json} must be refused");
            let value: serde_json::Value = serde_json::from_str(json).unwrap();
            assert!(serde_json::from_value::<ScriptData>(value).is_err(), "{json} must be refused as a value");
        }
    }
}
