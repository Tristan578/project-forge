//! Material, lighting, and environment command handlers.

use serde::Deserialize;
use crate::core::material::is_valid_attenuation_distance;
use crate::core::partial_change::PartialChange;
use crate::core::shader_effects::ShaderEffectData;
use crate::core::post_processing::PostProcessingSettings;
use crate::core::pending_commands::{
    queue_material_update_from_bridge, queue_light_update_from_bridge,
    queue_ambient_light_update_from_bridge, queue_environment_update_from_bridge,
    queue_post_processing_update_from_bridge,
    queue_shader_update_from_bridge, queue_shader_removal_from_bridge,
    queue_set_skybox_from_bridge, queue_remove_skybox_from_bridge,
    queue_update_skybox_from_bridge, queue_custom_skybox_from_bridge,
    queue_custom_wgsl_source_update_from_bridge,
    queue_register_custom_shader_from_bridge, queue_apply_custom_shader_from_bridge,
    queue_remove_custom_shader_slot_from_bridge,
    MaterialPatch, MaterialUpdate, LightPatch, LightUpdate, AmbientLightUpdate, EnvironmentUpdate,
    PostProcessingUpdate, ShaderUpdate, ShaderRemoval,
    SetSkyboxRequest, UpdateSkyboxRequest, SetCustomSkyboxRequest,
    CustomWgslSourceUpdate, QueryRequest,
    RegisterCustomShaderRequest, ApplyCustomShaderRequest, RemoveCustomShaderRequest,
};
use crate::core::custom_wgsl::{validate_slot_effect, validate_user_effect, CUSTOM_SHADER_SLOT_COUNT};

/// Material and lighting command dispatcher.
pub fn dispatch(command: &str, payload: &serde_json::Value) -> Option<super::CommandResult> {
    match command {
        "update_material" => Some(handle_update_material(payload.clone())),
        "set_custom_shader" => Some(handle_set_custom_shader(payload.clone())),
        "remove_custom_shader" => Some(handle_remove_custom_shader(payload.clone())),
        "get_shader" => {
            let entity_id = payload
                .get("entityId")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            if let Some(id) = entity_id {
                Some(super::handle_query(QueryRequest::ShaderData { entity_id: id }))
            } else {
                Some(Err("Missing entityId".to_string()))
            }
        }
        "list_shaders" => Some(handle_list_shaders(payload.clone())),
        "update_light" => Some(handle_update_light(payload.clone())),
        "update_ambient_light" => Some(handle_update_ambient_light(payload.clone())),
        "update_environment" => Some(handle_update_environment(payload.clone())),
        "update_post_processing" => Some(handle_update_post_processing(payload.clone())),
        "get_post_processing" => Some(super::handle_query(QueryRequest::PostProcessingState)),
        "set_skybox" => Some(handle_set_skybox(payload.clone())),
        "remove_skybox" => Some(handle_remove_skybox(payload.clone())),
        "update_skybox" => Some(handle_update_skybox(payload.clone())),
        "set_custom_skybox" => Some(handle_set_custom_skybox(payload.clone())),
        "set_custom_wgsl_source" => Some(handle_set_custom_wgsl_source(payload.clone())),
        "validate_wgsl" => Some(handle_validate_wgsl(payload.clone())),
        // Mega-shader commands
        "register_custom_shader" => Some(handle_register_custom_shader(payload.clone())),
        "apply_custom_shader" => Some(handle_apply_custom_shader(payload.clone())),
        "remove_custom_shader_slot" => Some(handle_remove_custom_shader_slot(payload.clone())),
        _ => None,
    }
}

/// Payload for update_material command.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateMaterialPayload {
    entity_id: String,
    #[serde(flatten)]
    patch: MaterialPatch,
}

/// The refusal for an explicit `attenuationDistance` number the engine will
/// not store. Names the field and the one spelling of infinity.
fn invalid_update_attenuation_distance(value: f32) -> String {
    format!(
        "update_material: attenuationDistance must be a finite number >= 0, got {value}; send null for infinity"
    )
}

/// Handle update_material command from React.
///
/// A field left out keeps the value that the object has: `apply_material_updates` merges
/// the patch into its own material. A complete material is a patch of every field.
fn handle_update_material(payload: serde_json::Value) -> super::CommandResult {
    let UpdateMaterialPayload { entity_id, patch } = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid update_material payload: {}", e))?;

    // A number must be one the scene loader keeps as written (#10267). The loader
    // tolerates a bad number in an OLD scene by reading it as infinity; refusing it
    // here is what stops a new one being written.
    if let Some(Some(v)) = patch.attenuation_distance {
        if !is_valid_attenuation_distance(v) {
            return Err(invalid_update_attenuation_distance(v));
        }
    }

    let update = MaterialUpdate {
        entity_id: entity_id.clone(),
        patch,
    };

    if queue_material_update_from_bridge(update) {
        tracing::info!("Queued material update for entity: {}", entity_id);
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Payload for set_custom_shader command.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SetCustomShaderPayload {
    entity_id: String,
    #[serde(flatten)]
    shader_data: ShaderEffectData,
}

/// The payload, with the starting values of the effect where it names none.
fn parse_set_custom_shader(payload: serde_json::Value) -> Result<SetCustomShaderPayload, String> {
    let invalid = |e: String| format!("Invalid set_custom_shader payload: {e}");
    let shader_type = payload.get("shaderType").and_then(|v| v.as_str()).ok_or_else(|| invalid("missing shaderType".into()))?;
    let mut full = serde_json::to_value(ShaderEffectData::starting(shader_type)).map_err(|e| invalid(e.to_string()))?;
    if let (Some(full), serde_json::Value::Object(given)) = (full.as_object_mut(), payload) {
        full.extend(given);
    }
    serde_json::from_value(full).map_err(|e| invalid(e.to_string()))
}

/// Handle set_custom_shader command.
fn handle_set_custom_shader(payload: serde_json::Value) -> super::CommandResult {
    let data = parse_set_custom_shader(payload)?;

    let update = ShaderUpdate {
        entity_id: data.entity_id.clone(),
        shader_data: data.shader_data,
    };

    if queue_shader_update_from_bridge(update) {
        tracing::info!("Queued shader update for entity: {}", data.entity_id);
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Handle remove_custom_shader command.
fn handle_remove_custom_shader(payload: serde_json::Value) -> super::CommandResult {
    let entity_id = payload
        .get("entityId")
        .and_then(|v| v.as_str())
        .ok_or("Missing entityId")?
        .to_string();

    let removal = ShaderRemoval {
        entity_id: entity_id.clone(),
    };

    if queue_shader_removal_from_bridge(removal) {
        tracing::info!("Queued shader removal for entity: {}", entity_id);
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Handle list_shaders command — returns hardcoded shader list.
fn handle_list_shaders(_payload: serde_json::Value) -> super::CommandResult {
    Err("list_shaders is not implemented. Shader management is handled via the React UI.".to_string())
}

/// Payload for update_light command.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateLightPayload {
    entity_id: String,
    #[serde(flatten)]
    patch: LightPatch,
}

/// Handle update_light command from React.
/// A field left out keeps the value that the light has; see `apply_light_updates`.
fn handle_update_light(payload: serde_json::Value) -> super::CommandResult {
    let UpdateLightPayload { entity_id, patch } = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid update_light payload: {}", e))?;

    let update = LightUpdate {
        entity_id: entity_id.clone(),
        patch,
    };

    if queue_light_update_from_bridge(update) {
        tracing::info!("Queued light update for entity: {}", entity_id);
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Payload for update_ambient_light command.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateAmbientLightPayload {
    color: Option<[f32; 3]>,
    brightness: Option<f32>,
}

/// Handle update_ambient_light command from React.
fn handle_update_ambient_light(payload: serde_json::Value) -> super::CommandResult {
    let data: UpdateAmbientLightPayload = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid update_ambient_light payload: {}", e))?;

    let update = AmbientLightUpdate {
        color: data.color,
        brightness: data.brightness,
    };

    if queue_ambient_light_update_from_bridge(update) {
        tracing::info!("Queued ambient light update");
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Payload for update_environment command.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateEnvironmentPayload {
    skybox_brightness: Option<f32>,
    ibl_intensity: Option<f32>,
    ibl_rotation_degrees: Option<f32>,
    clear_color: Option<[f32; 3]>,
    fog_enabled: Option<bool>,
    fog_color: Option<[f32; 3]>,
    fog_start: Option<f32>,
    fog_end: Option<f32>,
}

/// Handle update_environment command from React.
fn handle_update_environment(payload: serde_json::Value) -> super::CommandResult {
    let data: UpdateEnvironmentPayload = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid update_environment payload: {}", e))?;

    let update = EnvironmentUpdate {
        skybox_brightness: data.skybox_brightness,
        ibl_intensity: data.ibl_intensity,
        ibl_rotation_degrees: data.ibl_rotation_degrees,
        clear_color: data.clear_color,
        fog_enabled: data.fog_enabled,
        fog_color: data.fog_color,
        fog_start: data.fog_start,
        fog_end: data.fog_end,
    };

    if queue_environment_update_from_bridge(update) {
        tracing::info!("Queued environment update");
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Handle update_post_processing: the changed effects, and in each the changed values.
/// `null` turns ambient occlusion, depth of field or motion blur off.
fn handle_update_post_processing(payload: serde_json::Value) -> super::CommandResult {
    let serde_json::Value::Object(fields) = payload else {
        return Err("Invalid update_post_processing payload: expected an object".to_string());
    };
    let change = PartialChange(fields);
    // The live settings are not here, but the types of the values can be checked.
    let template = PostProcessingSettings::all_effects();
    change
        .apply_to(&PostProcessingSettings::default(), &template)
        .map_err(|e| format!("Invalid update_post_processing payload: {}", e))?;
    let update = PostProcessingUpdate { change };

    if queue_post_processing_update_from_bridge(update) {
        tracing::info!("Queued post-processing update");
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Payload for set_skybox command.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SetSkyboxPayload {
    preset: Option<String>,
    asset_id: Option<String>,
    brightness: Option<f32>,
    ibl_intensity: Option<f32>,
    rotation: Option<f32>,
}

/// Handle set_skybox command.
fn handle_set_skybox(payload: serde_json::Value) -> super::CommandResult {
    let data: SetSkyboxPayload = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid set_skybox payload: {}", e))?;

    let request = SetSkyboxRequest {
        preset: data.preset,
        asset_id: data.asset_id,
        brightness: data.brightness,
        ibl_intensity: data.ibl_intensity,
        rotation: data.rotation,
    };

    if queue_set_skybox_from_bridge(request) {
        tracing::info!("Queued set skybox request");
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Handle remove_skybox command.
fn handle_remove_skybox(_payload: serde_json::Value) -> super::CommandResult {
    if queue_remove_skybox_from_bridge() {
        tracing::info!("Queued remove skybox request");
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Payload for update_skybox command.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateSkyboxPayload {
    brightness: Option<f32>,
    ibl_intensity: Option<f32>,
    rotation: Option<f32>,
}

/// Handle update_skybox command.
fn handle_update_skybox(payload: serde_json::Value) -> super::CommandResult {
    let data: UpdateSkyboxPayload = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid update_skybox payload: {}", e))?;

    let request = UpdateSkyboxRequest {
        brightness: data.brightness,
        ibl_intensity: data.ibl_intensity,
        rotation: data.rotation,
    };

    if queue_update_skybox_from_bridge(request) {
        tracing::info!("Queued update skybox request");
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Payload for set_custom_skybox command.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SetCustomSkyboxPayload {
    asset_id: String,
    data_base64: String,
}

/// Handle set_custom_skybox command.
fn handle_set_custom_skybox(payload: serde_json::Value) -> super::CommandResult {
    let data: SetCustomSkyboxPayload = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid set_custom_skybox payload: {}", e))?;

    let request = SetCustomSkyboxRequest {
        asset_id: data.asset_id,
        data_base64: data.data_base64,
    };

    if queue_custom_skybox_from_bridge(request) {
        tracing::info!("Queued custom skybox request");
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

// === Custom WGSL Command Handlers ===

/// Payload for set_custom_wgsl_source command.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SetCustomWgslSourcePayload {
    user_code: String,
    name: Option<String>,
}

/// Handle set_custom_wgsl_source command from React/MCP.
///
/// Always queues the update so the bridge system can emit a CUSTOM_WGSL_COMPILE_RESULT
/// event with the correct compile status (ok or error). This ensures the UI's optimistic
/// `compileStatus: 'pending'` is always resolved — even when validation fails — rather
/// than leaving the editor stuck in a pending state.
fn handle_set_custom_wgsl_source(payload: serde_json::Value) -> super::CommandResult {
    let data: SetCustomWgslSourcePayload = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid set_custom_wgsl_source payload: {}", e))?;

    // Pre-validate so we can log at the command layer, but still queue the update.
    // The bridge system will re-validate, set compile_status, and emit the result event.
    let validation = validate_user_effect(&data.user_code);
    if !validation.valid {
        tracing::warn!(
            "WGSL validation warning (will be reported via compile event): {:?}",
            validation.error
        );
    }

    let update = CustomWgslSourceUpdate {
        user_code: data.user_code,
        name: data.name.unwrap_or_else(|| "Custom WGSL".to_string()),
    };

    if queue_custom_wgsl_source_update_from_bridge(update) {
        tracing::info!("Queued custom WGSL source update");
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Payload for validate_wgsl command.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ValidateWgslPayload {
    code: String,
}

/// Handle validate_wgsl command — synchronous, no queue needed.
/// Returns Ok(()) on valid WGSL, or Err(String) with a human-readable error message.
fn handle_validate_wgsl(payload: serde_json::Value) -> super::CommandResult {
    let data: ValidateWgslPayload = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid validate_wgsl payload: {}", e))?;

    let validation = validate_user_effect(&data.code);
    if validation.valid {
        Ok(())
    } else {
        Err(validation
            .error
            .unwrap_or_else(|| "WGSL validation failed".to_string()))
    }
}

// === Mega-shader Command Handlers ===

/// Payload for register_custom_shader command.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RegisterCustomShaderPayload {
    /// Slot index 0–7 (0-based).
    slot: usize,
    name: String,
    /// WGSL function body (not the full function signature).
    wgsl_code: String,
    #[serde(default)]
    param_names: Vec<String>,
}

/// Handle register_custom_shader command.
/// Validates WGSL, then queues a registration request.
fn handle_register_custom_shader(payload: serde_json::Value) -> super::CommandResult {
    let data: RegisterCustomShaderPayload = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid register_custom_shader payload: {}", e))?;

    if data.slot >= CUSTOM_SHADER_SLOT_COUNT {
        return Err(format!(
            "Slot {} out of range (valid: 0–{})",
            data.slot,
            CUSTOM_SHADER_SLOT_COUNT - 1
        ));
    }

    // Validate the user's WGSL body before queuing.
    let validation = validate_slot_effect(&data.wgsl_code);
    if !validation.valid {
        return Err(format!(
            "WGSL validation failed: {}",
            validation.error.unwrap_or_else(|| "unknown error".to_string())
        ));
    }

    let req = RegisterCustomShaderRequest {
        slot: data.slot,
        name: data.name.clone(),
        wgsl_code: data.wgsl_code,
        param_names: data.param_names,
    };

    if queue_register_custom_shader_from_bridge(req) {
        tracing::info!("Queued register_custom_shader for slot {} ({})", data.slot, data.name);
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Payload for apply_custom_shader command.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApplyCustomShaderPayload {
    entity_id: String,
    /// 1-indexed slot (matches WGSL dispatch switch case 1u..8u).
    slot: u32,
    /// Named parameter values.  Keys are parameter names; values are floats.
    /// Uses BTreeMap for deterministic alphabetical ordering (HashMap iteration
    /// order is nondeterministic, which would produce random param[] positions).
    #[serde(default)]
    params: std::collections::BTreeMap<String, f32>,
}

/// Handle apply_custom_shader command.
fn handle_apply_custom_shader(payload: serde_json::Value) -> super::CommandResult {
    let data: ApplyCustomShaderPayload = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid apply_custom_shader payload: {}", e))?;

    if data.slot == 0 || data.slot > CUSTOM_SHADER_SLOT_COUNT as u32 {
        return Err(format!(
            "Slot {} out of range (valid: 1–{})",
            data.slot,
            CUSTOM_SHADER_SLOT_COUNT
        ));
    }

    // Flatten params map into a positional Vec<f32> (up to 16 values).
    // BTreeMap guarantees alphabetical key ordering for deterministic param positions.
    if data.params.len() > 16 {
        return Err(format!(
            "Too many params ({}) — mega-shader supports at most 16",
            data.params.len()
        ));
    }
    if data.params.values().any(|v| !v.is_finite()) {
        return Err("shader params must be finite".into());
    }
    let params: Vec<f32> = data.params.values().copied().collect();

    let req = ApplyCustomShaderRequest {
        entity_id: data.entity_id.clone(),
        slot: data.slot,
        params,
    };

    if queue_apply_custom_shader_from_bridge(req) {
        tracing::info!(
            "Queued apply_custom_shader slot {} for entity {}",
            data.slot,
            data.entity_id
        );
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Payload for remove_custom_shader_slot command.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RemoveCustomShaderSlotPayload {
    /// Slot index 0–7 (0-based).
    slot: usize,
}

/// Handle remove_custom_shader_slot command.
fn handle_remove_custom_shader_slot(payload: serde_json::Value) -> super::CommandResult {
    let data: RemoveCustomShaderSlotPayload = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid remove_custom_shader_slot payload: {}", e))?;

    if data.slot >= CUSTOM_SHADER_SLOT_COUNT {
        return Err(format!(
            "Slot {} out of range (valid: 0–{})",
            data.slot,
            CUSTOM_SHADER_SLOT_COUNT - 1
        ));
    }

    let req = RemoveCustomShaderRequest { slot: data.slot };

    if queue_remove_custom_shader_slot_from_bridge(req) {
        tracing::info!("Queued remove_custom_shader_slot for slot {}", data.slot);
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::lighting::LightData;
    use crate::core::material::MaterialData;
    use serde_json::json;

    fn run(command: &str, payload: serde_json::Value) -> Result<(), String> {
        dispatch(command, &payload).expect("material dispatch returned None for known command")
    }

    // === update_material ===

    #[test]
    fn update_material_accepts_entity_id_only() {
        let result = run("update_material", json!({"entityId": "entity-1"}));
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("not initialized"));
    }

    #[test]
    fn update_material_accepts_full_material_payload() {
        let result = run("update_material", json!({
            "entityId": "entity-1",
            "baseColor": [1.0, 0.0, 0.0, 1.0],
            "metallic": 0.5,
            "perceptualRoughness": 0.3,
            "reflectance": 0.5,
            "unlit": false
        }));
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("not initialized"));
    }

    #[test]
    fn update_material_rejects_missing_entity_id() {
        let result = run("update_material", json!({"metallic": 0.5}));
        assert!(result.is_err());
        let err = result.unwrap_err();
        assert!(
            err.contains("entity_id") || err.contains("entityId") || err.contains("Invalid"),
            "Expected parse error, got: {}",
            err
        );
    }

    #[test]
    fn update_material_accepts_alpha_mode_blend() {
        let result = run("update_material", json!({
            "entityId": "entity-1",
            "alphaMode": "blend"
        }));
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("not initialized"));
    }

    // #10267: `attenuationDistance` on the live command. A number must be one
    // the scene loader keeps as written (the loader reads any other number in
    // an OLD scene as infinity; refusing it here stops a NEW one being
    // written). An explicit `null` means infinity. An absent key keeps the value.

    /// Run `update_material` with a live pending queue registered, and hand
    /// back the one patch it queued. Without the registration the push
    /// is a silent no-op and the handler answers "not initialized", so a test
    /// could not tell a queued update from a refused one.
    fn queued_material(payload: serde_json::Value) -> Result<MaterialPatch, String> {
        struct PendingGuard;
        impl Drop for PendingGuard {
            fn drop(&mut self) {
                crate::core::pending::unregister_pending_commands();
            }
        }

        let mut pending = crate::core::pending::PendingCommands::default();
        crate::core::pending::register_pending_commands(&mut pending as *mut _);
        let guard = PendingGuard;
        let result = run("update_material", payload);
        drop(guard);
        result?;
        assert_eq!(
            pending.material_updates.len(),
            1,
            "an accepted update_material must queue exactly one update"
        );
        Ok(pending.material_updates.remove(0).patch)
    }

    /// Queue `payload`, then run the real `apply_material_updates` against an
    /// entity whose current `attenuation_distance` is `current`, and return
    /// what the entity holds afterwards.
    fn attenuation_after_update(current: f32, payload: serde_json::Value) -> f32 {
        use bevy::ecs::system::RunSystemOnce;
        use bevy::prelude::World;

        let update = queued_material(payload).expect("the update must be accepted");
        let mut world = World::new();
        let mut pending = crate::core::pending::PendingCommands::default();
        pending.material_updates.push(MaterialUpdate {
            entity_id: "entity-1".to_string(),
            patch: update,
        });
        world.insert_resource(pending);
        world.insert_resource(crate::core::history::HistoryStack::default());
        let mut existing = MaterialData::default();
        existing.attenuation_distance = current;
        let entity = world
            .spawn((
                crate::core::entity_id::EntityId("entity-1".to_string()),
                existing,
            ))
            .id();
        world
            .run_system_once(crate::core::entity_factory::apply_material_updates)
            .expect("apply_material_updates must run on a hand-built world");
        world
            .get::<MaterialData>(entity)
            .expect("the entity keeps its material")
            .attenuation_distance
    }

    #[test]
    fn update_material_keeps_a_finite_non_negative_attenuation_distance() {
        for value in [0.0_f32, 4.5, 10.0] {
            let material = queued_material(json!({
                "entityId": "entity-1",
                "attenuationDistance": value
            }))
            .unwrap_or_else(|e| panic!("{value} must be accepted: {e}"));
            assert_eq!(material.attenuation_distance, Some(Some(value)));
        }
    }

    #[test]
    fn update_material_null_attenuation_distance_sets_infinity_on_a_finite_material() {
        // The inspector's "Infinite" checkbox sends `null`; so does a model
        // following the manifest's "send null for infinity".
        assert_eq!(
            attenuation_after_update(
                10.0,
                json!({ "entityId": "entity-1", "attenuationDistance": null })
            ),
            f32::INFINITY
        );
    }

    #[test]
    fn update_material_finite_attenuation_distance_replaces_infinity() {
        assert_eq!(
            attenuation_after_update(
                f32::INFINITY,
                json!({ "entityId": "entity-1", "attenuationDistance": 4.5 })
            ),
            4.5
        );
    }

    #[test]
    fn update_material_absent_attenuation_distance_keeps_the_value() {
        assert_eq!(
            attenuation_after_update(10.0, json!({ "entityId": "entity-1", "metallic": 0.5 })),
            10.0
        );
    }

    /// Two lights and two materials, of which only "b" is changed. The defaults differ from
    /// what each one has, so a field that is reset, or taken from "a", shows.
    #[test]
    fn a_partial_change_keeps_the_other_values_of_that_object() {
        use bevy::ecs::system::RunSystemOnce;
        use bevy::prelude::World;
        use crate::core::{entity_factory, entity_id::EntityId, history::HistoryStack, pending::PendingCommands};

        let mut world = World::new();
        let mut spawn = |id: &str, value: f32| {
            let material = MaterialData {
                base_color: [value, value, value, 1.0],
                perceptual_roughness: value,
                base_color_texture: Some(format!("texture-{id}")),
                ..Default::default()
            };
            let light = LightData { intensity: value * 1000.0, range: value * 10.0, ..LightData::point() };
            world.spawn((EntityId(id.to_string()), material, light)).id()
        };
        let (a, b) = (spawn("a", 0.25), spawn("b", 0.75));

        let mut pending = PendingCommands::default();
        for metallic in [0.5, 0.875] {
            pending.material_updates.push(MaterialUpdate {
                entity_id: "b".to_string(),
                patch: queued_material(json!({ "entityId": "b", "metallic": metallic })).unwrap(),
            });
        }
        pending.light_updates.push(LightUpdate {
            entity_id: "b".to_string(),
            patch: serde_json::from_value(json!({ "color": [1.0, 0.0, 0.0] })).unwrap(),
        });
        world.insert_resource(pending);
        world.insert_resource(HistoryStack::default());
        world.run_system_once(entity_factory::apply_material_updates).unwrap();
        world.run_system_once(entity_factory::apply_light_updates).unwrap();

        let material = world.get::<MaterialData>(b).unwrap();
        assert_eq!((material.metallic, material.perceptual_roughness), (0.875, 0.75));
        assert_eq!(material.base_color, [0.75, 0.75, 0.75, 1.0]);
        assert_eq!(material.base_color_texture.as_deref(), Some("texture-b"));
        let light = world.get::<LightData>(b).unwrap();
        assert_eq!((light.color, light.intensity, light.range), ([1.0, 0.0, 0.0], 750.0, 7.5));
        assert_eq!(world.get::<MaterialData>(a).unwrap().metallic, 0.0);
        assert_eq!(world.get::<LightData>(a).unwrap().color, [1.0, 1.0, 1.0]);
    }

    #[test]
    fn update_post_processing_refuses_a_wrong_type_and_keeps_null() {
        let error = run("update_post_processing", json!({ "bloom": { "intensity": "strong" } })).unwrap_err();
        assert!(error.starts_with("Invalid update_post_processing payload"), "{error}");

        let mut pending = crate::core::pending::PendingCommands::default();
        crate::core::pending::register_pending_commands(&mut pending as *mut _);
        let result = run("update_post_processing", json!({ "ssao": null }));
        crate::core::pending::unregister_pending_commands();
        result.unwrap();
        assert_eq!(pending.post_processing_updates[0].change.0.get("ssao"), Some(&serde_json::Value::Null));
    }

    #[test]
    fn update_material_rejects_a_number_the_loader_would_not_keep() {
        // Spelled as the command wire carries them. `1e300` parses as f64 and
        // narrows to +inf as f32.
        for literal in ["-1", "-0.5", "1e300"] {
            let payload: serde_json::Value = serde_json::from_str(&format!(
                r#"{{"entityId":"entity-1","attenuationDistance":{literal}}}"#
            ))
            .unwrap();
            let err = queued_material(payload).expect_err(&format!(
                "attenuationDistance {literal} must be refused live"
            ));
            assert!(
                err.starts_with(
                    "update_material: attenuationDistance must be a finite number >= 0, got "
                ),
                "the error must name the command, the field and the rule: {err}"
            );
            assert!(
                err.ends_with("; send null for infinity"),
                "the error must name the one spelling of infinity: {err}"
            );

            // Why refuse rather than tolerate: the loader would NOT keep this
            // value — it reads it back as infinity — so storing it would make
            // the scene the creator sees differ from the one they reopen.
            let material_json = serde_json::to_string(&MaterialData::default())
                .unwrap()
                .replace(
                    "\"attenuationDistance\":null",
                    &format!("\"attenuationDistance\":{literal}"),
                );
            assert!(material_json.contains(literal), "{material_json}");
            let reloaded = serde_json::from_str::<MaterialData>(&material_json)
                .unwrap_or_else(|e| panic!("the loader must tolerate {literal}: {e}"));
            assert_eq!(reloaded.attenuation_distance, f32::INFINITY, "{literal}");
        }
    }

    #[test]
    fn update_material_accepts_unknown_alpha_mode_as_opaque() {
        // Unknown alpha mode falls through to Opaque default
        let result = run("update_material", json!({
            "entityId": "entity-1",
            "alphaMode": "unknown_mode"
        }));
        assert!(result.is_err());
        // Should reach queue (not a parse error), then fail with not initialized
        assert!(result.unwrap_err().contains("not initialized"));
    }

    // === update_light ===

    #[test]
    fn update_light_accepts_entity_id_only() {
        let result = run("update_light", json!({"entityId": "entity-1"}));
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("not initialized"));
    }

    #[test]
    fn update_light_accepts_color_and_intensity() {
        let result = run("update_light", json!({
            "entityId": "entity-1",
            "color": [1.0, 1.0, 0.8],
            "intensity": 500.0,
            "shadowsEnabled": true
        }));
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("not initialized"));
    }

    #[test]
    fn update_light_rejects_missing_entity_id() {
        let result = run("update_light", json!({"intensity": 100.0}));
        assert!(result.is_err());
        let err = result.unwrap_err();
        assert!(
            err.contains("entity_id") || err.contains("entityId") || err.contains("Invalid"),
            "Expected parse error, got: {}",
            err
        );
    }

    // === update_ambient_light ===

    #[test]
    fn update_ambient_light_accepts_empty_payload() {
        let result = run("update_ambient_light", json!({}));
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("not initialized"));
    }

    #[test]
    fn update_ambient_light_accepts_color_and_brightness() {
        let result = run("update_ambient_light", json!({
            "color": [0.5, 0.5, 0.5],
            "brightness": 0.3
        }));
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("not initialized"));
    }

    // === update_environment ===

    #[test]
    fn update_environment_accepts_empty_payload() {
        let result = run("update_environment", json!({}));
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("not initialized"));
    }

    // === remove_custom_shader ===

    #[test]
    fn remove_custom_shader_accepts_valid_entity_id() {
        let result = run("remove_custom_shader", json!({"entityId": "entity-1"}));
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("not initialized"));
    }

    #[test]
    fn remove_custom_shader_rejects_missing_entity_id() {
        let result = run("remove_custom_shader", json!({}));
        assert!(result.is_err());
        let err = result.unwrap_err();
        assert!(
            err.contains("entityId") || err.contains("Missing"),
            "Expected missing entityId, got: {}",
            err
        );
    }

    /// The Inspector and the assistant name only the effect (#10850).
    #[test]
    fn an_effect_starts_with_values_that_show_it_and_keeps_the_given_ones() {
        let parse = |payload| super::parse_set_custom_shader(payload).map(|data| data.shader_data);
        for glows in ["dissolve", "force_field", "lava_flow", "fresnel_glow"] {
            let data = parse(json!({"entityId": "e", "shaderType": glows})).unwrap();
            assert!(data.shader_type == glows && data.emission_strength > 0.0, "{glows} would show nothing");
        }
        let start = parse(json!({"entityId": "e", "shaderType": "dissolve"})).unwrap();
        assert!(start.dissolve_threshold > 0.0, "dissolve would leave the object whole");
        let given = parse(json!({"entityId": "e", "shaderType": "dissolve", "emissionStrength": 0.0, "noiseScale": 9.5})).unwrap();
        assert_eq!((given.emission_strength, given.noise_scale), (0.0, 9.5));
        assert_eq!((given.dissolve_threshold, given.custom_color), (start.dissolve_threshold, start.custom_color));
        assert!(parse(json!({"entityId": "e", "noiseScale": 9.5})).unwrap_err().contains("shaderType"));
    }

    // === list_shaders (not implemented) ===

    #[test]
    fn list_shaders_returns_not_implemented() {
        let result = run("list_shaders", json!({}));
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("not implemented"));
    }

    // === validate_wgsl ===

    #[test]
    fn validate_wgsl_rejects_missing_source() {
        let result = run("validate_wgsl", json!({}));
        assert!(result.is_err());
        // Missing "source" field should be an error
        let err = result.unwrap_err();
        assert!(
            !err.contains("Unknown material command"),
            "Should reach validate_wgsl handler, got: {}",
            err
        );
    }

    // === get_post_processing ===

    #[test]
    fn get_post_processing_queues_query() {
        let result = run("get_post_processing", json!({}));
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("not initialized"));
    }

    // === dispatch returns None for unknown commands ===

    #[test]
    fn dispatch_returns_none_for_unknown_command() {
        let result = dispatch("definitely_not_material", &json!({}));
        assert!(result.is_none(), "Unknown command should return None");
    }
}
