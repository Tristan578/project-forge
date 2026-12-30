//! Asset management system for tracking imported models and textures.
//!
//! Provides `AssetRef`, `AssetRegistry`, and related types for tracking
//! imported glTF models and texture images. Pure Rust, no browser deps.

use bevy::prelude::*;
use bevy::gltf::Gltf;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

use super::asset_import_guard::texture_slot_holds_colour;
use super::material::MaterialData;
use super::gltf_inspect::size_of_images;
use super::image_inspect::Size;

/// Unique reference linking an entity to an imported asset.
#[derive(Component, Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetRef {
    pub asset_id: String,
    pub asset_name: String,
    pub asset_type: AssetKind,
}

/// The kind of asset.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum AssetKind {
    GltfModel,
    Texture,
    Audio,
}

/// Resource tracking all known assets in the current session.
#[derive(Resource, Default, Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetRegistry {
    pub assets: HashMap<String, AssetMetadata>,
}

/// Metadata for an imported asset.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetMetadata {
    pub id: String,
    pub name: String,
    pub kind: AssetKind,
    pub file_size: u64,
    pub source: AssetSource,
}

/// How the asset was obtained.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", tag = "type")]
pub enum AssetSource {
    Upload { filename: String },
    Url { url: String },
    Generated { provider: String, prompt: String },
}

/// Wrapper component storing a Handle<Gltf> on an entity.
/// In Bevy 0.16, Handle<T> no longer implements Component directly.
#[derive(Component, Clone, Debug)]
pub struct GltfSourceHandle(pub Handle<Gltf>);

/// Marker component indicating that a glTF scene has been spawned for this entity.
/// Used to prevent re-spawning on subsequent frames while waiting for asset load.
#[derive(Component)]
pub struct GltfSceneSpawned;

/// Marker for a glTF entity whose bytes are not here yet, or failed to load.
/// `restore_asset` removes it
/// when they arrive, so an entity is never given up on.
#[derive(Component)]
pub struct GltfBytesMissing;

/// Preserve a valid caller-supplied asset UUID so JS can correlate retries and
/// re-imports. Legacy, blank, and malformed ids retain the generated fallback.
/// UUID-only acceptance also prevents untrusted ids from becoming paths in the
/// in-memory glTF asset source.
pub(crate) fn resolve_import_asset_id(requested: Option<&str>) -> String {
    requested
        .and_then(|id| uuid::Uuid::parse_str(id).ok())
        .unwrap_or_else(uuid::Uuid::new_v4)
        .to_string()
}

/// Resource mapping asset IDs to loaded GPU texture handles.
/// Populated by apply_texture_load in bridge, consumed by sync_material_data in core.
#[derive(Resource, Default)]
pub struct TextureHandleMap(pub HashMap<String, Handle<Image>>);

impl TextureHandleMap {
    /// Put the texture `asset_id` into `slot` of `material`. `Err` says why not, for the author.
    pub fn assign(
        &self, images: &Assets<Image>, asset_id: &str, slot: &str, material: &mut MaterialData,
    ) -> Result<(), String> {
        let target = material.texture_mut(slot).ok_or_else(|| format!("there is no texture slot named \"{slot}\""))?;
        let image = self.0.get(asset_id).and_then(|handle| images.get(handle));
        let Some(image) = image else {
            return Err("its file is not loaded".to_string());
        };
        // Decided when the file was decoded, and it cannot be changed without the file.
        let holds_colour = image.texture_descriptor.format.is_srgb();
        if holds_colour != texture_slot_holds_colour(slot) {
            let (is, needs) = if holds_colour { ("colours", "numbers") } else { ("numbers", "colours") };
            return Err(format!("it was loaded as an image of {is}, and this slot needs one of {needs}. Upload the file here instead"));
        }
        *target = Some(asset_id.to_string());
        Ok(())
    }
}

/// The files of models, in the memory that the "memory" asset source reads.
#[derive(Resource, Default)]
pub struct GltfMemoryDir {
    dir: bevy::asset::io::memory::Dir,
    /// Where the file of each asset id is.
    paths: HashMap<String, String>,
    /// What the images of each file take, by its path.
    sizes: HashMap<String, Size>,
    stored: u64,
}

impl GltfMemoryDir {
    /// `dir` is shared with the reader of the asset source.
    pub fn new(dir: bevy::asset::io::memory::Dir) -> Self {
        Self { dir, ..Default::default() }
    }

    #[cfg(test)]
    pub fn dir(&self) -> &bevy::asset::io::memory::Dir {
        &self.dir
    }

    /// The path of a stored model, if its bytes are here.
    pub fn stored_model(&self, asset_id: &str) -> Option<&str> {
        self.paths.get(asset_id).map(String::as_str)
    }

    /// What the images of the model at `path` take.
    pub fn size_of(&self, path: &str) -> Option<Size> {
        self.sizes.get(path).copied()
    }

    /// Forget every model.
    pub fn clear(&mut self) {
        self.sizes.clear();
        for (_, path) in self.paths.drain() {
            self.dir.remove_asset(std::path::Path::new(&path));
        }
    }

    /// Store a model that has passed `inspect_gltf_bytes`, and return its path.
    ///
    /// Other bytes under the same id get another path. Bevy would answer with the model it
    /// has loaded from the old one, which can be of another project. The same bytes under
    /// another id get the same path, so that Bevy decodes a file once (#10682).
    pub fn store(&mut self, asset_id: &str, bytes: Vec<u8>) -> String {
        let holds = |path: &&String| self.dir.get_asset(std::path::Path::new(path)).is_some_and(|stored| stored.value() == bytes);
        let same = self.paths.get(asset_id).into_iter().chain(self.paths.values()).find(holds).cloned();
        let old = self.paths.remove(asset_id);
        if let Some(old) = old.filter(|old| same.as_ref() != Some(old) && !self.paths.values().any(|path| path == old)) {
            self.dir.remove_asset(std::path::Path::new(&old));
        }
        if let Some(path) = same {
            self.paths.insert(asset_id.to_string(), path.clone());
            return path;
        }
        self.stored += 1;
        // The extension tells Bevy how to parse the file.
        let extension = if bytes.starts_with(b"glTF") { "glb" } else { "gltf" };
        let path = format!("{asset_id}-{}.{extension}", self.stored);
        // Too much for any scene if it cannot be read, which `inspect_gltf_bytes` has ruled out.
        let unknown = Size { pixels: u64::MAX, scanned: 0, time: u64::MAX };
        self.sizes.insert(path.clone(), size_of_images(&bytes).unwrap_or(unknown));
        self.dir.insert_asset(std::path::Path::new(&path), bytes);
        self.paths.insert(asset_id.to_string(), path.clone());
        path
    }
}

/// Load the model at `path` in [`GltfMemoryDir`]. Every model must be loaded here.
pub fn load_model(asset_server: &AssetServer, path: &str) -> Handle<Gltf> {
    asset_server
        .load_builder()
        .with_settings(|settings: &mut bevy::gltf::GltfLoaderSettings| {
            // One in a model would be a second active camera beside the editor's, and could
            // take over the view.
            settings.load_cameras = false;
            // The images only. Otherwise each stays in memory after the GPU has it.
            settings.load_materials = bevy::asset::RenderAssetUsages::RENDER_WORLD;
        })
        .load(format!("memory://{path}"))
}

/// Return the decoded byte length of a padded standard-base64 payload without
/// allocating the decoded bytes. Accepts either raw base64 or a data URL.
pub fn decoded_base64_size(data: &str) -> Option<u64> {
    fn sextet(byte: u8) -> Option<u8> {
        match byte {
            b'A'..=b'Z' => Some(byte - b'A'),
            b'a'..=b'z' => Some(byte - b'a' + 26),
            b'0'..=b'9' => Some(byte - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }

    let payload = data.split_once(',').map_or(data, |(_, payload)| payload);
    let bytes = payload.as_bytes();
    if bytes.len() % 4 != 0 {
        return None;
    }

    let padding = bytes.iter().rev().take_while(|&&byte| byte == b'=').count();
    if padding > 2 {
        return None;
    }
    let content_len = bytes.len().saturating_sub(padding);
    if !bytes[..content_len].iter().all(|&byte| sextet(byte).is_some())
        || bytes[content_len..].iter().any(|&byte| byte != b'=')
    {
        return None;
    }
    if (padding == 2 && sextet(bytes[content_len - 1])? & 0x0f != 0)
        || (padding == 1 && sextet(bytes[content_len - 1])? & 0x03 != 0)
    {
        return None;
    }

    let decoded_len = bytes
        .len()
        .checked_div(4)?
        .checked_mul(3)?
        .checked_sub(padding)?;
    u64::try_from(decoded_len).ok()
}

#[cfg(test)]
mod tests {
    use super::decoded_base64_size;

    #[test]
    fn decoded_base64_size_reports_payload_bytes() {
        assert_eq!(decoded_base64_size("AQIDBA=="), Some(4));
        assert_eq!(
            decoded_base64_size("data:audio/wav;base64,AQIDBA=="),
            Some(4)
        );
        assert_eq!(decoded_base64_size("AQI="), Some(2));
        assert_eq!(decoded_base64_size(""), Some(0));
    }

    #[test]
    fn decoded_base64_size_rejects_invalid_payloads() {
        assert_eq!(decoded_base64_size("not base64"), None);
        assert_eq!(decoded_base64_size("data:audio/wav;base64,%%%"), None);
        assert_eq!(decoded_base64_size("A===-"), None);
        assert_eq!(decoded_base64_size("AB=="), None);
    }

    #[test]
    fn import_asset_id_preserves_valid_uuid_and_rejects_unsafe_fallbacks() {
        let id = "4ec30cf9-d98f-4e67-86d9-470a6cdbbe09";
        assert_eq!(super::resolve_import_asset_id(Some(id)), id);

        for requested in [None, Some(""), Some("../not-an-asset-id")] {
            let resolved = super::resolve_import_asset_id(requested);
            assert!(uuid::Uuid::parse_str(&resolved).is_ok());
            assert_ne!(Some(resolved.as_str()), requested);
        }
    }
}
