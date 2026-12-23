//! What is done to a model file before it is parsed as glTF.

use std::borrow::Cow;

use super::image_inspect::{refuse, Refusal};

/// Objects and lists in the JSON. An empty one takes 3 bytes in the file, and several
/// hundred in memory.
pub const MAX_JSON_OBJECTS: usize = 1 << 19;
/// Everything in the JSON: objects, lists, numbers and texts.
pub const MAX_JSON_VALUES: usize = 1 << 22;
/// Refuse JSON that is small as text and huge once it is parsed. Nothing is stored here.
pub fn check_json_size(json: &[u8]) -> Result<(), Refusal> {
    let (mut objects, mut values, mut in_text) = (0, 0, false);
    let mut bytes = json.iter();
    while let Some(byte) = bytes.next() {
        match byte {
            b'"' => in_text = !in_text,
            // Skip what is escaped: it can be a quotation mark.
            b'\\' if in_text => drop(bytes.next()),
            _ if in_text => {}
            b'{' | b'[' => {
                objects += 1;
                values += 1;
            }
            b',' => values += 1,
            _ => {}
        }
        if objects > MAX_JSON_OBJECTS || values > MAX_JSON_VALUES {
            return refuse(
                "too_many_parts",
                "the model has too many separate parts. Join meshes, remove animations, or split it into several models",
            );
        }
    }
    Ok(())
}

/// Bevy knows a JPEG only as `image/jpeg`, but some tools write `image/jpg`.
///
/// Call this before `inspect`, and load what it returns.
pub fn with_known_image_types(bytes: Vec<u8>) -> Vec<u8> {
    let json = match bytes.starts_with(b"glTF") {
        true => match gltf::Glb::from_slice(&bytes) {
            Ok(glb) => glb.json,
            Err(_) => return bytes,
        },
        false => Cow::Borrowed(&bytes[..]),
    };
    let mut fixed = Vec::new();
    let mut copied = 0;
    for at in 0..json.len() {
        let after_slash = match &json[at..] {
            [b'/', ..] if json[..at].ends_with(b"\"image\\") => true,
            [b'/', ..] => json[..at].ends_with(b"\"image") || json[..at].ends_with(b"data:image"),
            _ => false,
        };
        let rest = &json[at + 1..];
        let ends = matches!(rest.get(3), Some(b'"' | b';' | b','));
        if after_slash && ends && rest[..3].eq_ignore_ascii_case(b"jpg") {
            fixed.extend_from_slice(&json[copied..=at]);
            fixed.extend_from_slice(b"jpeg");
            copied = at + 4;
        }
    }
    if copied == 0 {
        return bytes;
    }
    fixed.extend_from_slice(&json[copied..]);
    if !bytes.starts_with(b"glTF") {
        return fixed;
    }
    let after_json = &bytes[20 + json.len()..];
    fixed.resize(fixed.len().next_multiple_of(4), b' ');
    let total = (20 + fixed.len() + after_json.len()) as u32;
    [&bytes[..8], &total.to_le_bytes(), &(fixed.len() as u32).to_le_bytes(), b"JSON", &fixed, after_json].concat()
}

/// Whether the model has cameras. `load_model` leaves them out.
pub fn has_cameras(bytes: &[u8]) -> bool {
    #[derive(serde::Deserialize)]
    struct Cameras {
        #[serde(default)]
        cameras: Vec<serde::de::IgnoredAny>,
    }
    let json = gltf::Glb::from_slice(bytes).map_or(Cow::Borrowed(bytes), |glb| glb.json);
    serde_json::from_slice::<Cameras>(&json).is_ok_and(|model| !model.cameras.is_empty())
}
