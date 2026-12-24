//! Changing some fields of a component or resource, and keeping the others.
//!
//! The browser sends only the fields that the author or the assistant changed. What the
//! others are is known here, from the object itself. The browser cannot complete a change:
//! it has a copy of the selected object only, and that copy can be a frame old (#10661).

use serde::{Serialize, de::DeserializeOwned};
use serde_json::{Map, Value};

/// The changed fields, in the names and shapes of the wire.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct PartialChange(pub Map<String, Value>);

impl PartialChange {
    /// `current` with the changed fields applied.
    ///
    /// `template` says what an optional group is completed from while it is off: turning
    /// on the depth of field with only a focal distance needs the other values from
    /// somewhere. Unknown fields are ignored, as everywhere on the wire.
    pub fn apply_to<T: Serialize + DeserializeOwned>(&self, current: &T, template: &T) -> Result<T, String> {
        let mut value = serde_json::to_value(current).map_err(|e| e.to_string())?;
        let template = serde_json::to_value(template).map_err(|e| e.to_string())?;
        merge(&mut value, &self.0, &template);
        serde_json::from_value(value).map_err(|e| e.to_string())
    }
}

fn merge(target: &mut Value, change: &Map<String, Value>, template: &Value) {
    let Value::Object(fields) = target else { return };
    for (key, new) in change {
        let group_template = template.get(key).unwrap_or(&Value::Null);
        match new {
            // A tagged value, such as `{ "type": "burst", "count": 10 }`, is one value:
            // the fields of another variant must not stay in it.
            Value::Object(inner) if !inner.contains_key("type") => {
                let current = fields.entry(key.clone()).or_insert(Value::Null);
                if !current.is_object() {
                    *current = group_template.clone();
                }
                if current.is_object() {
                    merge(current, inner, group_template);
                } else {
                    *current = new.clone();
                }
            }
            _ => {
                fields.insert(key.clone(), new.clone());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::particles::{ParticleData, ParticlePreset, SpawnerMode};
    use crate::core::post_processing::PostProcessingSettings;
    use serde_json::json;

    fn change(value: Value) -> PartialChange {
        let Value::Object(fields) = value else { panic!("a change is an object") };
        PartialChange(fields)
    }

    #[test]
    fn keeps_every_field_that_the_change_does_not_name() {
        let fire = ParticleData::from_preset(&ParticlePreset::Fire);
        let after = change(json!({ "maxParticles": 500 })).apply_to(&fire, &ParticleData::default()).unwrap();
        assert_eq!(after.max_particles, 500);
        let mut expected = serde_json::to_value(&fire).unwrap();
        expected["maxParticles"] = json!(500);
        assert_eq!(serde_json::to_value(&after).unwrap(), expected);
    }

    #[test]
    fn replaces_a_tagged_value_as_a_whole() {
        let after = change(json!({ "spawnerMode": { "type": "burst", "count": 7 } }))
            .apply_to(&ParticleData::default(), &ParticleData::default())
            .unwrap();
        assert_eq!(after.spawner_mode, SpawnerMode::Burst { count: 7 });
    }

    #[test]
    fn changes_one_value_deep_inside_a_group() {
        let defaults = PostProcessingSettings::default();
        let after = change(json!({ "colorGrading": { "global": { "exposure": 2.0 } }, "bloom": { "enabled": true } }))
            .apply_to(&defaults, &defaults)
            .unwrap();
        assert_eq!(after.color_grading.global.exposure, 2.0);
        assert_eq!(after.color_grading.global.post_saturation, 1.0);
        assert!(after.bloom.enabled);
        assert_eq!(after.bloom.intensity, defaults.bloom.intensity);
    }

    #[test]
    fn turns_a_group_on_from_the_template_and_off_with_null() {
        let off = PostProcessingSettings::default();
        let template = PostProcessingSettings::all_effects();
        let on = change(json!({ "depthOfField": { "focalDistance": 3.0 }, "ssao": {} })).apply_to(&off, &template).unwrap();
        let depth = on.depth_of_field.as_ref().expect("depth of field is on");
        assert_eq!((depth.focal_distance, depth.aperture_f_stops), (3.0, 5.6));
        assert!(on.ssao.is_some());

        let after = change(json!({ "depthOfField": null, "motionBlur": null })).apply_to(&on, &template).unwrap();
        assert!(after.depth_of_field.is_none());
        assert!(after.motion_blur.is_none());
        assert!(after.ssao.is_some(), "what the change does not name stays on");
    }

    #[test]
    fn refuses_a_value_of_the_wrong_type() {
        let defaults = ParticleData::default();
        let error = change(json!({ "maxParticles": "many" })).apply_to(&defaults, &defaults).unwrap_err();
        assert!(error.contains("invalid type"), "{error}");
    }
}
