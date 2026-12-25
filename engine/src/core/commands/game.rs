//! Game component and camera command handlers.

use crate::core::pending_commands::{
    queue_game_component_add_from_bridge, queue_game_component_update_from_bridge,
    queue_game_component_removal_from_bridge, queue_set_game_camera_from_bridge,
    queue_remove_game_camera_from_bridge,
    queue_set_active_game_camera_from_bridge, queue_camera_shake_from_bridge,
    queue_mouse_delta_from_bridge,
    GameComponentAddRequest, GameComponentUpdateRequest, GameComponentRemovalRequest,
    SetGameCameraRequest, RemoveGameCameraRequest, SetActiveGameCameraRequest, CameraShakeRequest, QueryRequest,
};

/// Handle add_game_component command.
/// Payload: { entityId, componentType, properties? }
fn handle_add_game_component(payload: serde_json::Value) -> super::CommandResult {
    let entity_id = payload.get("entityId")
        .and_then(|v| v.as_str())
        .ok_or("Missing entityId")?
        .to_string();

    let component_type = payload.get("componentType")
        .and_then(|v| v.as_str())
        .ok_or("Missing componentType")?
        .to_string();

    let properties = payload.get("properties")
        .cloned()
        .unwrap_or(serde_json::Value::Object(serde_json::Map::new()));

    let properties_json = properties.to_string();

    let request = GameComponentAddRequest::new(entity_id, component_type, properties_json);

    if queue_game_component_add_from_bridge(request) {
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Handle update_game_component command.
/// Payload: { entityId, componentType, properties }
fn handle_update_game_component(payload: serde_json::Value) -> super::CommandResult {
    let entity_id = payload.get("entityId")
        .and_then(|v| v.as_str())
        .ok_or("Missing entityId")?
        .to_string();

    let component_type = payload.get("componentType")
        .and_then(|v| v.as_str())
        .ok_or("Missing componentType")?
        .to_string();

    let properties = payload.get("properties")
        .cloned()
        .unwrap_or(serde_json::Value::Object(serde_json::Map::new()));

    let properties_json = properties.to_string();

    let request = GameComponentUpdateRequest {
        entity_id,
        component_type,
        properties_json,
    };

    if queue_game_component_update_from_bridge(request) {
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Handle remove_game_component command.
/// Payload: { entityId, componentName }
fn handle_remove_game_component(payload: serde_json::Value) -> super::CommandResult {
    let entity_id = payload.get("entityId")
        .and_then(|v| v.as_str())
        .ok_or("Missing entityId")?
        .to_string();

    let component_name = payload.get("componentName")
        .and_then(|v| v.as_str())
        .ok_or("Missing componentName")?
        .to_string();

    let request = GameComponentRemovalRequest {
        entity_id,
        component_name,
    };

    if queue_game_component_removal_from_bridge(request) {
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Handle list_game_component_types command.
/// Queues a static query response with all available game component type names.
/// The query system will emit a QUERY_GAME_COMPONENT_TYPES event with the full list.
fn handle_list_game_component_types(_payload: serde_json::Value) -> super::CommandResult {
    use crate::core::pending_commands::{queue_query_from_bridge, QueryRequest};
    // Best-effort queue — may fail in test context (no PendingCommands resource).
    // The command itself always succeeds; the event fires on the next frame if the
    // engine is running.
    let _ = queue_query_from_bridge(QueryRequest::GameComponentTypes);
    Ok(())
}

// --- Game Camera Commands ---

/// Handle set_game_camera command.
///
/// Payload: { entity_id, mode, target_entity?, ...mode-specific params }
///
/// `entity_id` is the CAMERA entity being configured; `target_entity` is what it follows.
///
/// `mode` is a flat discriminator string (`"thirdPersonFollow"`, …) with its parameters as
/// siblings, which is what the MCP manifest documents and what every caller sends.
/// `GameCameraMode` itself is an externally-tagged enum of struct variants — deserializing the
/// wire `mode` straight into it rejected every payload ever sent, and since `dispatchCommand`
/// returns void that made the command a silent no-op from all six call sites.
fn handle_set_game_camera(payload: serde_json::Value) -> super::CommandResult {
    let entity_id = payload.get("entity_id")
        .or_else(|| payload.get("entityId"))
        .and_then(|v| v.as_str())
        .ok_or("Missing entity_id")?
        .to_string();

    let mode_name = payload.get("mode")
        .ok_or("Missing mode")?
        .as_str()
        .ok_or("Invalid mode: expected a mode name string")?;
    let mode = super::super::game_camera::GameCameraMode::from_flat(mode_name, &payload)
        .map_err(|e| format!("Invalid mode: {}", e))?;

    let target_entity = payload.get("target_entity")
        .or_else(|| payload.get("targetEntity"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());

    if queue_set_game_camera_from_bridge(SetGameCameraRequest {
        entity_id,
        mode,
        target_entity,
    }) {
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

fn handle_remove_game_camera(payload: serde_json::Value) -> super::CommandResult {
    let entity_id = payload.get("entityId")
        .or_else(|| payload.get("entity_id"))
        .and_then(|v| v.as_str())
        .ok_or("Missing entityId")?
        .to_string();

    if queue_remove_game_camera_from_bridge(RemoveGameCameraRequest { entity_id }) {
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Handle set_active_game_camera command.
/// Payload: { entity_id }, where null leaves no camera active.
fn handle_set_active_game_camera(payload: serde_json::Value) -> super::CommandResult {
    let entity_id = match payload.get("entity_id").or_else(|| payload.get("entityId")) {
        Some(serde_json::Value::Null) => None,
        Some(serde_json::Value::String(id)) => Some(id.clone()),
        _ => return Err("Missing entity_id".to_string()),
    };

    if queue_set_active_game_camera_from_bridge(SetActiveGameCameraRequest {
        entity_id,
    }) {
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Handle camera_shake command.
/// Payload: { intensity, duration }
fn handle_camera_shake(payload: serde_json::Value) -> super::CommandResult {
    let intensity = payload.get("intensity")
        .and_then(|v| v.as_f64())
        .ok_or("Missing intensity")? as f32;

    let duration = payload.get("duration")
        .and_then(|v| v.as_f64())
        .ok_or("Missing duration")? as f32;

    if !intensity.is_finite() || !duration.is_finite() {
        return Err("camera_shake: intensity and duration must be finite numbers".to_string());
    }

    let intensity = intensity.clamp(0.0, 100.0);
    let duration = duration.clamp(0.0, 30.0);

    if queue_camera_shake_from_bridge(CameraShakeRequest {
        intensity,
        duration,
    }) {
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Handle mouse_delta command.
/// Payload: { dx, dy }
fn handle_mouse_delta(payload: serde_json::Value) -> super::CommandResult {
    let dx = payload.get("dx").and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
    let dy = payload.get("dy").and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;

    if !dx.is_finite() || !dy.is_finite() {
        return Err("mouse_delta values must be finite".into());
    }

    if queue_mouse_delta_from_bridge(dx, dy) {
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

pub fn dispatch(command: &str, payload: &serde_json::Value) -> Option<super::CommandResult> {
    match command {
        "add_game_component" => Some(handle_add_game_component(payload.clone())),
        "update_game_component" => Some(handle_update_game_component(payload.clone())),
        "remove_game_component" => Some(handle_remove_game_component(payload.clone())),
        "get_game_components" => {
            let entity_id = payload.get("entityId")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_default();
            Some(super::handle_query(QueryRequest::GameComponentState { entity_id }))
        }
        "list_game_component_types" => Some(handle_list_game_component_types(payload.clone())),
        "set_game_camera" => Some(handle_set_game_camera(payload.clone())),
        "remove_game_camera" => Some(handle_remove_game_camera(payload.clone())),
        "set_active_game_camera" => Some(handle_set_active_game_camera(payload.clone())),
        "camera_shake" => Some(handle_camera_shake(payload.clone())),
        "mouse_delta" => Some(handle_mouse_delta(payload.clone())),
        "get_game_camera" => {
            // NOTE: checks both "entityId" and "entity_id" field names
            let entity_id = payload.get("entityId")
                .or_else(|| payload.get("entity_id"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_default();
            Some(super::handle_query(QueryRequest::GameCameraState { entity_id }))
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn run(command: &str, payload: serde_json::Value) -> Result<(), String> {
        dispatch(command, &payload).expect("game dispatch returned None for known command")
    }

    // === add_game_component ===

    #[test]
    fn add_game_component_accepts_valid_payload() {
        let result = run("add_game_component", json!({
            "entityId": "entity-1",
            "componentType": "Health"
        }));
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("not initialized"));
    }

    #[test]
    fn add_game_component_accepts_optional_properties() {
        let result = run("add_game_component", json!({
            "entityId": "entity-1",
            "componentType": "CharacterController",
            "properties": {"speed": 5.0, "jumpHeight": 2.0}
        }));
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("not initialized"));
    }

    #[test]
    fn add_game_component_rejects_missing_entity_id() {
        let result = run("add_game_component", json!({
            "componentType": "Health"
        }));
        assert!(result.is_err());
        let err = result.unwrap_err();
        assert!(
            err.contains("entityId") || err.contains("Missing"),
            "Expected missing entityId error, got: {}",
            err
        );
    }

    #[test]
    fn add_game_component_rejects_missing_component_type() {
        let result = run("add_game_component", json!({
            "entityId": "entity-1"
        }));
        assert!(result.is_err());
        let err = result.unwrap_err();
        assert!(
            err.contains("componentType") || err.contains("Missing"),
            "Expected missing componentType error, got: {}",
            err
        );
    }

    // === update_game_component ===

    #[test]
    fn update_game_component_accepts_valid_payload() {
        let result = run("update_game_component", json!({
            "entityId": "entity-1",
            "componentType": "Health",
            "properties": {"maxHealth": 100}
        }));
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("not initialized"));
    }

    // === remove_game_component ===

    #[test]
    fn remove_game_component_accepts_valid_payload() {
        let result = run("remove_game_component", json!({
            "entityId": "entity-1",
            "componentName": "Health"
        }));
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("not initialized"));
    }

    #[test]
    fn remove_game_component_rejects_missing_component_name() {
        let result = run("remove_game_component", json!({
            "entityId": "entity-1"
        }));
        assert!(result.is_err());
        let err = result.unwrap_err();
        assert!(
            err.contains("componentName") || err.contains("Missing"),
            "Expected missing componentName error, got: {}",
            err
        );
    }

    // === list_game_component_types ===

    #[test]
    fn list_game_component_types_returns_ok() {
        let result = run("list_game_component_types", json!({}));
        // This is a synchronous query that returns Ok immediately
        assert!(result.is_ok(), "list_game_component_types should return Ok");
    }

    // === get_game_components (query) ===

    #[test]
    fn get_game_components_queues_query() {
        let result = run("get_game_components", json!({"entityId": "entity-1"}));
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("not initialized"));
    }

    // === camera_shake ===

    #[test]
    fn camera_shake_accepts_intensity_and_duration() {
        let result = run("camera_shake", json!({
            "intensity": 0.5,
            "duration": 1.0
        }));
        assert!(result.is_err());
        let err = result.unwrap_err();
        // Should reach handler (not "Unknown")
        assert!(!err.contains("Unknown"), "Should reach camera_shake handler, got: {}", err);
    }

    // === mouse_delta ===

    #[test]
    fn mouse_delta_accepts_empty_payload_with_defaults() {
        // dx and dy default to 0.0 if missing
        let result = run("mouse_delta", json!({}));
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("not initialized"));
    }

    #[test]
    fn mouse_delta_accepts_dx_dy_values() {
        let result = run("mouse_delta", json!({"dx": 5.0, "dy": -3.0}));
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("not initialized"));
    }

    // === set_game_camera ===
    //
    // The wire contract is the FLAT camelCase form the MCP manifest documents and every
    // JS caller sends: a `mode` string plus sibling params. `GameCameraMode` itself is an
    // externally-tagged serde enum of struct variants (that representation is load-bearing
    // for `.forge` scene files), so the command boundary must translate. Before that
    // translation existed the handler deserialized `mode` straight into the enum, which
    // rejected every payload ever sent — and because `dispatchCommand` returns void, the
    // command was a silent no-op from every call site.

    #[test]
    fn set_game_camera_accepts_flat_third_person_payload() {
        let result = run("set_game_camera", json!({
            "entityId": "camera-1",
            "mode": "thirdPersonFollow",
            "targetEntity": "player-1",
            "offset": [0.0, 3.0, -6.0],
            "damping": 4.0,
        }));
        assert!(result.is_err());
        let err = result.unwrap_err();
        assert!(err.contains("not initialized"), "mode was rejected before queueing: {}", err);
    }

    #[test]
    fn set_game_camera_accepts_bare_mode_string_for_every_variant() {
        for mode in ["thirdPersonFollow", "firstPerson", "sideScroller", "topDown", "fixed", "orbital"] {
            let result = run("set_game_camera", json!({"entityId": "camera-1", "mode": mode}));
            assert!(result.is_err());
            let err = result.unwrap_err();
            assert!(err.contains("not initialized"), "mode {} was rejected before queueing: {}", mode, err);
        }
    }

    #[test]
    fn set_game_camera_rejects_unknown_mode() {
        let result = run("set_game_camera", json!({"entityId": "camera-1", "mode": "cinematic"}));
        assert!(result.is_err());
        let err = result.unwrap_err();
        assert!(err.contains("Invalid mode"), "expected an invalid-mode error, got: {}", err);
    }

    #[test]
    fn set_game_camera_rejects_missing_mode() {
        let result = run("set_game_camera", json!({"entityId": "camera-1"}));
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Missing mode"));
    }

    #[test]
    fn remove_game_camera_accepts_camel_and_snake_case_entity_ids() {
        for payload in [json!({"entityId": "camera-1"}), json!({"entity_id": "camera-1"})] {
            let result = run("remove_game_camera", payload);
            assert!(result.is_err());
            assert!(result.unwrap_err().contains("not initialized"));
        }
    }

    #[test]
    fn remove_game_camera_rejects_missing_entity_id() {
        let result = run("remove_game_camera", json!({}));
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Missing entityId"));
    }

    // === set_active_game_camera ===

    #[test]
    fn set_active_game_camera_accepts_entity_id() {
        let result = run("set_active_game_camera", json!({"entityId": "entity-1"}));
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("not initialized"));
    }

    /// The inspector and the manifest both use null for "no active camera".
    #[test]
    fn set_active_game_camera_accepts_null_and_rejects_other_types() {
        let err = run("set_active_game_camera", json!({"entityId": null})).unwrap_err();
        assert!(err.contains("not initialized"), "null was rejected: {err}");
        let err = run("set_active_game_camera", json!({"entityId": 7})).unwrap_err();
        assert!(err.contains("Missing"), "a number was accepted: {err}");
    }

    #[test]
    fn set_active_game_camera_rejects_missing_entity_id() {
        let result = run("set_active_game_camera", json!({}));
        assert!(result.is_err());
        let err = result.unwrap_err();
        assert!(
            err.contains("entity_id") || err.contains("Missing"),
            "Expected missing entity_id error, got: {}",
            err
        );
    }

    // === dispatch returns None for unknown commands ===

    #[test]
    fn dispatch_returns_none_for_unknown_command() {
        let result = dispatch("definitely_not_game", &json!({}));
        assert!(result.is_none(), "Unknown command should return None");
    }
}
