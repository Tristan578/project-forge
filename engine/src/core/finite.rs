//! Numbers too large for `f32`, in the 2D components.
//!
//! JSON has no infinity. A number such as `1e39` narrows to infinity on load, the
//! next save writes `null`, and then the whole scene is refused. So, as for
//! `MaterialData::attenuation_distance` (#10267), the loader replaces such a number
//! with a usable one, and commands refuse it.

use serde::{Deserialize, Deserializer};

fn or(value: f32, fallback: f32) -> f32 {
    if value.is_finite() {
        return value;
    }
    tracing::warn!("A number in the scene is too large; loading it as {fallback}");
    fallback
}

pub fn or_zero<'de, D: Deserializer<'de>>(d: D) -> Result<f32, D::Error> {
    Ok(or(f32::deserialize(d)?, 0.0))
}

pub fn or_one<'de, D: Deserializer<'de>>(d: D) -> Result<f32, D::Error> {
    Ok(or(f32::deserialize(d)?, 1.0))
}

/// How long a frame lasts when nothing usable is given, in seconds.
pub const DEFAULT_FRAME_SECONDS: f32 = 0.1;

pub fn frame_seconds<'de, D: Deserializer<'de>>(d: D) -> Result<f32, D::Error> {
    Ok(or(f32::deserialize(d)?, DEFAULT_FRAME_SECONDS))
}

pub fn frame_seconds_list<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<f32>, D::Error> {
    let list = Vec::<f32>::deserialize(d)?;
    Ok(list.into_iter().map(|value| or(value, DEFAULT_FRAME_SECONDS)).collect())
}

pub fn pair_or_zero<'de, D: Deserializer<'de>>(d: D) -> Result<[f32; 2], D::Error> {
    Ok(<[f32; 2]>::deserialize(d)?.map(|value| or(value, 0.0)))
}

pub fn color_or_one<'de, D: Deserializer<'de>>(d: D) -> Result<[f32; 4], D::Error> {
    Ok(<[f32; 4]>::deserialize(d)?.map(|value| or(value, 1.0)))
}

/// An unusable size reads as "the size of the image".
pub fn size_or_none<'de, D: Deserializer<'de>>(d: D) -> Result<Option<[f32; 2]>, D::Error> {
    let size = Option::<[f32; 2]>::deserialize(d)?;
    Ok(size.filter(|[x, y]| x.is_finite() && y.is_finite()))
}

/// Refuse a command that holds a number `f32` cannot. `dispatch` has already bounded
/// how deeply `payload` nests.
pub fn check_command(payload: &serde_json::Value) -> Result<(), String> {
    match payload {
        serde_json::Value::Number(number) => match number.as_f64() {
            Some(value) if (value as f32).is_finite() => Ok(()),
            _ => Err(format!("{number} is too large")),
        },
        serde_json::Value::Array(items) => items.iter().try_for_each(check_command),
        serde_json::Value::Object(fields) => fields
            .iter()
            .try_for_each(|(key, value)| check_command(value).map_err(|e| format!("{key}: {e}"))),
        _ => Ok(()),
    }
}
