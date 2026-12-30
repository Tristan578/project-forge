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

use super::asset_manager::TextureHandleMap;
use super::custom_wgsl::CustomWgslMaterial;
use super::material::{apply_material_data_to_standard, MaterialData};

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
    ///         "lava_flow", "toon", "fresnel_glow", and [`OWN_SHADER`]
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
    /// The values that an effect starts with when someone chooses it and names none, so that it
    /// is seen at once (#10850). The defaults above are for a scene file that lacks a value.
    pub fn starting(shader_type: &str) -> Self {
        let base = Self { shader_type: shader_type.to_string(), ..Self::default() };
        match shader_type {
            "dissolve" => Self {
                custom_color: [1.0, 0.5, 0.1, 1.0], noise_scale: 5.0, emission_strength: 2.0, dissolve_threshold: 0.45, ..base
            },
            "hologram" => Self { scan_line_frequency: 60.0, ..base },
            "force_field" => Self { custom_color: [0.1, 0.5, 1.0, 1.0], emission_strength: 2.0, fresnel_power: 2.0, ..base },
            "lava_flow" => Self {
                custom_color: [1.0, 0.2, 0.02, 1.0], noise_scale: 5.0, emission_strength: 2.0, scroll_speed: [0.1, 0.2], ..base
            },
            "fresnel_glow" => Self { custom_color: [0.1, 0.6, 1.0, 1.0], emission_strength: 3.0, fresnel_power: 2.0, ..base },
            _ => base,
        }
    }

    /// How the object is mixed with what is behind it. A hologram and a force field are seen
    /// through: their pattern is in the transparency, and an opaque object shows none of it.
    pub fn alpha_mode(&self, material: Option<&MaterialData>) -> AlphaMode {
        match self.shader_type.as_str() {
            "hologram" | "force_field" => AlphaMode::Blend,
            _ => material.map_or(AlphaMode::Opaque, MaterialData::alpha_mode),
        }
    }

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

/// The shader type that draws with the code of the scene (`core::custom_wgsl`).
pub const OWN_SHADER: &str = "custom_wgsl";

type Materials<'a> = (
    Option<&'a MeshMaterial3d<StandardMaterial>>,
    Option<&'a MeshMaterial3d<ForgeMaterial>>,
    Option<&'a MeshMaterial3d<CustomWgslMaterial>>,
);

/// Give each object the material that draws its [`ShaderEffectData`].
///
/// Whoever writes the data writes only the data: a command, undo, a scene that is opened, a
/// level, a copy. Only the command used to change the material, so an effect was gone after the
/// project was opened again, and the scene's own shader was never drawn on anything.
pub fn sync_shader_effects(
    mut commands: Commands,
    mut objects: ParamSet<(
        Query<
            (Entity, &ShaderEffectData, Option<&MaterialData>, Materials),
            Or<(Changed<ShaderEffectData>, Added<MeshMaterial3d<StandardMaterial>>)>,
        >,
        Query<(Option<&MaterialData>, Materials)>,
    )>,
    mut removed: RemovedComponents<ShaderEffectData>,
    mut standard: ResMut<Assets<StandardMaterial>>,
    mut effects: ResMut<Assets<ForgeMaterial>>,
    mut own: ResMut<Assets<CustomWgslMaterial>>,
    textures: Res<TextureHandleMap>,
) {
    for (object, data, material, (standard_handle, effect_handle, own_handle)) in &objects.p0() {
        if data.shader_type == OWN_SHADER {
            if own_handle.is_some() {
                continue;
            }
        } else if let Some(mut effect) = effect_handle.and_then(|handle| effects.get_mut(&handle.0)) {
            effect.base.alpha_mode = data.alpha_mode(material);
            if data.shader_type_to_u32() == 0 {
                // Not the slot that the object can have instead.
                effect.extension.shader_type = 0;
            } else {
                effect.extension = ForgeShaderExtension::from(data);
            }
            continue;
        } else if data.shader_type_to_u32() == 0 && own_handle.is_none() {
            continue;
        }

        let drawn = standard_handle
            .and_then(|handle| standard.get(&handle.0).cloned())
            .or_else(|| effect_handle.and_then(|handle| effects.get(&handle.0)).map(|effect| effect.base.clone()))
            .or_else(|| own_handle.and_then(|handle| own.get(&handle.0)).map(|own| own.base.clone()));
        let mut base = match (drawn, material) {
            (Some(base), _) => base,
            // A copy of an object with an effect has no material yet.
            (None, Some(material)) => {
                let mut base = StandardMaterial::default();
                apply_material_data_to_standard(&mut base, material, &textures);
                base
            }
            // A light, for one. It is not drawn.
            (None, None) => continue,
        };
        base.alpha_mode = data.alpha_mode(material);
        let mut object = commands.entity(object);
        object.remove::<(MeshMaterial3d<StandardMaterial>, MeshMaterial3d<ForgeMaterial>, MeshMaterial3d<CustomWgslMaterial>)>();
        if data.shader_type == OWN_SHADER {
            object.insert(MeshMaterial3d(own.add(CustomWgslMaterial { base, extension: default() })));
        } else if data.shader_type_to_u32() == 0 {
            object.insert(MeshMaterial3d(standard.add(base)));
        } else {
            object.insert(MeshMaterial3d(effects.add(ForgeMaterial { base, extension: ForgeShaderExtension::from(data) })));
        }
    }

    // Undo of the first effect takes the data away.
    let materials = objects.p1();
    for object in removed.read() {
        let Ok((material, (_, effect_handle, own_handle))) = materials.get(object) else { continue };
        if let Some(mut effect) = effect_handle.and_then(|handle| effects.get_mut(&handle.0)) {
            effect.extension.shader_type = 0;
            effect.base.alpha_mode = ShaderEffectData::default().alpha_mode(material);
        } else if let Some(base) = own_handle.and_then(|handle| own.get(&handle.0)).map(|own| own.base.clone()) {
            commands.entity(object)
                .remove::<MeshMaterial3d<CustomWgslMaterial>>()
                .insert(MeshMaterial3d(standard.add(base)));
        }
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
        app.init_resource::<TextureHandleMap>();
        app.add_systems(Update, sync_shader_effects);

        info!("Shader effects plugin initialized");
    }
}

#[cfg(test)]
mod sync_tests {
    use super::*;

    fn app() -> App {
        let mut app = App::new();
        app.init_resource::<Assets<StandardMaterial>>()
            .init_resource::<Assets<ForgeMaterial>>()
            .init_resource::<Assets<CustomWgslMaterial>>()
            .init_resource::<TextureHandleMap>()
            .add_systems(Update, sync_shader_effects);
        app
    }

    fn effect(shader_type: &str) -> ShaderEffectData {
        ShaderEffectData { shader_type: shader_type.to_string(), ..default() }
    }

    fn red(app: &mut App) -> MeshMaterial3d<StandardMaterial> {
        MeshMaterial3d(app.world_mut().resource_mut::<Assets<StandardMaterial>>().add(StandardMaterial::from(Color::srgb(1.0, 0.0, 0.0))))
    }

    /// What draws the object, and with which colour below the effect.
    fn drawn(app: &App, object: Entity) -> (&'static str, u32, Color) {
        let world = app.world();
        let (standard, effect, own) = (
            world.get::<MeshMaterial3d<StandardMaterial>>(object),
            world.get::<MeshMaterial3d<ForgeMaterial>>(object),
            world.get::<MeshMaterial3d<CustomWgslMaterial>>(object),
        );
        match (standard, effect, own) {
            (Some(material), None, None) => ("standard", 0, world.resource::<Assets<StandardMaterial>>().get(material).unwrap().base_color),
            (None, Some(material), None) => {
                let material = world.resource::<Assets<ForgeMaterial>>().get(material).unwrap();
                ("effect", material.extension.shader_type, material.base.base_color)
            }
            (None, None, Some(material)) => ("own", 0, world.resource::<Assets<CustomWgslMaterial>>().get(material).unwrap().base.base_color),
            other => panic!("exactly one material: {}", [other.0.is_some(), other.1.is_some(), other.2.is_some()].iter().filter(|is| **is).count()),
        }
    }

    /// As a scene that is opened spawns it: the data and the plain material together.
    #[test]
    fn an_object_is_drawn_with_the_effect_that_its_data_name() {
        let mut app = app();
        let red_material = red(&mut app);
        let object = app.world_mut().spawn((red_material, effect("hologram"))).id();
        let color = Color::srgb(1.0, 0.0, 0.0);
        app.update();
        assert_eq!(drawn(&app, object), ("effect", 2, color));
        for (shader_type, expected) in [
            ("toon", ("effect", 5, color)), (OWN_SHADER, ("own", 0, color)), ("none", ("standard", 0, color)),
            (OWN_SHADER, ("own", 0, color)), ("dissolve", ("effect", 1, color)), ("none", ("effect", 0, color)),
        ] {
            app.world_mut().entity_mut(object).insert(effect(shader_type));
            app.update();
            assert_eq!(drawn(&app, object), expected, "{shader_type}");
        }
    }

    #[test]
    fn undo_of_the_first_effect_draws_the_plain_object() {
        for (shader_type, expected) in [("toon", "effect"), (OWN_SHADER, "standard")] {
            let mut app = app();
            let red_material = red(&mut app);
            let object = app.world_mut().spawn((red_material, effect(shader_type))).id();
            app.update();
            app.world_mut().entity_mut(object).remove::<ShaderEffectData>();
            app.update();
            let (kind, number, _) = drawn(&app, object);
            assert_eq!((kind, number), (expected, 0));
        }
    }

    #[test]
    fn a_copy_without_a_material_gets_one_and_a_light_does_not() {
        let mut app = app();
        let copy = app.world_mut().spawn((MaterialData { base_color: [0.0, 1.0, 0.0, 1.0], ..default() }, effect("toon"))).id();
        let light = app.world_mut().spawn(effect("toon")).id();
        app.update();
        assert_eq!(drawn(&app, copy).0, "effect");
        assert!(app.world().get::<MeshMaterial3d<ForgeMaterial>>(light).is_none());
    }

    /// The pattern of a hologram and a force field is in their transparency (#10850).
    #[test]
    fn a_hologram_and_a_force_field_are_seen_through_and_nothing_else_changes() {
        let mut app = app();
        let red_material = red(&mut app);
        let masked = MaterialData { alpha_mode: crate::core::material::MaterialAlphaMode::Mask, ..default() };
        let object = app.world_mut().spawn((red_material, masked, effect("hologram"))).id();
        let mut alpha_mode = |app: &mut App| {
            app.update();
            let handle = &app.world().get::<MeshMaterial3d<ForgeMaterial>>(object).unwrap().0;
            app.world().resource::<Assets<ForgeMaterial>>().get(handle).unwrap().base.alpha_mode
        };
        assert_eq!(alpha_mode(&mut app), AlphaMode::Blend);
        for (shader_type, expected) in [
            ("toon", AlphaMode::Mask(0.5)), ("force_field", AlphaMode::Blend), ("none", AlphaMode::Mask(0.5)), ("hologram", AlphaMode::Blend),
        ] {
            app.world_mut().entity_mut(object).insert(effect(shader_type));
            assert_eq!(alpha_mode(&mut app), expected, "{shader_type}");
        }
        app.world_mut().entity_mut(object).remove::<ShaderEffectData>();
        assert_eq!(alpha_mode(&mut app), AlphaMode::Mask(0.5), "after undo of the first effect");
    }

    /// The starting values are for choosing an effect. A saved scene keeps its own (#10850).
    #[test]
    fn a_saved_effect_is_opened_with_its_own_values() {
        let saved = ShaderEffectData { shader_type: "force_field".into(), ..default() };
        let opened: ShaderEffectData = serde_json::from_str(&serde_json::to_string(&saved).unwrap()).unwrap();
        assert_eq!((opened.emission_strength, opened.custom_color, opened.fresnel_power), (0.0, [0.0, 1.0, 1.0, 1.0], 3.0));
        let short: ShaderEffectData = serde_json::from_str(r#"{"shaderType":"force_field"}"#).unwrap();
        assert_eq!(short.emission_strength, 0.0);
    }

    /// `apply_custom_shader` uses the same material, with a slot instead of a type.
    #[test]
    fn an_object_keeps_its_slot_when_its_data_name_no_effect() {
        let mut app = app();
        let slotted = ForgeMaterial { base: default(), extension: ForgeShaderExtension { custom_slot: 3, ..default() } };
        let handle = app.world_mut().resource_mut::<Assets<ForgeMaterial>>().add(slotted);
        app.world_mut().spawn((MeshMaterial3d(handle.clone()), effect("none")));
        app.update();
        assert_eq!(app.world().resource::<Assets<ForgeMaterial>>().get(&handle).unwrap().extension.custom_slot, 3);
    }
}
