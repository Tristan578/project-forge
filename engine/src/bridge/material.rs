//! Material, lighting, environment, skybox, post-processing, coordinate mode, and shader systems.

use bevy::prelude::*;
use crate::core::{
    material::MaterialData,
    shader_effects::{ShaderEffectData, ForgeMaterial},
};

// Editor-only imports. Four systems in this file survive a `runtime` build —
// `sync_extended_material_data`, `sync_custom_wgsl_uniforms`,
// `sync_forge_shader_time` and `apply_custom_wgsl_source_updates` — and they
// need just `MaterialData`, `ShaderEffectData` and `ForgeMaterial` (the WGSL
// drain names its own types by full path). Everything below feeds the
// selection-emit, environment, post-processing and shader appliers, all
// of which already carry `#[cfg(not(feature = "runtime"))]`.
#[cfg(not(feature = "runtime"))]
use crate::core::{
    environment::{self, EnvironmentSettings},
    entity_id::EntityId,
    gizmo::CoordinateMode,
    lighting::LightData,
    pending_commands::PendingCommands,
    post_processing::PostProcessingSettings,
};
#[cfg(not(feature = "runtime"))]
use crate::bridge::{events, Selection, SelectionChangedEvent};

/// System that emits material data when the primary selection has a MaterialData component.
#[cfg(not(feature = "runtime"))]
pub(super) fn emit_material_on_selection(
    selection: Res<Selection>,
    query: Query<(&EntityId, &MaterialData), Changed<MaterialData>>,
    selection_query: Query<(&EntityId, &MaterialData)>,
    mut selection_events: MessageReader<SelectionChangedEvent>,
) {
    // Emit on selection change
    for _event in selection_events.read() {
        if let Some(primary) = selection.primary {
            if let Ok((entity_id, mat_data)) = selection_query.get(primary) {
                events::emit_material_changed(&entity_id.0, mat_data);
            }
        }
    }

    // Emit when material data changes on selected entity
    if let Some(primary) = selection.primary {
        if let Ok((entity_id, mat_data)) = query.get(primary) {
            events::emit_material_changed(&entity_id.0, mat_data);
        }
    }
}

/// System that emits light data when the primary selection has a LightData component.
#[cfg(not(feature = "runtime"))]
pub(super) fn emit_light_on_selection(
    selection: Res<Selection>,
    query: Query<(&EntityId, &LightData), Changed<LightData>>,
    selection_query: Query<(&EntityId, &LightData)>,
    mut selection_events: MessageReader<SelectionChangedEvent>,
) {
    // Emit on selection change
    for _event in selection_events.read() {
        if let Some(primary) = selection.primary {
            if let Ok((entity_id, light_data)) = selection_query.get(primary) {
                events::emit_light_changed(&entity_id.0, light_data);
            }
        }
    }

    // Emit when light data changes on selected entity
    if let Some(primary) = selection.primary {
        if let Ok((entity_id, light_data)) = query.get(primary) {
            events::emit_light_changed(&entity_id.0, light_data);
        }
    }
}

/// System that changes the environment and its sky, in the order that was sent.
#[cfg(not(feature = "runtime"))]
pub(super) fn apply_environment_changes(world: &mut World) {
    if environment::apply_environment_changes(world) {
        // The full state.
        events::emit_environment_changed(world.resource::<EnvironmentSettings>());
    }
}

/// System that applies pending post-processing updates from the bridge.
#[cfg(not(feature = "runtime"))]
pub(super) fn apply_post_processing_updates(
    mut pending: ResMut<PendingCommands>,
    mut settings: ResMut<PostProcessingSettings>,
) {
    for update in pending.post_processing_updates.drain(..) {
        match update.change.apply_to(&*settings, &PostProcessingSettings::all_effects()) {
            Ok(changed) => *settings = changed,
            // The command checked the types already.
            Err(error) => tracing::warn!("update_post_processing was not applied: {error}"),
        }

        // Emit event back to React with full state
        events::emit_post_processing_changed(&settings);
    }
}

/// System that applies pending coordinate mode updates from the bridge.
#[cfg(not(feature = "runtime"))]
pub(super) fn apply_pending_coordinate_mode(
    mut pending: ResMut<PendingCommands>,
    mut coordinate_mode: ResMut<CoordinateMode>,
) {
    if let Some(new_mode) = pending.coordinate_mode_update.take() {
        *coordinate_mode = new_mode;

        // Emit event to React
        #[derive(serde::Serialize)]
        #[serde(rename_all = "camelCase")]
        struct CoordinateModePayload {
            mode: CoordinateMode,
            display_name: &'static str,
        }

        events::emit_event("COORDINATE_MODE_CHANGED", &CoordinateModePayload {
            mode: new_mode,
            display_name: new_mode.display_name(),
        });
    }
}

/// System that syncs MaterialData changes to ExtendedMaterial entities (always-active).
pub(super) fn sync_extended_material_data(
    query: Query<(&MaterialData, &MeshMaterial3d<ForgeMaterial>), Changed<MaterialData>>,
    mut ext_materials: ResMut<Assets<ForgeMaterial>>,
    texture_handles: Res<crate::core::asset_manager::TextureHandleMap>,
) {
    for (data, handle) in query.iter() {
        if let Some(mut ext_mat) = ext_materials.get_mut(handle) {
            crate::core::material::apply_material_data_to_standard(&mut ext_mat.base, data, &texture_handles);
        }
    }
}

/// System that emits shader data when the primary selection has a ShaderEffectData component (editor-only).
#[cfg(not(feature = "runtime"))]
pub(super) fn emit_shader_on_selection(
    selection: Res<Selection>,
    query: Query<(&EntityId, &ShaderEffectData), Changed<ShaderEffectData>>,
    selection_query: Query<(&EntityId, Option<&ShaderEffectData>)>,
    mut selection_events: MessageReader<SelectionChangedEvent>,
) {
    // Emit on selection change
    for _event in selection_events.read() {
        if let Some(primary) = selection.primary {
            if let Ok((entity_id, shader_data)) = selection_query.get(primary) {
                events::emit_shader_changed(&entity_id.0, shader_data);
            }
        }
    }

    // Emit when shader data changes on selected entity
    if let Some(primary) = selection.primary {
        if let Ok((entity_id, shader_data)) = query.get(primary) {
            events::emit_shader_changed(&entity_id.0, Some(shader_data));
        }
    }
}

/// System that applies custom WGSL source updates by hot-swapping the Shader asset.
///
/// Hot-swapping the Shader asset at CUSTOM_WGSL_SHADER_HANDLE triggers Bevy's
/// pipeline recompilation for all `CustomWgslMaterial` instances automatically.
///
/// Compiled in EVERY build, including `runtime`: `apply_scene_load` runs there
/// too (#10195) and queues a hot-swap for a scene that carries custom WGSL, so
/// without this drain an exported game rendered its custom-shader materials
/// with the passthrough shader. Types are named by full path because this
/// file's `PendingCommands` and `events` imports are editor-only.
pub(super) fn apply_custom_wgsl_source_updates(
    mut pending: ResMut<crate::core::pending_commands::PendingCommands>,
    mut source: ResMut<crate::core::custom_wgsl::CustomWgslSource>,
    mut shaders: ResMut<Assets<bevy::shader::Shader>>,
) {
    use crate::core::custom_wgsl::{validate_wgsl_source, CUSTOM_WGSL_SHADER_HANDLE};

    const TEMPLATE: &str = include_str!("../shaders/custom_wgsl_template.wgsl");
    const INJECTION_COMMENT: &str = "    // FORGE_USER_CODE_INJECTION_POINT\n    return base_color;";

    for update in pending.custom_wgsl_source_updates.drain(..) {
        // Validate again in the ECS system for safety.
        let validation = validate_wgsl_source(&update.user_code);
        if !validation.valid {
            source.compile_status = "error".to_string();
            source.compile_error = validation.error;
            source.user_code = update.user_code;
            source.name = update.name;
            crate::bridge::events::emit_custom_wgsl_source_changed(&source);
            continue;
        }

        // Inject user code into the template, replacing the placeholder.
        let user_code_indented = update
            .user_code
            .lines()
            .map(|line| format!("    {}", line))
            .collect::<Vec<_>>()
            .join("\n");

        // Guard: verify the injection placeholder exists in the template before replacing.
        // If it is missing (e.g. template file was accidentally modified) the composed
        // shader would be silently identical to the template, leading to confusing results.
        if !TEMPLATE.contains(INJECTION_COMMENT) {
            source.compile_status = "error".to_string();
            source.compile_error = Some(
                "Internal error: WGSL template is missing the injection placeholder".to_string(),
            );
            source.user_code = update.user_code;
            source.name = update.name;
            tracing::error!("WGSL template missing FORGE_USER_CODE_INJECTION_POINT placeholder");
            crate::bridge::events::emit_custom_wgsl_source_changed(&source);
            continue;
        }

        let composed = TEMPLATE.replace(INJECTION_COMMENT, &user_code_indented);

        // Hot-swap the Shader asset. Bevy detects asset changes and recompiles
        // render pipelines for all materials using CUSTOM_WGSL_SHADER_HANDLE.
        if let Err(err) = shaders.insert(
            CUSTOM_WGSL_SHADER_HANDLE.id(),
            bevy::shader::Shader::from_wgsl(composed, "shaders/custom_wgsl_user.wgsl"),
        ) {
            source.compile_status = "error".to_string();
            source.compile_error = Some(format!("Shader asset insert failed: {err}"));
            tracing::error!("Failed to hot-swap custom WGSL shader: {err}");
        } else {
            source.compile_status = "ok".to_string();
            source.compile_error = None;
            tracing::info!("Custom WGSL shader hot-swapped: {}", update.name);
        }

        source.user_code = update.user_code;
        source.name = update.name;
        crate::bridge::events::emit_custom_wgsl_source_changed(&source);
    }
}

// === Mega-shader bridge systems ============================================

/// System that processes `register_custom_shader` requests.
///
/// Inserts the WGSL body into `CustomShaderRegistry` and marks it dirty so
/// `restitch_custom_shaders` regenerates the combined shader on the same frame.
#[cfg(not(feature = "runtime"))]
pub(super) fn apply_register_custom_shader_requests(
    mut pending: ResMut<PendingCommands>,
    mut registry: ResMut<crate::core::custom_wgsl::CustomShaderRegistry>,
) {
    use crate::core::custom_wgsl::CustomShaderSlot;

    for req in pending.register_custom_shader_requests.drain(..) {
        let slot_data = CustomShaderSlot {
            name: req.name.clone(),
            wgsl_function_body: req.wgsl_code,
            param_names: req.param_names,
            compiled: false,
        };
        match registry.register(req.slot, slot_data) {
            Ok(()) => tracing::info!("Registered custom shader slot {} ({})", req.slot, req.name),
            Err(e) => tracing::error!("Failed to register custom shader slot {}: {}", req.slot, e),
        }
    }
}

/// System that processes `remove_custom_shader_slot` requests.
///
/// Clears the slot from `CustomShaderRegistry` and marks it dirty.
#[cfg(not(feature = "runtime"))]
pub(super) fn apply_remove_custom_shader_slot_requests(
    mut pending: ResMut<PendingCommands>,
    mut registry: ResMut<crate::core::custom_wgsl::CustomShaderRegistry>,
) {
    for req in pending.remove_custom_shader_requests.drain(..) {
        registry.remove(req.slot);
        tracing::info!("Removed custom shader slot {}", req.slot);
    }
}

/// System that re-stitches the forge_effects shader when `CustomShaderRegistry` is dirty.
///
/// Regenerates all 8 slot function bodies, replaces the injection block in the
/// base shader template, and hot-swaps the shader asset at `FORGE_EFFECTS_SHADER_HANDLE`.
/// Bevy's asset system then triggers pipeline recompilation automatically.
#[cfg(not(feature = "runtime"))]
pub(super) fn restitch_custom_shaders(
    mut registry: ResMut<crate::core::custom_wgsl::CustomShaderRegistry>,
    mut shaders: ResMut<Assets<bevy::shader::Shader>>,
) {
    use crate::core::shader_effects::FORGE_EFFECTS_SHADER_HANDLE_PUB;

    if !registry.dirty {
        return;
    }
    registry.dirty = false;

    const BASE: &str = include_str!("../shaders/forge_effects.wgsl");
    const INJECT_START: &str = "// FORGE_CUSTOM_SLOT_INJECTION_START\n";
    const INJECT_END: &str = "// FORGE_CUSTOM_SLOT_INJECTION_END";

    // Find the injection block boundaries.
    let start_pos = match BASE.find(INJECT_START) {
        Some(p) => p + INJECT_START.len(),
        None => {
            tracing::error!("forge_effects.wgsl is missing FORGE_CUSTOM_SLOT_INJECTION_START marker");
            return;
        }
    };
    let end_pos = match BASE.find(INJECT_END) {
        Some(p) => p,
        None => {
            tracing::error!("forge_effects.wgsl is missing FORGE_CUSTOM_SLOT_INJECTION_END marker");
            return;
        }
    };

    let prefix = &BASE[..start_pos];
    let suffix = &BASE[end_pos..]; // includes the END comment itself

    let slot_functions = registry.build_combined_wgsl();
    let composed = format!("{prefix}{slot_functions}{suffix}");

    if let Err(err) = shaders.insert(
        FORGE_EFFECTS_SHADER_HANDLE_PUB.id(),
        bevy::shader::Shader::from_wgsl(composed, "shaders/forge_effects_composed.wgsl"),
    ) {
        tracing::error!("Failed to restitch mega-shader: {err}");
    } else {
        tracing::info!("Mega-shader restitched successfully");
        // Mark all registered slots as compiled.
        for slot in registry.slots.iter_mut().flatten() {
            slot.compiled = true;
        }
    }
}

// === End mega-shader systems ===============================================

/// System that syncs time to all CustomWgslMaterial entities each frame.
///
/// Also syncs user_color from ShaderEffectData when present, so per-entity
/// color variation is possible even with a shared shader source.
pub(super) fn sync_custom_wgsl_uniforms(
    time: Res<Time>,
    shader_query: Query<(
        Option<&ShaderEffectData>,
        &MeshMaterial3d<crate::core::custom_wgsl::CustomWgslMaterial>,
    )>,
    mut custom_materials: ResMut<Assets<crate::core::custom_wgsl::CustomWgslMaterial>>,
) {
    let t = time.elapsed_secs();
    for (shader_data, handle) in shader_query.iter() {
        if let Some(mut mat) = custom_materials.get_mut(handle) {
            mat.extension.time = t;
            if let Some(data) = shader_data {
                mat.extension.user_color = Vec4::new(
                    data.custom_color[0],
                    data.custom_color[1],
                    data.custom_color[2],
                    data.custom_color[3],
                );
            }
        }
    }
}

/// Sync elapsed time to all ForgeMaterial instances each frame so that
/// built-in effects and custom mega-shader slots can animate.
pub(super) fn sync_forge_shader_time(
    time: Res<Time>,
    query: Query<&MeshMaterial3d<ForgeMaterial>>,
    mut materials: ResMut<Assets<ForgeMaterial>>,
) {
    let t = time.elapsed_secs();
    for handle in query.iter() {
        if let Some(mut mat) = materials.get_mut(handle) {
            mat.extension.time = t;
        }
    }
}
