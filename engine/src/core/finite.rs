//! Numbers too large for `f32`, in the 2D components.
//!
//! JSON has no infinity. A number such as `1e39` narrows to infinity on load, the
//! next save writes `null`, and then the whole scene is refused. So, as for
//! `MaterialData::attenuation_distance` (#10267), the loader replaces such a number
//! with a usable one, and commands refuse it.

use serde::{Deserialize, Deserializer};
use std::cell::Cell;

/// A scene can hold millions of such numbers, and each warning is a line in the console.
const MAX_WARNINGS_PER_LOAD: u32 = 20;

thread_local! {
    static WARNINGS: Cell<u32> = const { Cell::new(0) };
}

/// Call before a scene is parsed: each load may warn again.
pub fn start_load() {
    WARNINGS.set(0);
}

fn warn(count: usize, fallback: f32) {
    let given = WARNINGS.get() + 1;
    if given > MAX_WARNINGS_PER_LOAD {
        return;
    }
    WARNINGS.set(given);
    tracing::warn!("{count} number(s) in one field are too large; loading them as {fallback}");
    if given == MAX_WARNINGS_PER_LOAD {
        tracing::warn!("More numbers may be too large. They are replaced without a warning.");
    }
}

/// Replace what is not finite, with one warning for the whole of `values`.
fn replace(values: &mut [f32], fallback: f32) {
    let mut count = 0;
    for value in values.iter_mut().filter(|value| !value.is_finite()) {
        *value = fallback;
        count += 1;
    }
    if count > 0 {
        warn(count, fallback);
    }
}

fn or(mut value: f32, fallback: f32) -> f32 {
    replace(std::slice::from_mut(&mut value), fallback);
    value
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
    let mut list = Vec::<f32>::deserialize(d)?;
    replace(&mut list, DEFAULT_FRAME_SECONDS);
    Ok(list)
}

pub fn pair_or_zero<'de, D: Deserializer<'de>>(d: D) -> Result<[f32; 2], D::Error> {
    let mut pair = <[f32; 2]>::deserialize(d)?;
    replace(&mut pair, 0.0);
    Ok(pair)
}

pub fn color_or_one<'de, D: Deserializer<'de>>(d: D) -> Result<[f32; 4], D::Error> {
    let mut color = <[f32; 4]>::deserialize(d)?;
    replace(&mut color, 1.0);
    Ok(color)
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_list_warns_once_and_a_load_stops_warning() {
        start_load();
        let mut list = [f32::INFINITY, 1.0, f32::NAN];
        replace(&mut list, 0.5);
        assert_eq!(list, [0.5, 1.0, 0.5]);
        assert_eq!(WARNINGS.get(), 1);
        replace(&mut [1.0, 2.0], 0.5);
        assert_eq!(WARNINGS.get(), 1, "nothing was replaced");

        for _ in 0..1000 {
            assert_eq!(or(f32::INFINITY, 0.5), 0.5);
        }
        assert_eq!(WARNINGS.get(), MAX_WARNINGS_PER_LOAD);

        // Refused, but it is a load all the same.
        assert!(crate::core::scene_file::parse_scene_file("{}").is_err());
        assert_eq!(WARNINGS.get(), 0, "the next load may warn again");
    }
}
