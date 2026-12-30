//! Putting the bytes of a stored file back under the id that the scene uses (#10565).
//!
//! A scene names its models and textures by id only. Unlike an import, this creates no
//! entity, adds no undo step and leaves the asset list alone. It works before or after
//! the scene that uses the file is loaded, and in the runtime build too.
//!
//! The bytes can be a stranger's, from a published game or a remix, so they get the
//! same format checks as an import.

use base64::Engine as _;
use bevy::asset::RenderAssetUsages;
use bevy::ecs::system::SystemParam;
use bevy::image::{CompressedImageFormats, ImageSampler, ImageType};
use bevy::prelude::*;
use serde::Deserialize;

use super::asset_import_guard::{
    check_texture_payload, gltf_payload_base64, inspect_gltf_base64, inspect_gltf_bytes,
    MAX_GLTF_BASE64_LEN, MAX_TEXTURE_BASE64_LEN,
};
use super::asset_manager::{AssetRef, GltfBytesMissing, GltfMemoryDir, GltfSourceHandle, TextureHandleMap};
use super::gltf_file::with_known_image_types;
use super::image_inspect::inspect_image;
use super::material::MaterialData;
use super::scene_images::{SceneImages, Start, TextureSizes, TOO_MUCH};
use super::sprite::SpriteData;

/// What the bytes are, which also says how to decode them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RestoreKind {
    Model,
    /// An image that holds colours.
    Texture,
    /// An image that holds numbers, such as a normal map. Decoded as colour, it would
    /// light the surface wrongly.
    DataTexture,
}

/// The `restore_asset` command.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreAssetRequest {
    pub asset_id: String,
    pub kind: RestoreKind,
    pub data_base64: String,
}

impl RestoreAssetRequest {
    /// The id becomes a path in the in-memory asset source.
    fn check_id(&self) -> Result<(), String> {
        uuid::Uuid::parse_str(&self.asset_id).map(|_| ()).map_err(|_| "assetId is not a UUID".to_string())
    }

    /// Refuse what cannot be restored, before it is queued, so that the caller learns why.
    pub fn check(&self) -> Result<(), String> {
        self.check_id()?;
        let limit = match self.kind {
            RestoreKind::Model => MAX_GLTF_BASE64_LEN,
            RestoreKind::Texture | RestoreKind::DataTexture => MAX_TEXTURE_BASE64_LEN,
        };
        if self.data_base64.len() > limit {
            return Err("the file is over the 50 MB limit".to_string());
        }
        match self.kind {
            RestoreKind::Model => inspect_gltf_base64(&self.data_base64).map_err(|e| e.to_string()),
            RestoreKind::Texture | RestoreKind::DataTexture => {
                check_texture_payload(&self.data_base64).map(|_| ()).map_err(|e| e.to_string())
            }
        }
    }
}

/// Decode an image. Every image that does not belong to a model must be decoded here.
/// `mime_type` must come from `check_texture_payload`, never from a caller.
pub fn decode_texture(bytes: &[u8], mime_type: &'static str, is_srgb: bool) -> Result<Image, String> {
    inspect_image(bytes, mime_type).map_err(|refusal| refusal.text)?;
    Image::from_buffer(
        bytes,
        ImageType::MimeType(mime_type),
        CompressedImageFormats::NONE,
        is_srgb,
        ImageSampler::Default,
        RenderAssetUsages::RENDER_WORLD,
    )
    .map_err(|e| format!("the {mime_type} data could not be decoded ({e})"))
}

/// Everywhere a restored file has to arrive.
#[derive(SystemParam)]
pub struct AssetStores<'w, 's> {
    images: ResMut<'w, Assets<Image>>,
    texture_handles: ResMut<'w, TextureHandleMap>,
    texture_sizes: ResMut<'w, TextureSizes>,
    models: ResMut<'w, GltfMemoryDir>,
    materials: Query<'w, 's, &'static mut MaterialData>,
    sprites: Query<'w, 's, &'static mut SpriteData>,
    shown_models: Query<'w, 's, &'static GltfSourceHandle>,
    waiting_models: Query<'w, 's, (Entity, &'static AssetRef), With<GltfBytesMissing>>,
    commands: Commands<'w, 's>,
}

impl AssetStores<'_, '_> {
    /// Register the bytes of `request`, and have every entity that uses the id pick them up.
    /// The command has checked the request; what the bytes hold is checked again here.
    pub fn restore(&mut self, request: &RestoreAssetRequest) -> Result<(), String> {
        request.check_id()?;
        let decode = |base64: &str| {
            base64::engine::general_purpose::STANDARD
                .decode(base64)
                .map_err(|e| format!("the data is not valid base64 ({e})"))
        };
        match request.kind {
            RestoreKind::Model => {
                let bytes = with_known_image_types(decode(gltf_payload_base64(&request.data_base64))?);
                inspect_gltf_bytes(&bytes).map_err(|e| e.to_string())?;
                self.restore_model(&request.asset_id, bytes);
            }
            RestoreKind::Texture | RestoreKind::DataTexture => {
                let source = check_texture_payload(&request.data_base64).map_err(|e| e.to_string())?;
                let is_srgb = request.kind == RestoreKind::Texture;
                let bytes = decode(source.base64)?;
                let size = inspect_image(&bytes, source.mime_type).map_err(|refusal| refusal.text)?;
                let shown = self.shown_models.iter().map(|model| (model, true));
                let mut scene = SceneImages::in_use(&self.texture_handles, &self.texture_sizes, &self.models, shown);
                if scene.start(&request.asset_id, size) == Start::TooMuch {
                    return Err(TOO_MUCH.to_string());
                }
                let image = decode_texture(&bytes, source.mime_type, is_srgb)?;
                self.texture_sizes.0.insert(request.asset_id.clone(), size);
                self.restore_texture(&request.asset_id, image);
            }
        }
        Ok(())
    }

    fn restore_model(&mut self, asset_id: &str, bytes: Vec<u8>) {
        self.models.store(asset_id, bytes);
        for (entity, asset) in &self.waiting_models {
            if asset.asset_id == asset_id {
                self.commands.entity(entity).try_remove::<GltfBytesMissing>();
            }
        }
    }

    fn restore_texture(&mut self, asset_id: &str, image: Image) {
        let handle = self.images.add(image);
        self.texture_handles.0.insert(asset_id.to_string(), handle);
        // Materials and sprites look a texture up only when they change. Tilemaps and
        // sprite sheets notice one that arrives late.
        for mut material in &mut self.materials {
            if material.texture_ids().contains(&asset_id) {
                material.set_changed();
            }
        }
        for mut sprite in &mut self.sprites {
            if sprite.texture_asset_id.as_deref() == Some(asset_id) {
                sprite.set_changed();
            }
        }
    }
}

#[cfg(test)]
#[path = "asset_restore_tests.rs"]
mod asset_restore_tests;
