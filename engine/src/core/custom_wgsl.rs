//! Scene-global custom WGSL shader source system.
//!
//! Allows users to write arbitrary WGSL fragment code that replaces the
//! standard PBR output for entities using shader_type = "custom_wgsl".
//! Because Bevy's `MaterialExtension::fragment_shader()` is a static method
//! (not per-instance), a single shader asset handle is shared. The user's
//! code is injected into a template and the Shader asset is hot-swapped at
//! the fixed handle, triggering automatic recompilation.
//!
//! The mega-shader registry extends this with 8 independent slots, each
//! holding a named WGSL function. Entities opt in via `custom_slot` (1-8)
//! on their `ForgeShaderExtension`. The combined shader is regenerated
//! whenever a slot is registered or removed.

use bevy::asset::uuid_handle;
use bevy::pbr::{ExtendedMaterial, MaterialExtension};
use bevy::prelude::*;
use bevy::render::render_resource::AsBindGroup;
use bevy::shader::{Shader, ShaderRef};
use serde::{Deserialize, Serialize};

/// Maximum WGSL source code length in bytes (64KB).
pub const MAX_WGSL_SOURCE_LENGTH: usize = 65_536;

/// Number of independent custom shader slots.
pub const CUSTOM_SHADER_SLOT_COUNT: usize = 8;

/// Stable handle for the custom WGSL shader asset.
/// Using a UUID handle avoids `embedded_asset!` macro issues on Windows.
pub const CUSTOM_WGSL_SHADER_HANDLE: Handle<Shader> =
    uuid_handle!("f09eeffc-e750-4001-a000-000000000002");

// --- Default helpers for serde ---
fn default_status() -> String {
    "ok".to_string()
}

/// Scene-global custom WGSL shader configuration stored as a Bevy `Resource`.
///
/// Only ONE custom WGSL source exists per scene. Entities opt-in by setting
/// `shader_type = "custom_wgsl"` on their `ShaderEffectData`. The user's
/// WGSL function body is injected into a template and the compiled shader
/// is shared by all entities using `CustomWgslMaterial`.
#[derive(Resource, Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomWgslSource {
    /// User-authored WGSL function body.
    /// Receives: base_color, world_pos, world_normal, uv, time, user_params, user_color.
    /// Must return: vec4<f32>.
    pub user_code: String,

    /// Human-readable shader name.
    pub name: String,

    /// Compilation status: "ok", "error", or "pending".
    #[serde(default = "default_status")]
    pub compile_status: String,

    /// Error message from last compilation attempt.
    #[serde(default)]
    pub compile_error: Option<String>,
}

impl Default for CustomWgslSource {
    fn default() -> Self {
        Self {
            user_code: "return base_color;".to_string(),
            name: "Custom WGSL".to_string(),
            compile_status: "ok".to_string(),
            compile_error: None,
        }
    }
}

// ─── Mega-shader registry ───────────────────────────────────────────────────

/// One named WGSL slot in the mega-shader registry.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomShaderSlot {
    /// Human-readable name shown in the ShaderInspector.
    pub name: String,
    /// WGSL function body.  The bridge wraps this into
    /// `fn custom_shader_N(color, uv, time, params) -> vec4<f32>`.
    pub wgsl_function_body: String,
    /// Optional parameter name hints (up to 16 floats).
    pub param_names: Vec<String>,
    /// Whether the last injection/hot-swap succeeded.
    pub compiled: bool,
}

/// Registry of up to 8 independent custom WGSL shader slots.
///
/// Stored as a Bevy resource. When any slot changes the bridge's
/// `restitch_custom_shaders` system regenerates the combined WGSL
/// and hot-swaps the shader asset.
#[derive(Resource, Default)]
pub struct CustomShaderRegistry {
    pub slots: [Option<CustomShaderSlot>; CUSTOM_SHADER_SLOT_COUNT],
    /// Set to true by command handlers; cleared by the restitch system.
    pub dirty: bool,
}

impl CustomShaderRegistry {
    /// Register or replace a slot (0-indexed, range 0–7).
    pub fn register(&mut self, slot: usize, data: CustomShaderSlot) -> Result<(), String> {
        if slot >= CUSTOM_SHADER_SLOT_COUNT {
            return Err(format!("Slot {slot} out of range (max {})", CUSTOM_SHADER_SLOT_COUNT - 1));
        }
        self.slots[slot] = Some(data);
        self.dirty = true;
        Ok(())
    }

    /// Clear a slot.
    pub fn remove(&mut self, slot: usize) {
        if slot < CUSTOM_SHADER_SLOT_COUNT {
            self.slots[slot] = None;
            self.dirty = true;
        }
    }

    /// Get a reference to a slot.
    pub fn get(&self, slot: usize) -> Option<&CustomShaderSlot> {
        self.slots.get(slot)?.as_ref()
    }

    /// Return the index of the first empty slot, or None if all 8 are occupied.
    pub fn next_available_slot(&self) -> Option<usize> {
        self.slots.iter().position(|s| s.is_none())
    }

    /// Build the combined WGSL containing one function per registered slot.
    /// Unregistered slots get a passthrough stub.
    /// Returns an error string if any slot's body would escape the wrapping function.
    pub fn build_combined_wgsl(&self) -> String {
        let mut functions = String::new();
        for i in 0..CUSTOM_SHADER_SLOT_COUNT {
            let fn_name = format!("custom_shader_{}", i + 1);
            match &self.slots[i] {
                Some(slot) => {
                    // Security: reject bodies that could escape the wrapping function.
                    // Track brace balance — if it hits zero, the user code has closed
                    // the wrapping function and anything after is injected at top-level.
                    if slot.wgsl_function_body.contains("FORGE_USER_CODE_INJECTION_POINT") {
                        tracing::warn!("Slot {} rejected: contains injection point marker", i);
                        functions.push_str(&format!(
                            "fn {fn_name}(color: vec4<f32>, uv: vec2<f32>, time: f32, params: array<f32, 16>) -> vec4<f32> {{\n    return color;\n}}\n\n"
                        ));
                        continue;
                    }
                    let mut balance: i32 = 0;
                    let mut escaped = false;
                    // Comment-and-string-aware brace scanner: skip braces inside
                    // // line comments, /* */ block comments, and "..." string literals
                    // so they do not affect balance.
                    let body = &slot.wgsl_function_body;
                    let bytes = body.as_bytes();
                    let len = bytes.len();
                    let mut byte_i = 0;
                    while byte_i < len {
                        // Check for block comment start /*
                        if byte_i + 1 < len && bytes[byte_i] == b'/' && bytes[byte_i + 1] == b'*' {
                            byte_i += 2;
                            // Advance until */ or end of string
                            while byte_i + 1 < len {
                                if bytes[byte_i] == b'*' && bytes[byte_i + 1] == b'/' {
                                    byte_i += 2;
                                    break;
                                }
                                byte_i += 1;
                            }
                            continue;
                        }
                        // Check for line comment start //
                        if byte_i + 1 < len && bytes[byte_i] == b'/' && bytes[byte_i + 1] == b'/' {
                            byte_i += 2;
                            // Advance until newline or end of string
                            while byte_i < len && bytes[byte_i] != b'\n' {
                                byte_i += 1;
                            }
                            continue;
                        }
                        // Skip string literals — advance past the closing unescaped `"`
                        if bytes[byte_i] == b'"' {
                            byte_i += 1;
                            while byte_i < len {
                                if bytes[byte_i] == b'\\' {
                                    // Escape sequence: skip the next character
                                    byte_i += 2;
                                    continue;
                                }
                                if bytes[byte_i] == b'"' {
                                    byte_i += 1;
                                    break;
                                }
                                byte_i += 1;
                            }
                            continue;
                        }
                        match bytes[byte_i] {
                            b'{' => balance += 1,
                            b'}' => {
                                balance -= 1;
                                // balance == -1 means the user body has closed the wrapping '{',
                                // which would terminate the enclosing function.
                                if balance < 0 {
                                    escaped = true;
                                    break;
                                }
                            }
                            _ => {}
                        }
                        byte_i += 1;
                    }
                    if escaped {
                        tracing::warn!("Slot {} rejected: brace escape detected in WGSL body", i);
                        functions.push_str(&format!(
                            "fn {fn_name}(color: vec4<f32>, uv: vec2<f32>, time: f32, params: array<f32, 16>) -> vec4<f32> {{\n    return color;\n}}\n\n"
                        ));
                        continue;
                    }
                    // Indent the user body by 4 spaces
                    let indented = slot
                        .wgsl_function_body
                        .lines()
                        .map(|l| format!("    {l}"))
                        .collect::<Vec<_>>()
                        .join("\n");
                    functions.push_str(&format!(
                        "fn {fn_name}(color: vec4<f32>, uv: vec2<f32>, time: f32, params: array<f32, 16>) -> vec4<f32> {{\n{indented}\n}}\n\n"
                    ));
                }
                None => {
                    // Stub: pass-through
                    functions.push_str(&format!(
                        "fn {fn_name}(color: vec4<f32>, uv: vec2<f32>, time: f32, params: array<f32, 16>) -> vec4<f32> {{\n    return color;\n}}\n\n"
                    ));
                }
            }
        }
        functions
    }
}

// ─── WGSL validation ────────────────────────────────────────────────────────

/// Validation result for WGSL source code (lightweight heuristic checks).
pub struct WgslValidation {
    pub valid: bool,
    pub error: Option<String>,
}

/// Validate WGSL source code via lightweight heuristic checks.
/// These are not GPU-level checks — they guard against obvious mistakes
/// and security violations (binding hijacking, storage writes, etc.).
pub fn validate_wgsl_source(code: &str) -> WgslValidation {
    if code.len() > MAX_WGSL_SOURCE_LENGTH {
        return WgslValidation {
            valid: false,
            error: Some(format!(
                "Source exceeds maximum length of {} bytes",
                MAX_WGSL_SOURCE_LENGTH
            )),
        };
    }

    // Forbid binding redefinition — prevents hijacking the engine's uniform layout.
    if code.contains("@group") || code.contains("@binding") {
        return WgslValidation {
            valid: false,
            error: Some(
                "Custom code must not contain @group or @binding declarations".to_string(),
            ),
        };
    }

    // Forbid function redefinition that would break the template.
    if code.contains("fn fragment") || code.contains("fn vertex") {
        return WgslValidation {
            valid: false,
            error: Some(
                "Custom code must not redefine fragment or vertex entry points".to_string(),
            ),
        };
    }

    // Forbid storage writes — no GPU side-effects outside the fragment output.
    if code.contains("textureStore") || code.contains("atomicStore") {
        return WgslValidation {
            valid: false,
            error: Some("Custom code must not perform storage writes".to_string()),
        };
    }

    // Check balanced braces to catch obvious syntax errors early.
    // Comment-and-string-aware: skip braces inside // line comments,
    // /* */ block comments, and "..." string literals.
    {
        let bytes = code.as_bytes();
        let len = bytes.len();
        let mut i = 0;
        let mut open: i32 = 0;
        let mut close: i32 = 0;
        while i < len {
            // Block comment /*
            if i + 1 < len && bytes[i] == b'/' && bytes[i + 1] == b'*' {
                i += 2;
                while i + 1 < len {
                    if bytes[i] == b'*' && bytes[i + 1] == b'/' {
                        i += 2;
                        break;
                    }
                    i += 1;
                }
                continue;
            }
            // Line comment //
            if i + 1 < len && bytes[i] == b'/' && bytes[i + 1] == b'/' {
                i += 2;
                while i < len && bytes[i] != b'\n' {
                    i += 1;
                }
                continue;
            }
            // String literal — skip past the closing unescaped `"`
            if bytes[i] == b'"' {
                i += 1;
                while i < len {
                    if bytes[i] == b'\\' {
                        // Escape sequence: skip the next character
                        i += 2;
                        continue;
                    }
                    if bytes[i] == b'"' {
                        i += 1;
                        break;
                    }
                    i += 1;
                }
                continue;
            }
            match bytes[i] {
                b'{' => open += 1,
                b'}' => close += 1,
                _ => {}
            }
            i += 1;
        }
        if open != close {
            return WgslValidation {
                valid: false,
                error: Some(format!(
                    "Unbalanced braces: {} open, {} close",
                    open, close
                )),
            };
        }
    }

    WgslValidation {
        valid: true,
        error: None,
    }
}

// --- GPU Types ---

/// GPU uniform block for the custom WGSL extension.
/// All fields are packed into a single UBO at binding 101.
#[derive(Asset, AsBindGroup, Reflect, Debug, Clone)]
pub struct CustomWgslExtension {
    #[uniform(101)]
    pub time: f32,
    #[uniform(101)]
    pub _pad0: f32,
    #[uniform(101)]
    pub _pad1: f32,
    #[uniform(101)]
    pub _pad2: f32,
    #[uniform(101)]
    pub user_color: Vec4,
    #[uniform(101)]
    pub resolution: Vec2,
    #[uniform(101)]
    pub _pad3: Vec2,
    // user_params as a flat array — 8 vec4s = 32 floats mapped into 8 separate fields
    // to work around AsBindGroup limitations with fixed-size arrays.
    #[uniform(101)]
    pub user_params_0: Vec4,
    #[uniform(101)]
    pub user_params_1: Vec4,
    #[uniform(101)]
    pub user_params_2: Vec4,
    #[uniform(101)]
    pub user_params_3: Vec4,
}

impl Default for CustomWgslExtension {
    fn default() -> Self {
        Self {
            time: 0.0,
            _pad0: 0.0,
            _pad1: 0.0,
            _pad2: 0.0,
            user_color: Vec4::ONE,
            resolution: Vec2::new(1920.0, 1080.0),
            _pad3: Vec2::ZERO,
            user_params_0: Vec4::ZERO,
            user_params_1: Vec4::ZERO,
            user_params_2: Vec4::ZERO,
            user_params_3: Vec4::ZERO,
        }
    }
}

impl MaterialExtension for CustomWgslExtension {
    fn fragment_shader() -> ShaderRef {
        CUSTOM_WGSL_SHADER_HANDLE.into()
    }
}

/// Type alias for the custom WGSL extended material.
pub type CustomWgslMaterial = ExtendedMaterial<StandardMaterial, CustomWgslExtension>;

/// Plugin that registers the custom WGSL shader system.
pub struct CustomWgslPlugin;

impl Plugin for CustomWgslPlugin {
    fn build(&self, app: &mut App) {
        // Register the default custom WGSL shader (passthrough template).
        // This will be hot-swapped when the user provides custom code.
        if let Err(err) = app
            .world_mut()
            .resource_mut::<Assets<Shader>>()
            .insert(
                CUSTOM_WGSL_SHADER_HANDLE.id(),
                Shader::from_wgsl(
                    include_str!("../shaders/custom_wgsl_template.wgsl"),
                    "shaders/custom_wgsl_template.wgsl",
                ),
            )
        {
            tracing::warn!("Failed to register custom WGSL shader: {err}");
        }

        // Register the ExtendedMaterial type so Bevy creates the render pipeline.
        app.add_plugins(MaterialPlugin::<CustomWgslMaterial>::default());

        // Insert the default resource (passthrough, no user code yet).
        app.insert_resource(CustomWgslSource::default());

        // Insert the mega-shader registry (empty, all stubs).
        app.init_resource::<CustomShaderRegistry>();
    }
}

#[cfg(test)]
mod bind_group_tests {
    /// Bevy moved materials to another bind group, and the shaders named the old one by its
    /// number. The pipeline was refused, and each effect ended the drawing of the whole view.
    #[test]
    fn our_shaders_let_bevy_say_where_materials_are() {
        for (name, shader) in [
            ("custom_wgsl_template", include_str!("../shaders/custom_wgsl_template.wgsl")),
            ("forge_effects", include_str!("../shaders/forge_effects.wgsl")),
        ] {
            assert_eq!(shader.matches("@group(").count(), 1, "{name}");
            assert_eq!(shader.matches("@group(#{MATERIAL_BIND_GROUP})").count(), 1, "{name}");
        }
    }
}
