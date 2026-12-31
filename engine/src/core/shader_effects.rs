//! Custom shader effects system via MaterialExtension.
//!
//! This module provides a library of built-in visual effect shaders that extend
//! the standard PBR pipeline using Bevy's `ExtendedMaterial` pattern.

use bevy::prelude::*;
use bevy::asset::uuid_handle;
use bevy::pbr::{ExtendedMaterial, MaterialExtension};
use bevy::render::render_resource::AsBindGroup;
use bevy::shader::{Shader, ShaderRef};
use serde::{Deserialize, Serialize};

use super::entity_id::find_entity;
use super::history::{HistoryStack, UndoableAction};
use super::material::MaterialData;
use super::pending::{ApplyCustomShaderRequest, PendingCommands, ShaderChange, ShaderRemoval, ShaderUpdate};

/// Stable handle for the forge effects shader, registered manually to avoid
/// `embedded_asset!` panicking on Windows due to backslash path separators.
const FORGE_EFFECTS_SHADER_HANDLE: Handle<Shader> = uuid_handle!("f09eeffc-e750-4001-a000-000000000001");
/// Public re-export so bridge systems can hot-swap the shader via this handle.
pub const FORGE_EFFECTS_SHADER_HANDLE_PUB: Handle<Shader> = FORGE_EFFECTS_SHADER_HANDLE;

// --- Default helper functions for serde ---
fn default_custom_color() -> [f32; 4] { [0.0, 1.0, 1.0, 1.0] } // Cyan
fn default_noise_scale() -> f32 { 4.0 }
fn default_edge_width() -> f32 { 0.05 }
fn default_scan_frequency() -> f32 { 80.0 }
fn default_scan_speed() -> f32 { 2.0 }
fn default_distortion() -> f32 { 0.1 }
fn default_toon_bands() -> u32 { 3 }
fn default_fresnel_power() -> f32 { 3.0 }

/// Serializable shader effect metadata stored as an ECS component.
/// This is the bridge-friendly representation. The actual GPU data
/// lives in ForgeShaderExtension (asset type, not component).
#[derive(Component, Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShaderEffectData {
    /// Which shader effect is active.
    /// Values: "none", "dissolve", "hologram", "force_field",
    ///         "lava_flow", "toon", "fresnel_glow"
    pub shader_type: String,

    // --- Shared uniforms (all effects can use these) ---
    /// Custom tint color [r, g, b, a] (linear)
    #[serde(default = "default_custom_color")]
    pub custom_color: [f32; 4],

    /// Noise scale for procedural effects
    #[serde(default = "default_noise_scale")]
    pub noise_scale: f32,

    /// Emission strength multiplier for glow effects
    #[serde(default)]
    pub emission_strength: f32,

    // --- Dissolve-specific ---
    /// Dissolve threshold [0.0 = fully visible, 1.0 = fully dissolved]
    #[serde(default)]
    pub dissolve_threshold: f32,

    /// Edge glow width during dissolve
    #[serde(default = "default_edge_width")]
    pub dissolve_edge_width: f32,

    // --- Hologram-specific ---
    /// Scan line frequency
    #[serde(default = "default_scan_frequency")]
    pub scan_line_frequency: f32,

    /// Scan line speed (lines per second)
    #[serde(default = "default_scan_speed")]
    pub scan_line_speed: f32,

    // --- Lava/Flow-specific ---
    /// UV scroll speed [x, y]
    #[serde(default)]
    pub scroll_speed: [f32; 2],

    /// Distortion strength
    #[serde(default = "default_distortion")]
    pub distortion_strength: f32,

    // --- Toon-specific ---
    /// Number of shade bands for cel-shading
    #[serde(default = "default_toon_bands")]
    pub toon_bands: u32,

    /// Fresnel power (higher = narrower rim)
    #[serde(default = "default_fresnel_power")]
    pub fresnel_power: f32,
}

impl Default for ShaderEffectData {
    fn default() -> Self {
        Self {
            shader_type: "none".to_string(),
            custom_color: default_custom_color(),
            noise_scale: default_noise_scale(),
            emission_strength: 0.0,
            dissolve_threshold: 0.0,
            dissolve_edge_width: default_edge_width(),
            scan_line_frequency: default_scan_frequency(),
            scan_line_speed: default_scan_speed(),
            scroll_speed: [0.0, 0.0],
            distortion_strength: default_distortion(),
            toon_bands: default_toon_bands(),
            fresnel_power: default_fresnel_power(),
        }
    }
}

impl ShaderEffectData {
    /// Map shader type string to uniform integer.
    pub fn shader_type_to_u32(&self) -> u32 {
        match self.shader_type.as_str() {
            "dissolve" => 1,
            "hologram" => 2,
            "force_field" => 3,
            "lava_flow" => 4,
            "toon" => 5,
            "fresnel_glow" => 6,
            _ => 0, // "none" or unknown = passthrough
        }
    }
}

/// GPU extension struct for the unified uniform block.
/// All fields share binding 100 and are grouped into a single UBO by Bevy.
///
/// `custom_slot`: 0 = use built-in `shader_type`, 1–8 = invoke `custom_shader_N`.
/// `custom_params`: 16 f32 values forwarded to the custom slot function.
#[derive(Asset, AsBindGroup, Reflect, Debug, Clone)]
pub struct ForgeShaderExtension {
    #[uniform(100)]
    pub shader_type: u32,
    #[uniform(100)]
    pub noise_scale: f32,
    #[uniform(100)]
    pub emission_strength: f32,
    #[uniform(100)]
    pub dissolve_threshold: f32,

    #[uniform(100)]
    pub custom_color: Vec4,

    #[uniform(100)]
    pub scroll_speed: Vec2,
    #[uniform(100)]
    pub dissolve_edge_width: f32,
    #[uniform(100)]
    pub scan_line_frequency: f32,

    #[uniform(100)]
    pub scan_line_speed: f32,
    #[uniform(100)]
    pub distortion_strength: f32,
    #[uniform(100)]
    pub toon_bands: u32,
    #[uniform(100)]
    pub fresnel_power: f32,

    // ── Mega-shader fields ──────────────────────────────────────────────────
    /// 0 = use built-in shader_type; 1–8 = dispatch to custom_shader_N.
    #[uniform(100)]
    pub custom_slot: u32,
    /// 16 floats forwarded to the custom slot function as `params`.
    /// Packed as four Vec4s to satisfy GPU alignment rules.
    #[uniform(100)]
    pub custom_params_0: Vec4,
    #[uniform(100)]
    pub custom_params_1: Vec4,
    #[uniform(100)]
    pub custom_params_2: Vec4,
    #[uniform(100)]
    pub custom_params_3: Vec4,

    /// Elapsed time in seconds, synced from `Time` each frame.
    /// Used by both built-in effects and custom mega-shader slots.
    #[uniform(100)]
    pub time: f32,
}

impl Default for ForgeShaderExtension {
    fn default() -> Self {
        let data = ShaderEffectData::default();
        Self::from(&data)
    }
}

impl From<&ShaderEffectData> for ForgeShaderExtension {
    fn from(data: &ShaderEffectData) -> Self {
        Self {
            shader_type: data.shader_type_to_u32(),
            noise_scale: data.noise_scale,
            emission_strength: data.emission_strength,
            dissolve_threshold: data.dissolve_threshold,
            custom_color: Vec4::new(
                data.custom_color[0],
                data.custom_color[1],
                data.custom_color[2],
                data.custom_color[3],
            ),
            scroll_speed: Vec2::new(data.scroll_speed[0], data.scroll_speed[1]),
            dissolve_edge_width: data.dissolve_edge_width,
            scan_line_frequency: data.scan_line_frequency,
            scan_line_speed: data.scan_line_speed,
            distortion_strength: data.distortion_strength,
            toon_bands: data.toon_bands,
            fresnel_power: data.fresnel_power,
            // Mega-shader fields default to 0 (disabled) when converting
            // from a basic ShaderEffectData (which has no custom_slot).
            custom_slot: 0,
            custom_params_0: Vec4::ZERO,
            custom_params_1: Vec4::ZERO,
            custom_params_2: Vec4::ZERO,
            custom_params_3: Vec4::ZERO,
            time: 0.0,
        }
    }
}

impl MaterialExtension for ForgeShaderExtension {
    fn fragment_shader() -> ShaderRef {
        FORGE_EFFECTS_SHADER_HANDLE.into()
    }
}

/// Type alias for the extended material using our shader extension.
pub type ForgeMaterial = ExtendedMaterial<StandardMaterial, ForgeShaderExtension>;

/// Set and remove shader effects in the order in which the changes were sent, so that the
/// last one counts (#10832).
pub fn apply_shader_changes(world: &mut World) {
    let pending = &mut *world.resource_mut::<PendingCommands>();
    let changes = std::mem::take(&mut pending.shader_changes);
    for change in changes {
        let (ShaderChange::Set(ShaderUpdate { entity_id, .. })
        | ShaderChange::SetCustom(ApplyCustomShaderRequest { entity_id, .. })
        | ShaderChange::Remove(ShaderRemoval { entity_id })) = &change;
        let entity_id = entity_id.clone();
        let Some(entity) = find_entity(world, &entity_id) else { continue };

        let new_shader = match change {
            ShaderChange::Set(ShaderUpdate { shader_data, .. }) => {
                extend_material(world, entity);
                edit_extension(world, entity, |extension| *extension = ForgeShaderExtension::from(&shader_data));
                shader_data
            }
            ShaderChange::Remove(_) => {
                // Set shader to passthrough (don't swap back to StandardMaterial)
                edit_extension(world, entity, |extension| extension.shader_type = 0);
                ShaderEffectData::default()
            }
            ShaderChange::SetCustom(request) => {
                // Pack params into four Vec4s.
                let mut flat = [0.0f32; 16];
                for (to, from) in flat.iter_mut().zip(&request.params) {
                    *to = *from;
                }
                extend_material(world, entity);
                edit_extension(world, entity, |extension| {
                    // Reset shader_type to 0 so built-in effect early-returns are skipped,
                    // allowing the custom_slot dispatch block to execute.
                    extension.shader_type = 0;
                    extension.custom_slot = request.slot;
                    extension.custom_params_0 = Vec4::from_slice(&flat[0..]);
                    extension.custom_params_1 = Vec4::from_slice(&flat[4..]);
                    extension.custom_params_2 = Vec4::from_slice(&flat[8..]);
                    extension.custom_params_3 = Vec4::from_slice(&flat[12..]);
                });
                tracing::info!("Applied custom shader slot {} to entity {entity_id}", request.slot);
                continue;
            }
        };

        let mut object = world.entity_mut(entity);
        let old_shader = object.get::<ShaderEffectData>().cloned();
        object.insert(new_shader.clone());
        world.resource_mut::<HistoryStack>().push(UndoableAction::ShaderChange {
            entity_id,
            old_shader,
            new_shader: Some(new_shader),
        });
    }
}

/// Upgrade an object from StandardMaterial to ExtendedMaterial, unless it has one.
fn extend_material(world: &mut World, entity: Entity) {
    let object = world.entity(entity);
    if object.contains::<MeshMaterial3d<ForgeMaterial>>() || !object.contains::<MaterialData>() {
        return;
    }
    let Some(standard) = object.get::<MeshMaterial3d<StandardMaterial>>() else { return };
    let Some(base) = world.resource::<Assets<StandardMaterial>>().get(standard).cloned() else { return };
    let extended = ForgeMaterial { base, extension: ForgeShaderExtension::default() };
    let handle = world.resource_mut::<Assets<ForgeMaterial>>().add(extended);
    world.entity_mut(entity)
        .remove::<MeshMaterial3d<StandardMaterial>>()
        .insert(MeshMaterial3d(handle));
}

fn edit_extension(world: &mut World, entity: Entity, edit: impl FnOnce(&mut ForgeShaderExtension)) {
    let Some(handle) = world.get::<MeshMaterial3d<ForgeMaterial>>(entity).cloned() else { return };
    if let Some(mut material) = world.resource_mut::<Assets<ForgeMaterial>>().get_mut(&handle) {
        edit(&mut material.extension);
    }
}

/// Plugin that registers the shader effects system.
pub struct ShaderEffectsPlugin;

impl Plugin for ShaderEffectsPlugin {
    fn build(&self, app: &mut App) {
        // Register shader directly via include_str! to avoid the embedded_asset! macro
        // panicking on Windows due to backslash path separators in file!() output.
        if let Err(err) = app.world_mut()
            .resource_mut::<Assets<Shader>>()
            .insert(
                FORGE_EFFECTS_SHADER_HANDLE.id(),
                Shader::from_wgsl(
                    include_str!("../shaders/forge_effects.wgsl"),
                    "shaders/forge_effects.wgsl",
                ),
            )
        {
            tracing::warn!("Failed to register forge effects shader: {err}");
        }

        // Register the ExtendedMaterial type
        app.add_plugins(
            MaterialPlugin::<ForgeMaterial>::default()
        );

        info!("Shader effects plugin initialized");
    }
}

#[cfg(test)]
mod change_tests {
    use super::*;
    use crate::core::pending::world_with_object;

    /// Send the changes in one frame. Returns the effect that the object has, the effect and
    /// the slot of a custom one that its material shows, and the old effect of each step of undo.
    fn send(changes: &[&str]) -> (String, u32, u32, Vec<Option<String>>) {
        let (mut world, object) = world_with_object("a");
        world.init_resource::<Assets<StandardMaterial>>();
        world.init_resource::<Assets<ForgeMaterial>>();
        let standard = world.resource_mut::<Assets<StandardMaterial>>().add(StandardMaterial::default());
        world.entity_mut(object).insert((MeshMaterial3d(standard), MaterialData::default()));
        for change in changes {
            let mut pending = world.resource_mut::<PendingCommands>();
            let entity_id = "a".to_string();
            match *change {
                "remove" => pending.queue_shader_removal(ShaderRemoval { entity_id }),
                "custom" => pending.queue_apply_custom_shader(ApplyCustomShaderRequest { entity_id, slot: 3, params: vec![1.0, 2.0] }),
                name => pending.queue_shader_update(ShaderUpdate {
                    entity_id,
                    shader_data: ShaderEffectData { shader_type: name.into(), ..Default::default() },
                }),
            }
        }
        apply_shader_changes(&mut world);
        let mut steps = Vec::new();
        while let Some(UndoableAction::ShaderChange { old_shader, .. }) = world.resource_mut::<HistoryStack>().pop_undo() {
            steps.insert(0, old_shader.map(|shader| shader.shader_type));
        }
        let handle = world.get::<MeshMaterial3d<ForgeMaterial>>(object).unwrap();
        let shown = &world.resource::<Assets<ForgeMaterial>>().get(handle).unwrap().extension;
        if shown.custom_slot != 0 {
            assert_eq!(shown.custom_params_0, Vec4::new(1.0, 2.0, 0.0, 0.0));
        }
        let data = world.get::<ShaderEffectData>(object).map_or(String::new(), |shader| shader.shader_type.clone());
        (data, shown.shader_type, shown.custom_slot, steps)
    }

    #[test]
    fn the_last_of_setting_and_removing_a_shader_effect_in_a_frame_counts() {
        let toon = Some("toon".to_string());
        assert_eq!(send(&["toon", "remove"]), ("none".into(), 0, 0, vec![None, toon.clone()]));
        assert_eq!(
            send(&["toon", "remove", "hologram"]),
            ("hologram".into(), 2, 0, vec![None, toon, Some("none".into())]),
        );
    }

    #[test]
    fn the_last_of_a_built_in_and_a_custom_effect_in_a_frame_counts() {
        assert_eq!(send(&["toon", "custom"]).1, 0);
        assert_eq!(send(&["toon", "custom"]).2, 3);
        assert_eq!(send(&["custom", "toon"]), ("toon".into(), 5, 0, vec![None]));
    }
}
