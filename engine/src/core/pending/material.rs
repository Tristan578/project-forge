//! Material, texture, and lighting pending commands.

use serde::Deserialize;

use super::PendingCommands;
use crate::core::lighting::LightData;
use crate::core::material::{MaterialAlphaMode, MaterialData, ParallaxMethod};
use crate::core::partial_change::PartialChange;
use crate::core::shader_effects::ShaderEffectData;

// === Request Structs ===

#[derive(Debug, Clone)]
pub struct MaterialUpdate {
    pub entity_id: String,
    pub patch: MaterialPatch,
}

/// The fields of a material that change. An absent one keeps its value.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MaterialPatch {
    pub base_color: Option<[f32; 4]>,
    pub metallic: Option<f32>,
    pub perceptual_roughness: Option<f32>,
    pub reflectance: Option<f32>,
    pub emissive: Option<[f32; 4]>,
    pub emissive_exposure_weight: Option<f32>,
    pub alpha_mode: Option<String>,
    pub alpha_cutoff: Option<f32>,
    pub double_sided: Option<bool>,
    pub unlit: Option<bool>,
    // UV Transform (E-1a)
    pub uv_offset: Option<[f32; 2]>,
    pub uv_scale: Option<[f32; 2]>,
    pub uv_rotation: Option<f32>,
    // Parallax (E-1b)
    pub parallax_depth_scale: Option<f32>,
    pub parallax_mapping_method: Option<String>,
    pub max_parallax_layer_count: Option<f32>,
    pub parallax_relief_max_steps: Option<u32>,
    // Clearcoat (E-1c)
    pub clearcoat: Option<f32>,
    pub clearcoat_perceptual_roughness: Option<f32>,
    // Transmission (E-1d)
    pub specular_transmission: Option<f32>,
    pub diffuse_transmission: Option<f32>,
    pub ior: Option<f32>,
    pub thickness: Option<f32>,
    /// Three states, so an explicit `null` is not confused with an absent key:
    /// absent → `None`, `null` → `Some(None)` (infinity, "no attenuation"),
    /// a number → `Some(Some(v))`. See `apply_to`.
    #[serde(default, deserialize_with = "deserialize_present")]
    pub attenuation_distance: Option<Option<f32>>,
    pub attenuation_color: Option<[f32; 3]>,

}

/// Wrap whatever is present — `null` included — in `Some`, so that with
/// `#[serde(default)]` an absent key stays `None` while an explicit `null`
/// becomes `Some(None)`. Plain `Option<Option<T>>` cannot tell them apart:
/// serde maps both to the outer `None`.
fn deserialize_present<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}

impl MaterialPatch {
    /// Texture ids are not part of it: `load_texture` and `remove_texture` own those.
    pub fn apply_to(&self, mat: &mut MaterialData) {
        if let Some(v) = self.base_color { mat.base_color = v; }
        if let Some(v) = self.metallic { mat.metallic = v; }
        if let Some(v) = self.perceptual_roughness { mat.perceptual_roughness = v; }
        if let Some(v) = self.reflectance { mat.reflectance = v; }
        if let Some(v) = self.emissive { mat.emissive = v; }
        if let Some(v) = self.emissive_exposure_weight { mat.emissive_exposure_weight = v; }
        if let Some(ref v) = self.alpha_mode {
            mat.alpha_mode = match v.as_str() {
                "blend" => MaterialAlphaMode::Blend,
                "mask" => MaterialAlphaMode::Mask,
                _ => MaterialAlphaMode::Opaque,
            };
        }
        if let Some(v) = self.alpha_cutoff { mat.alpha_cutoff = v; }
        if let Some(v) = self.double_sided { mat.double_sided = v; }
        if let Some(v) = self.unlit { mat.unlit = v; }
        // UV Transform (E-1a)
        if let Some(v) = self.uv_offset { mat.uv_offset = v; }
        if let Some(v) = self.uv_scale { mat.uv_scale = v; }
        if let Some(v) = self.uv_rotation { mat.uv_rotation = v; }
        // Parallax (E-1b)
        if let Some(v) = self.parallax_depth_scale { mat.parallax_depth_scale = v; }
        if let Some(ref v) = self.parallax_mapping_method {
            mat.parallax_mapping_method = match v.as_str() {
                "relief" => ParallaxMethod::Relief,
                _ => ParallaxMethod::Occlusion,
            };
        }
        if let Some(v) = self.max_parallax_layer_count { mat.max_parallax_layer_count = v; }
        if let Some(v) = self.parallax_relief_max_steps { mat.parallax_relief_max_steps = v; }
        // Clearcoat (E-1c)
        if let Some(v) = self.clearcoat { mat.clearcoat = v; }
        if let Some(v) = self.clearcoat_perceptual_roughness { mat.clearcoat_perceptual_roughness = v; }
        // Transmission (E-1d)
        if let Some(v) = self.specular_transmission { mat.specular_transmission = v; }
        if let Some(v) = self.diffuse_transmission { mat.diffuse_transmission = v; }
        if let Some(v) = self.ior { mat.ior = v; }
        if let Some(v) = self.thickness { mat.thickness = v; }
        match self.attenuation_distance {
            None => {}
            // Explicit `null`: infinity, "no attenuation" — the inspector's "Infinite"
            // checkbox and the manifest's "send null for infinity".
            Some(None) => mat.attenuation_distance = f32::INFINITY,
            Some(Some(v)) => mat.attenuation_distance = v,
        }
        if let Some(v) = self.attenuation_color { mat.attenuation_color = v; }
    }
}

#[derive(Debug, Clone)]
pub struct LightUpdate {
    pub entity_id: String,
    pub patch: LightPatch,
}

/// The values of a light that change. An absent one keeps its value. The kind of the light
/// cannot change.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LightPatch {
    pub color: Option<[f32; 3]>,
    pub intensity: Option<f32>,
    pub shadows_enabled: Option<bool>,
    pub shadow_depth_bias: Option<f32>,
    pub shadow_normal_bias: Option<f32>,
    pub range: Option<f32>,
    pub radius: Option<f32>,
    pub inner_angle: Option<f32>,
    pub outer_angle: Option<f32>,

}

impl LightPatch {
    pub fn apply_to(&self, light: &mut LightData) {
        if let Some(v) = self.color { light.color = v; }
        if let Some(v) = self.intensity { light.intensity = v; }
        if let Some(v) = self.shadows_enabled { light.shadows_enabled = v; }
        if let Some(v) = self.shadow_depth_bias { light.shadow_depth_bias = v; }
        if let Some(v) = self.shadow_normal_bias { light.shadow_normal_bias = v; }
        if let Some(v) = self.range { light.range = v; }
        if let Some(v) = self.radius { light.radius = v; }
        if let Some(v) = self.inner_angle { light.inner_angle = v; }
        if let Some(v) = self.outer_angle { light.outer_angle = v; }
    }
}

#[derive(Debug, Clone)]
pub struct AmbientLightUpdate {
    pub color: Option<[f32; 3]>,
    pub brightness: Option<f32>,
}

#[derive(Debug, Clone)]
pub struct EnvironmentUpdate {
    pub skybox_brightness: Option<f32>,
    pub ibl_intensity: Option<f32>,
    pub ibl_rotation_degrees: Option<f32>,
    pub clear_color: Option<[f32; 3]>,
    pub fog_enabled: Option<bool>,
    pub fog_color: Option<[f32; 3]>,
    pub fog_start: Option<f32>,
    pub fog_end: Option<f32>,
}

#[derive(Debug, Clone)]
pub struct PostProcessingUpdate {
    pub change: PartialChange,
}

#[derive(Debug, Clone)]
pub struct ShaderUpdate {
    pub entity_id: String,
    pub shader_data: ShaderEffectData,
}

#[derive(Debug, Clone)]
pub struct ShaderRemoval {
    pub entity_id: String,
}

/// One queue for all that shows in the effect of a material, so that the last one sent
/// counts (#10832).
#[derive(Debug, Clone)]
pub enum ShaderChange {
    Set(ShaderUpdate),
    SetCustom(ApplyCustomShaderRequest),
    Remove(ShaderRemoval),
}

#[derive(Debug, Clone)]
pub struct SetSkyboxRequest {
    pub preset: Option<String>,
    pub asset_id: Option<String>,
    pub brightness: Option<f32>,
    pub ibl_intensity: Option<f32>,
    pub rotation: Option<f32>,
}

#[derive(Debug, Clone)]
pub struct RemoveSkyboxRequest;

#[derive(Debug, Clone)]
pub struct UpdateSkyboxRequest {
    pub brightness: Option<f32>,
    pub ibl_intensity: Option<f32>,
    pub rotation: Option<f32>,
}

#[derive(Debug, Clone)]
pub struct SetCustomSkyboxRequest {
    pub asset_id: String,
    pub data_base64: String,
}

/// One queue for the environment and its sky, so that the last one sent counts (#10832).
#[derive(Debug, Clone)]
pub enum EnvironmentChange {
    Update(EnvironmentUpdate),
    SetSkybox(SetSkyboxRequest),
    SetCustomSkybox(SetCustomSkyboxRequest),
    UpdateSkybox(UpdateSkyboxRequest),
    RemoveSkybox(RemoveSkyboxRequest),
}

// === Queue Methods ===

impl PendingCommands {
    pub fn queue_material_update(&mut self, update: MaterialUpdate) {
        self.material_updates.push(update);
    }

    pub fn queue_light_update(&mut self, update: LightUpdate) {
        self.light_updates.push(update);
    }

    pub fn queue_ambient_light_update(&mut self, update: AmbientLightUpdate) {
        self.ambient_light_updates.push(update);
    }

    pub fn queue_environment_update(&mut self, update: EnvironmentUpdate) {
        self.environment_changes.push(EnvironmentChange::Update(update));
    }

    pub fn queue_post_processing_update(&mut self, update: PostProcessingUpdate) {
        self.post_processing_updates.push(update);
    }

    pub fn queue_shader_update(&mut self, update: ShaderUpdate) {
        self.shader_changes.push(ShaderChange::Set(update));
    }

    pub fn queue_shader_removal(&mut self, removal: ShaderRemoval) {
        self.shader_changes.push(ShaderChange::Remove(removal));
    }

    pub fn queue_set_skybox(&mut self, request: SetSkyboxRequest) {
        self.environment_changes.push(EnvironmentChange::SetSkybox(request));
    }

    pub fn queue_remove_skybox(&mut self, request: RemoveSkyboxRequest) {
        self.environment_changes.push(EnvironmentChange::RemoveSkybox(request));
    }

    pub fn queue_update_skybox(&mut self, request: UpdateSkyboxRequest) {
        self.environment_changes.push(EnvironmentChange::UpdateSkybox(request));
    }

    pub fn queue_custom_skybox(&mut self, request: SetCustomSkyboxRequest) {
        self.environment_changes.push(EnvironmentChange::SetCustomSkybox(request));
    }
}

// === Bridge Functions ===

pub fn queue_material_update_from_bridge(update: MaterialUpdate) -> bool {
    super::with_pending(|pc| pc.queue_material_update(update)).is_some()
}

pub fn queue_light_update_from_bridge(update: LightUpdate) -> bool {
    super::with_pending(|pc| pc.queue_light_update(update)).is_some()
}

pub fn queue_ambient_light_update_from_bridge(update: AmbientLightUpdate) -> bool {
    super::with_pending(|pc| pc.queue_ambient_light_update(update)).is_some()
}

pub fn queue_environment_update_from_bridge(update: EnvironmentUpdate) -> bool {
    super::with_pending(|pc| pc.queue_environment_update(update)).is_some()
}

pub fn queue_post_processing_update_from_bridge(update: PostProcessingUpdate) -> bool {
    super::with_pending(|pc| pc.queue_post_processing_update(update)).is_some()
}

pub fn queue_shader_update_from_bridge(update: ShaderUpdate) -> bool {
    super::with_pending(|pc| pc.queue_shader_update(update)).is_some()
}

pub fn queue_shader_removal_from_bridge(removal: ShaderRemoval) -> bool {
    super::with_pending(|pc| pc.queue_shader_removal(removal)).is_some()
}

pub fn queue_set_skybox_from_bridge(request: SetSkyboxRequest) -> bool {
    super::with_pending(|pc| pc.queue_set_skybox(request)).is_some()
}

pub fn queue_remove_skybox_from_bridge() -> bool {
    super::with_pending(|pc| pc.queue_remove_skybox(RemoveSkyboxRequest)).is_some()
}

pub fn queue_update_skybox_from_bridge(request: UpdateSkyboxRequest) -> bool {
    super::with_pending(|pc| pc.queue_update_skybox(request)).is_some()
}

pub fn queue_custom_skybox_from_bridge(request: SetCustomSkyboxRequest) -> bool {
    super::with_pending(|pc| pc.queue_custom_skybox(request)).is_some()
}

// === Custom WGSL Request Structs ===

/// Request to update the scene-global custom WGSL source.
#[derive(Debug, Clone)]
pub struct CustomWgslSourceUpdate {
    pub user_code: String,
    pub name: String,
}

// === Custom WGSL Queue Methods ===

impl PendingCommands {
    pub fn queue_custom_wgsl_source_update(&mut self, update: CustomWgslSourceUpdate) {
        self.custom_wgsl_source_updates.push(update);
    }
}

// === Custom WGSL Bridge Functions ===

pub fn queue_custom_wgsl_source_update_from_bridge(update: CustomWgslSourceUpdate) -> bool {
    super::with_pending(|pc| pc.queue_custom_wgsl_source_update(update)).is_some()
}

// === Mega-shader Registry Request Structs ===

/// Request to register a named WGSL function into a registry slot.
#[derive(Debug, Clone)]
pub struct RegisterCustomShaderRequest {
    /// Slot index 0–7.
    pub slot: usize,
    pub name: String,
    pub wgsl_code: String,
    pub param_names: Vec<String>,
}

/// Request to apply a registered custom shader slot to an entity.
#[derive(Debug, Clone)]
pub struct ApplyCustomShaderRequest {
    pub entity_id: String,
    /// Slot index 1–8 (1-indexed for the WGSL dispatch switch).
    pub slot: u32,
    /// Up to 16 parameter values in slot order.
    pub params: Vec<f32>,
}

/// Request to remove a slot from the registry.
#[derive(Debug, Clone)]
pub struct RemoveCustomShaderRequest {
    pub slot: usize,
}

// === Mega-shader Queue Methods ===

impl PendingCommands {
    pub fn queue_register_custom_shader(&mut self, req: RegisterCustomShaderRequest) {
        self.register_custom_shader_requests.push(req);
    }

    pub fn queue_apply_custom_shader(&mut self, req: ApplyCustomShaderRequest) {
        self.shader_changes.push(ShaderChange::SetCustom(req));
    }

    pub fn queue_remove_custom_shader_slot(&mut self, req: RemoveCustomShaderRequest) {
        self.remove_custom_shader_requests.push(req);
    }
}

// === Mega-shader Bridge Functions ===

pub fn queue_register_custom_shader_from_bridge(req: RegisterCustomShaderRequest) -> bool {
    super::with_pending(|pc| pc.queue_register_custom_shader(req)).is_some()
}

pub fn queue_apply_custom_shader_from_bridge(req: ApplyCustomShaderRequest) -> bool {
    super::with_pending(|pc| pc.queue_apply_custom_shader(req)).is_some()
}

pub fn queue_remove_custom_shader_slot_from_bridge(req: RemoveCustomShaderRequest) -> bool {
    super::with_pending(|pc| pc.queue_remove_custom_shader_slot(req)).is_some()
}
