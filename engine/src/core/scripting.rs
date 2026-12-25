//! Script data component for entity scripting.
//!
//! Stores TypeScript source code on entities. All execution happens in JS.

use std::fmt;

use bevy::prelude::*;
use serde::de::value::MapAccessDeserializer;
use serde::de::{MapAccess, Visitor};
use serde::{Deserialize, Deserializer, Serialize};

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

#[cfg(test)]
mod tests {
    use super::ScriptData;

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
