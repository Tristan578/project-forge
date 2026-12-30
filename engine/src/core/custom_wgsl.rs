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

use super::pending_commands::CustomWgslSourceUpdate;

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
            if close > open {
                return WgslValidation {
                    valid: false,
                    error: Some("Unbalanced braces: one closes what the code has not opened".to_string()),
                };
            }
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

/// The function around the code of the scene's own shader, as in `custom_wgsl_template.wgsl`.
const USER_EFFECT: &str = "fn user_effect(base_color: vec4<f32>, world_pos: vec3<f32>, world_normal: vec3<f32>, uv: vec2<f32>, time: f32, user_params_0: vec4<f32>, user_params_1: vec4<f32>, user_params_2: vec4<f32>, user_params_3: vec4<f32>, user_color: vec4<f32>) -> vec4<f32> {";
/// The function around the code of a slot, as in [`CustomShaderRegistry::build_combined_wgsl`].
const SLOT_EFFECT: &str = "fn custom_shader(color: vec4<f32>, uv: vec2<f32>, time: f32, params: array<f32, 16>) -> vec4<f32> {";

/// [`validate_wgsl_source`], and then whether the code is a shader at all. A graphics card that
/// is given one that is not stops the drawing of the whole view.
pub fn validate_user_effect(code: &str) -> WgslValidation {
    validate_body(USER_EFFECT, code)
}

/// The same for the code of a slot.
pub fn validate_slot_effect(code: &str) -> WgslValidation {
    validate_body(SLOT_EFFECT, code)
}

fn validate_body(function: &str, code: &str) -> WgslValidation {
    let first = validate_wgsl_source(code);
    if !first.valid {
        return first;
    }
    // Bevy works on lines that begin with it before anything else reads the shader, also in a
    // comment. In WGSL it means nothing.
    if code.contains('#') {
        return WgslValidation { valid: false, error: Some("Custom code must not contain #".to_string()) };
    }
    // The code begins on the second line.
    let shader = format!("{function}\n{code}\n}}");
    let refusal = match naga::front::wgsl::parse_str(&shader) {
        Err(error) => Some((error.location(&shader), error.message().to_string())),
        Ok(module) if !is_one_function(&module) => {
            Some((None, "Custom code must stay inside its function: it can declare no functions, structs or variables beside it".to_string()))
        }
        Ok(module) => naga::valid::Validator::new(naga::valid::ValidationFlags::all(), naga::valid::Capabilities::empty())
            .validate(&module)
            .err()
            .map(|error| {
                let mut text = error.as_inner().to_string();
                let mut cause = std::error::Error::source(error.as_inner());
                while let Some(inner) = cause {
                    text = format!("{text}: {inner}");
                    cause = inner.source();
                }
                // One of the places is the whole function, which says nothing.
                (error.spans().map(|(span, _)| span.location(&shader)).find(|at| at.line_number > 1), text)
            }),
    };
    WgslValidation {
        valid: refusal.is_none(),
        error: refusal.map(|(location, text)| match location {
            Some(at) if at.line_number > 1 => format!("Line {}: {text}", at.line_number - 1),
            _ => text,
        }),
    }
}

/// What a scene that is opened draws its own objects with. Code that is refused leaves the last
/// shader in place, which here is that of the scene before, so the one that does nothing goes first.
pub fn shader_of_opened_scene(source: &CustomWgslSource) -> [CustomWgslSourceUpdate; 2] {
    [&CustomWgslSource::default(), source].map(|CustomWgslSource { user_code, name, .. }| CustomWgslSourceUpdate {
        user_code: user_code.clone(),
        name: name.clone(),
    })
}

/// Whether nothing is there but the function around the code. Code that closes that function
/// early would otherwise bring its own beside it, which then stands in the real shader.
fn is_one_function(module: &naga::Module) -> bool {
    module.functions.len() == 1
        && module.entry_points.is_empty()
        && module.global_variables.is_empty()
        && module.constants.is_empty()
        && module.overrides.is_empty()
        // `modf` and `frexp` answer with structs of the language, which begin like this.
        && module.types.iter().all(|(_, kind)| {
            !matches!(kind.inner, naga::TypeInner::Struct { .. }) || kind.name.as_deref().is_some_and(|name| name.starts_with("__"))
        })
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
mod effect_tests {
    use super::{shader_of_opened_scene, validate_slot_effect, validate_user_effect, CustomWgslSource, SLOT_EFFECT, USER_EFFECT};

    #[test]
    fn code_that_is_no_shader_is_refused_with_its_line() {
        assert!(validate_user_effect(&CustomWgslSource::default().user_code).valid);
        assert!(validate_user_effect("let wave = sin(uv.x + time);\nreturn vec4<f32>(base_color.rgb * wave, user_color.a);").valid);
        assert!(validate_slot_effect("return color * params[3];").valid);
        for (code, line) in [
            ("return base_colour;", "Line 1"),
            ("let a = 1.0;\nreturn vec3<f32>(a);", "Line 2"),
            ("let a = ;\nreturn base_color;", "Line 1"),
            ("let a = 1.0;", ""),
        ] {
            let refused = validate_user_effect(code);
            assert!(!refused.valid, "{code}");
            assert!(refused.error.unwrap().starts_with(line), "{code}");
        }
    }

    /// A published or remixed game brings the code of a stranger.
    #[test]
    fn code_cannot_leave_its_function() {
        for escape in [
            "return base_color; } fn other(a: f32) -> f32 { return a;",
            "return base_color; } struct Mine { a: f32,",
            "return base_color; } const MINE = 1.0; fn other() {",
            "return base_color; } override mine: f32; fn other() {",
            "return base_color; } var<private> mine: f32; fn other() {",
            "return base_color; } @fragment fn mine() -> @location(0) vec4<f32> { return vec4<f32>(1.0);",
            "/*\n#import bevy_pbr::mesh_view_bindings::view\n*/ return base_color;",
            "return base_color; /*",
        ] {
            assert!(!validate_user_effect(escape).valid, "{escape}");
            assert!(!validate_slot_effect(&escape.replace("base_color", "color")).valid, "{escape}");
            // WGSL ends a line at a carriage return as well. The count of braces does not, so
            // this passes it, and the function that naga finds beside ours is what refuses it.
            if !escape.starts_with("/*") && !escape.ends_with("/*") {
                let (inside, outside) = escape.split_once(" } ").unwrap();
                let hidden = format!("{inside} // {{ \r}} {outside}");
                assert!(!validate_user_effect(&hidden).valid, "{hidden:?}");
            }
        }
        // What a function can do inside itself is not touched.
        let own = "const HALF = 0.5;\nvar sum = 0.0;\nfor (var i = 0; i < 3; i++) { sum += HALF; }\nlet parts = modf(sum);\nreturn vec4<f32>(parts.fract, parts.whole, 0.0, 1.0); // }";
        let checked = validate_user_effect(own);
        assert!(checked.valid, "{:?}", checked.error);
    }

    /// Code that is refused changes no shader, so a scene saved with it was drawn with the one of
    /// the scene before.
    #[test]
    fn a_scene_is_not_drawn_with_the_shader_of_the_scene_before() {
        let own = "return vec4<f32>(0.0, 1.0, 0.0, 1.0);";
        for (saved, drawn) in [(own, own), ("return base_colour;", "return base_color;")] {
            let scene = CustomWgslSource { user_code: saved.to_string(), ..Default::default() };
            let updates = shader_of_opened_scene(&scene);
            let last_accepted = updates.iter().filter(|update| validate_user_effect(&update.user_code).valid).next_back();
            assert_eq!(last_accepted.map(|update| update.user_code.as_str()), Some(drawn));
            assert_eq!(updates[1].user_code, saved, "the author finds the code again, with what is wrong");
        }
    }

    /// The code is checked in a function written here, and runs in the one of the shader.
    #[test]
    fn code_is_checked_with_the_names_that_it_can_use() {
        let words = |text: &str| text.split_whitespace().collect::<String>().replace(",)", ")");
        assert!(words(include_str!("../shaders/custom_wgsl_template.wgsl")).contains(&words(USER_EFFECT)));
        let slot = words(SLOT_EFFECT).replace("custom_shader", "custom_shader_1");
        assert!(words(&super::CustomShaderRegistry::default().build_combined_wgsl()).contains(&slot));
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
