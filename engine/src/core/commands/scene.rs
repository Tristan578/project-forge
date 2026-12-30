//! Scene, asset, and script command handlers.

use crate::core::asset_restore::RestoreAssetRequest;
use bevy::math::Vec3;
use serde::Deserialize;
use crate::core::asset_import_guard::{self, MAX_GLTF_BASE64_LEN, MAX_TEXTURE_BASE64_LEN};
use crate::core::pending::scene::{
    queue_scene_export_from_bridge, queue_scene_load_from_bridge, queue_new_scene_from_bridge,
    queue_asset_restore_from_bridge, queue_gltf_import_from_bridge, queue_texture_load_from_bridge, queue_place_asset_from_bridge,
    queue_delete_asset_from_bridge, queue_remove_texture_from_bridge, queue_assign_texture_from_bridge, queue_audio_import_from_bridge,
    NewSceneRequest, SceneExportRequest, SceneLoadRequest, GltfImportRequest, TextureLoadRequest, RemoveTextureRequest,
    PlaceAssetRequest, DeleteAssetRequest, AudioImportRequest,
};
use crate::core::pending::audio::{
    queue_script_update_from_bridge, queue_script_removal_from_bridge,
    ScriptUpdate, ScriptRemoval,
};
use crate::core::pending_commands::QueryRequest;

/// Dispatch scene and asset commands.
pub fn dispatch(command: &str, payload: &serde_json::Value) -> Option<super::CommandResult> {
    match command {
        "export_scene" => Some(handle_export_scene(payload.clone())),
        "load_scene" => Some(handle_load_scene(payload.clone())),
        "validate_scene" => Some(handle_validate_scene(payload)),
        "new_scene" => Some(handle_new_scene(payload.clone())),
        "import_gltf" => Some(handle_import_gltf(payload.clone())),
        "load_texture" => Some(handle_load_texture(payload.clone())),
        "restore_asset" => Some(handle_restore_asset(payload.clone())),
        "remove_texture" => Some(handle_remove_texture(payload.clone())),
        "assign_texture" => Some(handle_assign_texture(payload.clone())),
        "place_asset" => Some(handle_place_asset(payload.clone())),
        "delete_asset" => Some(handle_delete_asset(payload.clone())),
        "import_audio" => Some(handle_import_audio(payload.clone())),
        "list_assets" => Some(super::handle_query(QueryRequest::AssetList)),
        "set_script" => Some(handle_set_script(payload.clone())),
        "remove_script" => Some(handle_remove_script(payload.clone())),
        "get_script" => {
            let entity_id = payload.get("entityId")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            Some(super::handle_query(QueryRequest::ScriptData { entity_id }))
        }
        "list_script_templates" => Some(super::handle_query(QueryRequest::ScriptTemplates)),
        "apply_script_template" => Some(handle_apply_script_template(payload.clone())),
        "query_play_state" => Some(super::handle_query(QueryRequest::PlayState)),
        // Multi-scene management stubs (scene management handled JS-side)
        "list_scenes" => Some(Err("Not yet implemented: list_scenes".to_string())),
        "create_scene" => Some(Err("Not yet implemented: create_scene".to_string())),
        "switch_scene" => Some(Err("Not yet implemented: switch_scene".to_string())),
        "delete_scene" => Some(Err("Not yet implemented: delete_scene".to_string())),
        "duplicate_scene" => Some(Err("Not yet implemented: duplicate_scene".to_string())),
        "rename_scene" => Some(Err("Not yet implemented: rename_scene".to_string())),
        "export_scene_json" => Some(handle_export_scene(payload.clone())),
        "import_scene_json" => Some(handle_load_scene(payload.clone())),
        "save_scene" => Some(Err("Not yet implemented: save_scene".to_string())),
        "get_scene_info" => Some(Err("Not yet implemented: get_scene_info".to_string())),
        "list_scene_assets" => Some(super::handle_query(QueryRequest::AssetList)),

        _ => None,
    }
}

// ===== Handler Functions =====

/// Maximum byte length of a caller-supplied scene-export correlation id.
///
/// The id is copied into the queued request and echoed back on the event, so
/// this is a storage bound on a string we hold — bytes, not grapheme count, is
/// the right unit. 64 matches [`entity_factory::is_valid_override_id`]; the
/// production caller passes a 36-byte `crypto.randomUUID()`.
const MAX_EXPORT_REQUEST_ID_LEN: usize = 64;

/// Extract and validate the optional `requestId` from an `export_scene` payload.
///
/// Absent (or a payload that is not an object) is the legitimate no-correlation
/// case and yields `Ok(None)`. A key that IS present but unusable is an error
/// rather than a silent drop: a caller that asked to be correlated and is not
/// told otherwise waits on an event that will never carry its id, which is a
/// worse failure than the miswiring it hides.
fn parse_export_request_id(payload: &serde_json::Value) -> Result<Option<String>, String> {
    let Some(value) = payload.get("requestId") else {
        return Ok(None);
    };
    // An explicit null is the shape a JS caller produces for "no id" (e.g.
    // `JSON.stringify({ requestId: undefined })` drops the key, but a
    // hand-built `{ requestId: null }` does not), so treat it as absent.
    if value.is_null() {
        return Ok(None);
    }
    let id = value
        .as_str()
        .ok_or("export_scene 'requestId' must be a string")?;
    if id.is_empty() {
        return Err("export_scene 'requestId' must not be empty".to_string());
    }
    if id.len() > MAX_EXPORT_REQUEST_ID_LEN {
        return Err(format!(
            "export_scene 'requestId' must be at most {MAX_EXPORT_REQUEST_ID_LEN} bytes"
        ));
    }
    // Control characters would be echoed verbatim into the event payload and on
    // into any log line built from it — the same log-injection surface
    // `is_valid_override_id` closes for entity ids.
    if id.chars().any(|c| c.is_control()) {
        return Err("export_scene 'requestId' must not contain control characters".to_string());
    }
    Ok(Some(id.to_string()))
}

/// Handle export_scene command — triggers scene serialization + event.
fn handle_export_scene(payload: serde_json::Value) -> super::CommandResult {
    let request_id = parse_export_request_id(&payload)?;
    let editing = payload.get("editing").and_then(|value| value.as_bool()).unwrap_or(false);
    if queue_scene_export_from_bridge(SceneExportRequest { request_id, editing }) {
        tracing::info!("Queued scene export");
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Validate a scene synchronously without queueing or changing editor state.
fn handle_validate_scene(payload: &serde_json::Value) -> super::CommandResult {
    let json = payload.get("json").and_then(|value| value.as_str())
        .ok_or("Missing 'json' field in validate_scene payload")?;
    crate::core::scene_file::parse_scene_file(json).map(|_| ())
}

/// `forgetFiles` in the payload of a command that opens a scene: it is one of another project.
fn forgets_files(payload: &serde_json::Value) -> bool {
    payload.get("forgetFiles").and_then(|v| v.as_bool()).unwrap_or(false)
}

/// Handle load_scene command — receives JSON, queues full scene load.
/// Payload: { json, forgetFiles? }.
fn handle_load_scene(payload: serde_json::Value) -> super::CommandResult {
    let json = payload.get("json")
        .and_then(|v| v.as_str())
        .ok_or("Missing 'json' field in load_scene payload")?
        .to_string();

    let forget_files = forgets_files(&payload);

    crate::core::scene_file::parse_scene_file(&json)?;
    if queue_scene_load_from_bridge(SceneLoadRequest { json, forget_files }) {
        tracing::info!("Queued scene load");
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Handle new_scene command — clears everything to defaults.
/// Payload: { forgetFiles? }.
fn handle_new_scene(payload: serde_json::Value) -> super::CommandResult {
    if queue_new_scene_from_bridge(NewSceneRequest { forget_files: forgets_files(&payload) }) {
        tracing::info!("Queued new scene");
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Payload for import_gltf command.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImportGltfPayload {
    id: Option<String>,
    data_base64: String,
    name: String,
    position: Option<[f32; 3]>,
    /// Optional existing entity to replace in-place. When present (and valid),
    /// the glTF model is attached to that entity instead of spawning a new root,
    /// preserving its EntityId / Transform / name / selection. The rest of the
    /// codebase (textures, audio, job records) keys this as `targetEntityId`, so
    /// the JSON key is pinned explicitly rather than relying on camelCase mapping.
    #[serde(rename = "targetEntityId")]
    target_entity_id: Option<String>,
}

/// Handle import_gltf command.
fn handle_import_gltf(payload: serde_json::Value) -> super::CommandResult {
    let data: ImportGltfPayload = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid import_gltf payload: {}", e))?;

    // Refused here, before anything is queued, so the caller gets the reason;
    // the drain repeats both checks on the bytes it decodes (#10396).
    if data.data_base64.len() > MAX_GLTF_BASE64_LEN {
        return Err(format!(
            "import_gltf refused: payload is {} bytes of base64, over the 50 MB limit",
            data.data_base64.len()
        ));
    }
    if let Err(refusal) = asset_import_guard::inspect_gltf_base64(&data.data_base64) {
        return Err(format!("import_gltf refused: {refusal}"));
    }

    let request = GltfImportRequest {
        asset_id: data.id,
        data_base64: data.data_base64,
        name: data.name.clone(),
        position: data.position.map(|p| Vec3::new(p[0], p[1], p[2])),
        target_entity_id: data.target_entity_id,
    };

    if queue_gltf_import_from_bridge(request) {
        tracing::info!("Queued glTF import: {}", data.name);
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Payload for load_texture command.
///
/// `dataBase64` is what every web producer and all three MCP manifests send,
/// the same name `import_gltf` and `import_audio` use. From the 2026-02 module
/// split until #10397 this field was named `data`, so no `load_texture` sent
/// from the editor ever deserialized; `data` stays accepted for a direct caller
/// that used the old name. `web/src/lib/engine/__tests__/textureFormatGuard.test.ts`
/// pins the names on both sides.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LoadTexturePayload {
    id: Option<String>,
    #[serde(alias = "data")]
    data_base64: String,
    name: String,
    entity_id: String,
    slot: String,
}

/// Handle load_texture command.
fn handle_load_texture(payload: serde_json::Value) -> super::CommandResult {
    let data: LoadTexturePayload = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid load_texture payload: {}", e))?;

    // Refused here, before anything is queued, so the caller gets the reason
    // and the accepted formats; the drain repeats the check (#10396).
    if data.data_base64.len() > MAX_TEXTURE_BASE64_LEN {
        return Err(format!(
            "load_texture refused: payload is {} bytes of base64, over the 50 MB limit",
            data.data_base64.len()
        ));
    }
    if let Err(refusal) = asset_import_guard::check_texture_payload(&data.data_base64) {
        return Err(format!("load_texture refused: {refusal}"));
    }

    let request = TextureLoadRequest {
        asset_id: data.id,
        data_base64: data.data_base64,
        name: data.name.clone(),
        entity_id: data.entity_id.clone(),
        slot: data.slot,
    };

    if queue_texture_load_from_bridge(request) {
        tracing::info!("Queued texture load for entity: {}", data.entity_id);
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Handle restore_asset command: put a stored file back under the id the scene uses.
/// Payload: { assetId, kind: "model" | "texture" | "data_texture", dataBase64 }
fn handle_restore_asset(payload: serde_json::Value) -> super::CommandResult {
    let request: RestoreAssetRequest = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid restore_asset payload: {}", e))?;
    request.check().map_err(|reason| format!("restore_asset refused: {reason}"))?;

    if queue_asset_restore_from_bridge(request) {
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Handle assign_texture command: a texture that the project has goes to another slot (#10398).
/// Payload: { assetId, entityId, slot }
fn handle_assign_texture(payload: serde_json::Value) -> super::CommandResult {
    let request = serde_json::from_value(payload).map_err(|e| format!("Invalid assign_texture payload: {}", e))?;
    if queue_assign_texture_from_bridge(request) {
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Payload for remove_texture command.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RemoveTexturePayload {
    entity_id: String,
    slot: String,
}

/// Handle remove_texture command.
fn handle_remove_texture(payload: serde_json::Value) -> super::CommandResult {
    let data: RemoveTexturePayload = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid remove_texture payload: {}", e))?;

    let request = RemoveTextureRequest {
        entity_id: data.entity_id.clone(),
        slot: data.slot,
    };

    if queue_remove_texture_from_bridge(request) {
        tracing::info!("Queued texture removal for entity: {}", data.entity_id);
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Payload for place_asset command.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PlaceAssetPayload {
    asset_id: String,
    position: Option<[f32; 3]>,
}

/// Handle place_asset command.
fn handle_place_asset(payload: serde_json::Value) -> super::CommandResult {
    let data: PlaceAssetPayload = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid place_asset payload: {}", e))?;

    let request = PlaceAssetRequest {
        asset_id: data.asset_id.clone(),
        position: data.position.map(|p| Vec3::new(p[0], p[1], p[2])),
    };

    if queue_place_asset_from_bridge(request) {
        tracing::info!("Queued place asset: {}", data.asset_id);
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Payload for delete_asset command.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeleteAssetPayload {
    asset_id: String,
}

/// Handle delete_asset command.
fn handle_delete_asset(payload: serde_json::Value) -> super::CommandResult {
    let data: DeleteAssetPayload = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid delete_asset payload: {}", e))?;

    let request = DeleteAssetRequest {
        asset_id: data.asset_id.clone(),
    };

    if queue_delete_asset_from_bridge(request) {
        tracing::info!("Queued asset deletion: {}", data.asset_id);
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Payload for import_audio command.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImportAudioPayload {
    id: Option<String>,
    data_base64: String,
    name: String,
}

/// Handle import_audio command — registers audio asset in the AssetRegistry.
/// Audio playback is handled JS-side (Web Audio API); the engine tracks metadata only.
fn handle_import_audio(payload: serde_json::Value) -> super::CommandResult {
    let data: ImportAudioPayload = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid import_audio payload: {}", e))?;

    let request = AudioImportRequest {
        asset_id: data.id,
        data_base64: data.data_base64,
        name: data.name.clone(),
    };

    if queue_audio_import_from_bridge(request) {
        tracing::info!("Queued audio import: {}", data.name);
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Payload for set_script command.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SetScriptPayload {
    entity_id: String,
    source: String,
    #[serde(default = "super::default_true")]
    enabled: bool,
    template: Option<String>,
}

/// Handle set_script command.
fn handle_set_script(payload: serde_json::Value) -> super::CommandResult {
    let data: SetScriptPayload = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid set_script payload: {}", e))?;

    let update = ScriptUpdate {
        entity_id: data.entity_id.clone(),
        source: data.source,
        enabled: data.enabled,
        template: data.template,
    };

    if queue_script_update_from_bridge(update) {
        tracing::info!("Queued script update for entity: {}", data.entity_id);
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Handle remove_script command.
fn handle_remove_script(payload: serde_json::Value) -> super::CommandResult {
    let entity_id = payload.get("entityId")
        .and_then(|v| v.as_str())
        .ok_or("Missing entityId")?
        .to_string();

    let removal = ScriptRemoval {
        entity_id: entity_id.clone(),
    };

    if queue_script_removal_from_bridge(removal) {
        tracing::info!("Queued script removal for entity: {}", entity_id);
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Payload for apply_script_template command.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApplyScriptTemplatePayload {
    entity_id: String,
    template: String,
    #[serde(default)]
    source: String,
}

/// Handle apply_script_template command.
fn handle_apply_script_template(payload: serde_json::Value) -> super::CommandResult {
    let data: ApplyScriptTemplatePayload = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid apply_script_template payload: {}", e))?;

    let update = ScriptUpdate {
        entity_id: data.entity_id.clone(),
        source: data.source,
        enabled: true,
        template: Some(data.template.clone()),
    };

    if queue_script_update_from_bridge(update) {
        tracing::info!("Queued script template '{}' for entity: {}", data.template, data.entity_id);
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn run(command: &str, payload: serde_json::Value) -> Result<(), String> {
        dispatch(command, &payload).expect("scene dispatch returned None for known command")
    }

    // === export_scene ===

    #[test]
    fn export_scene_accepts_any_payload() {
        let result = run("export_scene", json!({}));
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("not initialized"));
    }

    // === export_scene requestId correlation (PF-1103) ===
    //
    // `parse_export_request_id` is exercised directly: reaching it through
    // `dispatch` only distinguishes "rejected" from "accepted" (an accepted
    // payload falls through to the uninitialized-PendingCommands error under
    // native test), so the accepted VALUE would go unasserted.

    /// The editor says that it shows Edit mode, so that a save never drops new work (#10615).
    #[test]
    fn an_export_request_carries_the_mode_of_the_editor() {
        let mut pending = crate::core::pending::PendingCommands::default();
        crate::core::pending::register_pending_commands(&mut pending as *mut _);
        for payload in [json!({ "editing": true }), json!({}), json!({ "requestId": "a", "editing": false })] {
            assert!(run("export_scene", payload).is_ok());
        }
        crate::core::pending::unregister_pending_commands();
        let editing: Vec<bool> = pending.scene_export_requests.iter().map(|request| request.editing).collect();
        assert_eq!(editing, [true, false, false]);
    }

    #[test]
    fn request_id_absent_is_none() {
        assert_eq!(parse_export_request_id(&json!({})), Ok(None));
    }

    #[test]
    fn request_id_null_is_none() {
        assert_eq!(parse_export_request_id(&json!({ "requestId": null })), Ok(None));
    }

    #[test]
    fn non_object_payload_is_none() {
        // `handle_export_scene` is also registered for `export_scene_json`, and
        // a caller may pass a bare `null`/string rather than an object.
        assert_eq!(parse_export_request_id(&json!(null)), Ok(None));
        assert_eq!(parse_export_request_id(&json!("whatever")), Ok(None));
    }

    #[test]
    fn request_id_string_is_preserved_verbatim() {
        let id = "b3f1c0a2-6d1e-4a7b-9f2c-8e5d4c3b2a10";
        assert_eq!(
            parse_export_request_id(&json!({ "requestId": id })),
            Ok(Some(id.to_string()))
        );
    }

    #[test]
    fn request_id_at_length_limit_is_accepted() {
        let id = "a".repeat(MAX_EXPORT_REQUEST_ID_LEN);
        assert_eq!(
            parse_export_request_id(&json!({ "requestId": id })),
            Ok(Some(id))
        );
    }

    #[test]
    fn request_id_one_byte_over_limit_is_rejected() {
        let id = "a".repeat(MAX_EXPORT_REQUEST_ID_LEN + 1);
        let err = parse_export_request_id(&json!({ "requestId": id })).unwrap_err();
        assert!(err.contains("at most"), "unexpected error: {err}");
    }

    #[test]
    fn request_id_length_bound_is_bytes_not_chars() {
        // 33 two-byte chars = 66 bytes: under the char count, over the byte
        // bound. The bound guards the stored string, so bytes must win.
        let id = "é".repeat(33);
        assert_eq!(id.chars().count(), 33);
        assert!(id.len() > MAX_EXPORT_REQUEST_ID_LEN);
        assert!(parse_export_request_id(&json!({ "requestId": id })).is_err());
    }

    #[test]
    fn request_id_non_string_is_rejected() {
        for bad in [json!(42), json!(true), json!(["a"]), json!({ "a": 1 })] {
            let err = parse_export_request_id(&json!({ "requestId": bad }))
                .unwrap_err();
            assert!(err.contains("must be a string"), "unexpected error: {err}");
        }
    }

    #[test]
    fn request_id_empty_is_rejected() {
        // An empty id can never match a listener's own id, so accepting it
        // would silently produce an event no one will claim.
        let err = parse_export_request_id(&json!({ "requestId": "" })).unwrap_err();
        assert!(err.contains("must not be empty"), "unexpected error: {err}");
    }

    #[test]
    fn request_id_with_control_characters_is_rejected() {
        for bad in ["a\0b", "a\nb", "a\rb"] {
            let err = parse_export_request_id(&json!({ "requestId": bad })).unwrap_err();
            assert!(err.contains("control characters"), "unexpected error: {err}");
        }
    }

    #[test]
    fn export_scene_rejects_bad_request_id_before_queueing() {
        // A rejected id must surface its own error, NOT fall through to the
        // uninitialized-PendingCommands error every accepted payload returns
        // under native test — that ordering is what proves nothing was queued.
        let result = run("export_scene", json!({ "requestId": 42 }));
        let err = result.unwrap_err();
        assert!(err.contains("must be a string"), "unexpected error: {err}");
        assert!(!err.contains("not initialized"));
    }

    #[test]
    fn export_scene_json_alias_validates_request_id_too() {
        let err = run("export_scene_json", json!({ "requestId": "" })).unwrap_err();
        assert!(err.contains("must not be empty"), "unexpected error: {err}");
    }

    // === load_scene ===

    #[test]
    fn load_scene_accepts_valid_json_field() {
        let result = run("load_scene", json!({
            "json": crate::core::scene_file::test_scene_json()
        }));
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("not initialized"));
    }

    #[test]
    fn load_scene_rejects_missing_json_field() {
        let result = run("load_scene", json!({}));
        assert!(result.is_err());
        let err = result.unwrap_err();
        assert!(
            err.contains("json") || err.contains("Missing"),
            "Expected missing json field error, got: {}",
            err
        );
    }

    #[test]
    fn validate_scene_succeeds_without_a_pending_queue() {
        assert!(run("validate_scene", json!({"json": crate::core::scene_file::test_scene_json()})).is_ok());
    }

    #[test]
    fn invalid_scene_is_rejected_before_queueing() {
        for command in ["validate_scene", "load_scene", "import_scene_json"] {
            let error = run(command, json!({"json": "{}"})).unwrap_err();
            assert!(error.contains("Invalid scene file"), "{error}");
        }
    }

    // === new_scene ===

    #[test]
    fn new_scene_accepts_any_payload() {
        let result = run("new_scene", json!({}));
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("not initialized"));
    }

    // === import_gltf ===

    #[test]
    fn import_gltf_accepts_valid_payload() {
        let result = run("import_gltf", json!({
            "dataBase64": GLTF_JSON_BASE64,
            "name": "my_model.glb"
        }));
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("not initialized"));
    }

    #[test]
    fn import_gltf_rejects_missing_name() {
        let result = run("import_gltf", json!({
            "dataBase64": GLTF_JSON_BASE64
        }));
        assert!(result.is_err());
        let err = result.unwrap_err();
        assert!(
            err.contains("name") || err.contains("Invalid"),
            "Expected parse error for missing name, got: {}",
            err
        );
    }

    #[test]
    fn import_gltf_rejects_missing_data_base64() {
        let result = run("import_gltf", json!({"name": "model.glb"}));
        assert!(result.is_err());
        let err = result.unwrap_err();
        assert!(
            err.contains("data_base64") || err.contains("dataBase64") || err.contains("Invalid"),
            "Expected parse error for missing dataBase64, got: {}",
            err
        );
    }

    // === load_texture ===

    /// A 1x1 PNG as a data URL. The handler never decodes it; the drain does.
    const PNG_DATA_URL: &str = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

    #[test]
    fn load_texture_accepts_the_payload_every_web_producer_sends() {
        // `dataBase64`, as assetSlice.loadTexture, the chat handler and the MCP
        // manifests send it. Until #10397 the field was named `data`, so this
        // payload failed to parse and nothing was ever queued.
        let pending = run_with_queue("load_texture", json!({
            "dataBase64": PNG_DATA_URL,
            "name": "stone.png",
            "entityId": "entity-1",
            "slot": "base_color"
        }));

        assert_eq!(pending.texture_load_requests.len(), 1);
        let request = &pending.texture_load_requests[0];
        assert_eq!(request.data_base64, PNG_DATA_URL);
        assert_eq!(request.name, "stone.png");
        assert_eq!(request.entity_id, "entity-1");
        assert_eq!(request.slot, "base_color");
    }

    #[test]
    fn load_texture_still_accepts_the_old_data_field() {
        let pending = run_with_queue("load_texture", json!({
            "data": PNG_DATA_URL,
            "name": "stone.png",
            "entityId": "entity-1",
            "slot": "base_color"
        }));

        assert_eq!(pending.texture_load_requests.len(), 1);
        assert_eq!(pending.texture_load_requests[0].data_base64, PNG_DATA_URL);
    }

    #[test]
    fn load_texture_rejects_a_payload_with_no_body_field() {
        let err = run("load_texture", json!({
            "name": "stone.png",
            "entityId": "entity-1",
            "slot": "base_color"
        }))
        .unwrap_err();
        assert!(err.contains("Invalid load_texture payload"), "{err}");
        assert!(err.contains("dataBase64"), "serde must name the field the web sends: {err}");
    }

    // === load_texture / import_gltf format gates (#10396) ===

    /// `{"asset":{"version":"2.0"}}`: the smallest glTF JSON the gate reads.
    const GLTF_JSON_BASE64: &str = "eyJhc3NldCI6eyJ2ZXJzaW9uIjoiMi4wIn19";

    fn texture_payload(data_base64: &str) -> serde_json::Value {
        json!({
            "dataBase64": data_base64,
            "name": "stone.png",
            "entityId": "entity-1",
            "slot": "base_color"
        })
    }

    fn glb_base64(json: &str) -> String {
        use base64::Engine as _;
        base64::engine::general_purpose::STANDARD
            .encode(crate::core::asset_import_guard::fixtures::glb(json, b""))
    }

    /// Like `run_with_queue`, for a payload the handler is expected to refuse:
    /// returns the answer alongside the queue so a test can assert both the
    /// reason and that nothing was queued.
    fn run_with_queue_result(
        command: &str,
        payload: serde_json::Value,
    ) -> (Result<(), String>, crate::core::pending::PendingCommands) {
        let mut pending = crate::core::pending::PendingCommands::default();
        crate::core::pending::register_pending_commands(&mut pending as *mut _);
        let _guard = PendingGuard;
        let result = dispatch(command, &payload)
            .expect("scene dispatch returned None for known command");
        (result, pending)
    }

    #[test]
    fn load_texture_refuses_ktx2_before_queueing() {
        let (result, pending) = run_with_queue_result(
            "load_texture",
            texture_payload("data:image/ktx2;base64,q0tUWCAyMLsNChoK"),
        );
        let err = result.unwrap_err();
        assert!(err.starts_with("load_texture refused: "), "{err}");
        assert!(err.contains("image/ktx2"), "{err}");
        assert!(err.contains("image/png") && err.contains("image/jpeg"), "must name the accepted formats: {err}");
        assert!(pending.texture_load_requests.is_empty(), "a refused texture must not be queued");
    }

    #[test]
    fn load_texture_refuses_dds_and_webp_by_name() {
        for declared in ["image/x-dds", "image/vnd-ms.dds", "image/webp"] {
            let (result, pending) = run_with_queue_result(
                "load_texture",
                texture_payload(&format!("data:{declared};base64,AAAA")),
            );
            let err = result.unwrap_err();
            assert!(err.contains(declared), "{err}");
            assert!(err.contains("image/png, image/jpeg"), "{err}");
            assert!(pending.texture_load_requests.is_empty());
        }
    }

    #[test]
    fn load_texture_accepts_png_and_jpeg_in_any_case_with_parameters() {
        for data in [
            "DATA:Image/PNG;charset=utf-8;BASE64,iVBORw0KGgo=",
            "data:image/jpeg;base64,/9j/4AAQ",
            "data:image/jpg;base64,/9j/4AAQ",
        ] {
            let pending = run_with_queue("load_texture", texture_payload(data));
            assert_eq!(pending.texture_load_requests.len(), 1, "{data}");
            assert_eq!(pending.texture_load_requests[0].data_base64, data);
        }
    }

    #[test]
    fn load_texture_accepts_a_raw_base64_body_that_starts_like_a_png_or_a_jpeg() {
        // No header means the body's own signature bytes choose the decoder,
        // PNG or JPEG; neither dispatch can reach the KTX2 decoder.
        for raw in ["iVBORw0KGgo=", "/9j/4AAQ"] {
            let pending = run_with_queue("load_texture", texture_payload(raw));
            assert_eq!(pending.texture_load_requests.len(), 1, "{raw}");
        }
    }

    #[test]
    fn load_texture_refuses_a_raw_base64_body_that_is_neither_png_nor_jpeg() {
        // Until #10396 this was accepted as PNG and failed in the drain with
        // nothing but a log line.
        let (result, pending) = run_with_queue_result("load_texture", texture_payload("AAAA"));
        let err = result.unwrap_err();
        assert_eq!(
            err,
            "load_texture refused: raw base64 texture data is neither PNG nor JPEG; send a data \
             URL that names image/png or image/jpeg"
        );
        assert!(pending.texture_load_requests.is_empty());
    }

    #[test]
    fn load_texture_refuses_an_empty_body() {
        let (result, pending) = run_with_queue_result("load_texture", texture_payload(""));
        assert!(result.unwrap_err().contains("texture data is empty"));
        assert!(pending.texture_load_requests.is_empty());
    }

    #[test]
    fn load_texture_refuses_a_payload_over_the_size_cap() {
        let body = "A".repeat(MAX_TEXTURE_BASE64_LEN + 1);
        let (result, pending) = run_with_queue_result("load_texture", texture_payload(&body));
        let err = result.unwrap_err();
        assert!(err.contains("over the 50 MB limit"), "{err}");
        assert!(pending.texture_load_requests.is_empty());
    }

    #[test]
    fn import_gltf_refuses_a_glb_with_a_ktx2_image_before_queueing() {
        let data = glb_base64(
            r#"{"asset":{"version":"2.0"},"images":[{"mimeType":"image/ktx2","bufferView":0}]}"#,
        );
        let (result, pending) = run_with_queue_result("import_gltf", json!({
            "dataBase64": data,
            "name": "crafted.glb"
        }));
        let err = result.unwrap_err();
        assert!(err.starts_with("import_gltf refused: "), "{err}");
        assert!(err.contains("image #0") && err.contains("KTX2"), "{err}");
        assert!(err.contains("PNG or JPEG"), "must say what to do instead: {err}");
        assert!(pending.gltf_import_requests.is_empty(), "a refused model must not be queued");
    }

    #[test]
    fn import_gltf_accepts_a_glb_with_a_png_image() {
        let data = glb_base64(
            r#"{"asset":{"version":"2.0"},"images":[{"uri":"data:image/png;base64,iVBORw0KGgo="}]}"#,
        );
        let pending = run_with_queue("import_gltf", json!({
            "dataBase64": format!("data:model/gltf-binary;base64,{data}"),
            "name": "textured.glb"
        }));
        assert_eq!(pending.gltf_import_requests.len(), 1);
        assert_eq!(pending.gltf_import_requests[0].name, "textured.glb");
    }

    #[test]
    fn import_gltf_refuses_a_malformed_glb_header() {
        use base64::Engine as _;
        // The magic and a version, then nothing: no total length, no chunk.
        let data = base64::engine::general_purpose::STANDARD.encode(b"glTF\x02\x00\x00\x00");
        let (result, pending) = run_with_queue_result("import_gltf", json!({
            "dataBase64": data,
            "name": "truncated.glb"
        }));
        let err = result.unwrap_err();
        assert!(err.contains("not a readable glTF/GLB file"), "{err}");
        assert!(err.contains("GLB header is truncated"), "{err}");
        assert!(pending.gltf_import_requests.is_empty());
    }

    #[test]
    fn import_gltf_refuses_basis_universal_textures() {
        let data = glb_base64(r#"{"asset":{"version":"2.0"},"extensionsRequired":["KHR_texture_basisu"]}"#);
        let (result, pending) = run_with_queue_result("import_gltf", json!({
            "dataBase64": data,
            "name": "basisu.glb"
        }));
        assert!(result.unwrap_err().contains("KHR_texture_basisu"));
        assert!(pending.gltf_import_requests.is_empty());
    }

    #[test]
    fn import_gltf_refuses_a_json_document_with_a_ktx2_uri() {
        use base64::Engine as _;
        let data = base64::engine::general_purpose::STANDARD
            .encode(r#"{"asset":{"version":"2.0"},"images":[{"uri":"textures/albedo.ktx2"}]}"#);
        let (result, pending) = run_with_queue_result("import_gltf", json!({
            "dataBase64": data,
            "name": "model.gltf"
        }));
        assert!(result.unwrap_err().contains("file extension"));
        assert!(pending.gltf_import_requests.is_empty());
    }

    #[test]
    fn import_gltf_refuses_a_payload_over_the_size_cap() {
        let body = "A".repeat(MAX_GLTF_BASE64_LEN + 1);
        let (result, pending) = run_with_queue_result("import_gltf", json!({
            "dataBase64": body,
            "name": "huge.glb"
        }));
        let err = result.unwrap_err();
        assert!(err.contains("over the 50 MB limit"), "{err}");
        assert!(pending.gltf_import_requests.is_empty());
    }

    /// Initialize a real `PendingCommands`, register it for bridge access, run
    /// `command`, and return the populated queue so a test can inspect exactly
    /// what was enqueued. Unlike `run` (which deliberately leaves the queue
    /// uninitialized and only proves parsing via the "not initialized" error),
    /// this drives the request all the way into the queue and asserts the
    /// dispatch reported success.
    /// RAII guard that clears the `PENDING_COMMANDS` thread-local on drop. The
    /// helper registers a pointer to a stack-local queue; without this guard the
    /// thread-local would retain that pointer after the local is moved out (or
    /// after an `expect`/`assert!` unwinds), leaving a dangling pointer that a
    /// later test on the same reused harness thread would dereference through the
    /// `unsafe` deref in `with_pending`. `Drop` fires on both the success and the
    /// panic path, so the thread-local is always returned to "not initialized".
    struct PendingGuard;
    impl Drop for PendingGuard {
        fn drop(&mut self) {
            crate::core::pending::unregister_pending_commands();
        }
    }

    fn run_with_queue(
        command: &str,
        payload: serde_json::Value,
    ) -> crate::core::pending::PendingCommands {
        let mut pending = crate::core::pending::PendingCommands::default();
        crate::core::pending::register_pending_commands(&mut pending as *mut _);
        // Clear the registered pointer before `pending` is moved out below (and
        // even if the dispatch assertions unwind). Must outlive every use of the
        // registered pointer, i.e. the `dispatch` call.
        let _guard = PendingGuard;
        let result = dispatch(command, &payload)
            .expect("scene dispatch returned None for known command");
        // With the queue registered, the command must succeed (no "not initialized").
        assert!(
            result.is_ok(),
            "expected {} to queue successfully, got: {:?}",
            command,
            result
        );
        pending
    }

    #[test]
    fn import_gltf_queues_target_entity_id() {
        // The replace-in-place contract: a payload carrying targetEntityId must
        // queue a GltfImportRequest whose target_entity_id == Some(<provided id>).
        // Pre-fix code dropped this field on the floor, so this assertion FAILS
        // pre-fix (target_entity_id would be None) and passes post-fix.
        let pending = run_with_queue("import_gltf", json!({
            "dataBase64": GLTF_JSON_BASE64,
            "name": "my_model.glb",
            "targetEntityId": "entity-42"
        }));

        assert_eq!(
            pending.gltf_import_requests.len(),
            1,
            "exactly one glTF import should be queued"
        );
        let request = &pending.gltf_import_requests[0];
        assert_eq!(
            request.target_entity_id.as_deref(),
            Some("entity-42"),
            "targetEntityId must be carried through to the queued request"
        );
        // Sanity-check the rest of the payload survived too.
        assert_eq!(request.name, "my_model.glb");
        assert_eq!(request.data_base64, GLTF_JSON_BASE64);
    }

    #[test]
    fn data_base64_imports_carry_caller_supplied_asset_ids() {
        let gltf = run_with_queue("import_gltf", json!({
            "id": "4ec30cf9-d98f-4e67-86d9-470a6cdbbe09",
            "dataBase64": GLTF_JSON_BASE64,
            "name": "my_model.glb"
        }));
        assert_eq!(
            gltf.gltf_import_requests[0].asset_id.as_deref(),
            Some("4ec30cf9-d98f-4e67-86d9-470a6cdbbe09")
        );

        let audio = run_with_queue("import_audio", json!({
            "id": "7ace805c-ff9f-4a4d-89e8-4d3ea890fa4e",
            "dataBase64": "U3Bhd25Gb3JnZQ==",
            "name": "theme.ogg"
        }));
        assert_eq!(
            audio.audio_import_requests[0].asset_id.as_deref(),
            Some("7ace805c-ff9f-4a4d-89e8-4d3ea890fa4e")
        );
    }

    #[test]
    fn import_gltf_target_entity_id_defaults_to_none() {
        // Negative/normalization case: an absent targetEntityId yields
        // target_entity_id == None (engine-generated fallback — a new root entity
        // is spawned rather than replacing an existing one).
        let pending = run_with_queue("import_gltf", json!({
            "dataBase64": GLTF_JSON_BASE64,
            "name": "my_model.glb"
        }));

        assert_eq!(pending.gltf_import_requests.len(), 1);
        assert_eq!(
            pending.gltf_import_requests[0].target_entity_id, None,
            "absent targetEntityId must normalize to None (new-root fallback)"
        );
    }

    #[test]
    fn import_audio_queues_payload_for_metadata_size() {
        let pending = run_with_queue("import_audio", json!({
            "dataBase64": "U3Bhd25Gb3JnZQ==",
            "name": "theme.ogg"
        }));

        assert_eq!(pending.audio_import_requests.len(), 1);
        let request = &pending.audio_import_requests[0];
        assert_eq!(request.asset_id, None);
        assert_eq!(request.data_base64, "U3Bhd25Gb3JnZQ==");
        assert_eq!(request.name, "theme.ogg");
    }

    #[test]
    fn import_gltf_null_target_entity_id_normalizes_to_none() {
        // A malformed/explicit-null targetEntityId must also fall back to None
        // rather than failing the parse, so the replace-in-place validation path
        // degrades to spawning a new root entity.
        let pending = run_with_queue("import_gltf", json!({
            "dataBase64": GLTF_JSON_BASE64,
            "name": "my_model.glb",
            "targetEntityId": serde_json::Value::Null
        }));

        assert_eq!(pending.gltf_import_requests.len(), 1);
        assert_eq!(
            pending.gltf_import_requests[0].target_entity_id, None,
            "null targetEntityId must normalize to None, not fail the parse"
        );
    }

    // === set_script ===

    #[test]
    fn set_script_accepts_valid_payload() {
        let result = run("set_script", json!({
            "entityId": "entity-1",
            "source": "console.log('hello');"
        }));
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("not initialized"));
    }

    #[test]
    fn set_script_enabled_defaults_to_true() {
        // enabled has default = true, so it's optional
        let result = run("set_script", json!({
            "entityId": "entity-1",
            "source": ""
        }));
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("not initialized"));
    }

    #[test]
    fn set_script_rejects_missing_entity_id() {
        let result = run("set_script", json!({"source": "code"}));
        assert!(result.is_err());
        let err = result.unwrap_err();
        assert!(
            err.contains("entity_id") || err.contains("entityId") || err.contains("Invalid"),
            "Expected parse error, got: {}",
            err
        );
    }

    #[test]
    fn set_script_rejects_missing_source() {
        let result = run("set_script", json!({"entityId": "entity-1"}));
        assert!(result.is_err());
        let err = result.unwrap_err();
        assert!(
            err.contains("source") || err.contains("Invalid"),
            "Expected parse error for missing source, got: {}",
            err
        );
    }

    // === remove_script ===

    #[test]
    fn remove_script_accepts_valid_entity_id() {
        let result = run("remove_script", json!({"entityId": "entity-1"}));
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("not initialized"));
    }

    #[test]
    fn remove_script_rejects_missing_entity_id() {
        let result = run("remove_script", json!({}));
        assert!(result.is_err());
        let err = result.unwrap_err();
        assert!(
            err.contains("entityId") || err.contains("Missing"),
            "Expected missing entityId error, got: {}",
            err
        );
    }

    // === place_asset ===

    #[test]
    fn place_asset_accepts_asset_id_without_position() {
        let result = run("place_asset", json!({"assetId": "asset-1"}));
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("not initialized"));
    }

    #[test]
    fn place_asset_accepts_position() {
        let result = run("place_asset", json!({
            "assetId": "asset-1",
            "position": [1.0, 0.0, 2.0]
        }));
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("not initialized"));
    }

    // === delete_asset ===

    #[test]
    fn delete_asset_accepts_valid_asset_id() {
        let result = run("delete_asset", json!({"assetId": "asset-1"}));
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("not initialized"));
    }

    // === list_assets (query) ===

    #[test]
    fn list_assets_queues_query() {
        let result = run("list_assets", json!({}));
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("not initialized"));
    }

    // === dispatch returns None for unknown commands ===

    #[test]
    fn dispatch_returns_none_for_unknown_command() {
        let result = dispatch("definitely_not_scene", &json!({}));
        assert!(result.is_none(), "Unknown command should return None");
    }

    // === import_gltf Undeletable guard (security regression) ===
    //
    // The replace-in-place logic in bridge::scene_io::apply_gltf_import queries for
    // target candidates using:
    //
    //   Query<(Entity, &EntityId), (Without<Children>, Without<entity_factory::Undeletable>)>
    //
    // The `Without<entity_factory::Undeletable>` filter is the security guard that
    // prevents a client-supplied `targetEntityId` from matching the Main Camera (which
    // carries EntityId + Undeletable but has no children at rest).  Without it, the
    // camera's EntityType is overwritten to GltfModel and a glTF scene is attached —
    // corrupting the renderer.
    //
    // bridge::scene_io is wasm32-only and cannot be compiled under native `cargo test`
    // (lib.rs gates `pub mod bridge` behind `#[cfg(target_arch = "wasm32")]`).  The
    // test below exercises the exact query-filter semantics using a real Bevy World so
    // the guard is verified at the ECS level without requiring the bridge module.  If
    // the Without<Undeletable> guard is removed from the bridge query, the second
    // assertion ("undeletable entity must be excluded") would pass only because the
    // bridge is not compiled natively — but then the WASM build behaviour would be
    // wrong.  The test is therefore a specification test: it proves that the filter
    // semantics are correct and must be preserved in the bridge query.
    #[test]
    fn gltf_import_target_query_excludes_undeletable_entities() {
        use bevy::prelude::*;
        use crate::core::entity_id::EntityId;
        use crate::core::entity_factory::Undeletable;

        let mut world = World::new();

        // Spawn a normal (deletable) entity matching the target id — must be found.
        let normal_id = "target-entity-normal";
        world.spawn((EntityId::new(normal_id),));

        // Spawn an Undeletable entity with the same id string pattern — simulates
        // the Main Camera, which is the entity this guard must protect.
        let camera_id = "target-entity-camera";
        world.spawn((EntityId::new(camera_id), Undeletable));

        // === Test 1: without the Undeletable guard ===
        // A query that only excludes Children (the pre-fix state) would match the
        // Undeletable entity when asked for camera_id.  We verify this to confirm
        // the test would FAIL in the unguarded state (adversarial check).
        {
            let mut q = world.query_filtered::<(Entity, &EntityId), Without<Children>>();
            let found_camera = q.iter(&world).any(|(_, eid)| eid.0 == camera_id);
            assert!(
                found_camera,
                "adversarial check: the pre-fix query (Without<Children> only) DOES match the \
                 Undeletable camera entity — confirming the guard is necessary"
            );
        }

        // === Test 2: with the Undeletable guard (post-fix) ===
        // The corrected query excludes Undeletable entities entirely.
        {
            let mut q = world.query_filtered::<(Entity, &EntityId), (Without<Children>, Without<Undeletable>)>();
            let results: Vec<_> = q.iter(&world).collect();

            // The normal entity is still reachable.
            let found_normal = results.iter().any(|(_, eid)| eid.0 == normal_id);
            assert!(
                found_normal,
                "guarded query must still return the normal (deletable) entity"
            );

            // The Undeletable entity is excluded — a targetEntityId pointing at the
            // camera must NOT produce a match, triggering the new-root-spawn fallback.
            let found_camera = results.iter().any(|(_, eid)| eid.0 == camera_id);
            assert!(
                !found_camera,
                "guarded query must NOT return the Undeletable camera entity; \
                 a client-supplied targetEntityId matching the camera must fall through \
                 to new-root spawn, not corrupt the camera"
            );
        }
    }
}
