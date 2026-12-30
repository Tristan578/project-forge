//! Audio command handlers.

use serde::Deserialize;

use crate::core::pending_commands::{
    queue_audio_update_from_bridge, queue_audio_removal_from_bridge,
    queue_audio_playback_from_bridge, queue_audio_bus_change_from_bridge,
    queue_reverb_zone_command_from_bridge,
    AudioUpdate, AudioRemoval, AudioPlayback, AudioBusChange, AudioBusUpdate, AudioBusCreate,
    AudioBusDelete, AudioBusEffectsUpdate, QueryRequest,
};
use crate::core::reverb_zone::ReverbZoneCommand;

/// Dispatch audio commands.
pub fn dispatch(command: &str, payload: &serde_json::Value) -> Option<super::CommandResult> {
    match command {
        // Audio commands
        "set_audio" => Some(handle_set_audio(payload.clone())),
        "remove_audio" => Some(handle_remove_audio(payload.clone())),
        "play_audio" => Some(handle_play_audio(payload.clone())),
        "stop_audio" => Some(handle_stop_audio(payload.clone())),
        "pause_audio" => Some(handle_pause_audio(payload.clone())),
        "get_audio" => {
            let entity_id = payload.get("entityId")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            entity_id.map(|id| super::handle_query(QueryRequest::AudioData { entity_id: id }))
        }

        // Audio bus commands
        "update_audio_bus" => Some(handle_update_audio_bus(payload.clone())),
        "create_audio_bus" => Some(handle_create_audio_bus(payload.clone())),
        "delete_audio_bus" => Some(handle_delete_audio_bus(payload.clone())),
        "get_audio_buses" => Some(super::handle_query(QueryRequest::AudioBuses)),
        "set_bus_effects" => Some(handle_set_bus_effects(payload.clone())),

        // Reverb zone commands
        "set_reverb_zone" => Some(handle_set_reverb_zone(payload.clone())),
        "toggle_reverb_zone" => Some(handle_toggle_reverb_zone(payload.clone())),
        "remove_reverb_zone" => Some(handle_remove_reverb_zone(payload.clone())),
        "get_reverb_zone" => {
            let entity_id = payload.get("entityId")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            entity_id.map(|id| super::handle_query(QueryRequest::ReverbZoneState { entity_id: id }))
        }

        _ => None,
    }
}

// ---------------------------------------------------------------------------
// Audio handlers
// ---------------------------------------------------------------------------

/// Payload for set_audio command.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SetAudioPayload {
    entity_id: String,
    asset_id: Option<String>,
    volume: Option<f32>,
    pitch: Option<f32>,
    loop_audio: Option<bool>,
    spatial: Option<bool>,
    max_distance: Option<f32>,
    ref_distance: Option<f32>,
    rolloff_factor: Option<f32>,
    autoplay: Option<bool>,
    bus: Option<String>,
    clip: Option<serde_json::Value>,
}

/// Handle set_audio command.
fn handle_set_audio(payload: serde_json::Value) -> super::CommandResult {
    let data: SetAudioPayload = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid set_audio payload: {}", e))?;

    let update = AudioUpdate {
        entity_id: data.entity_id.clone(),
        asset_id: data.asset_id,
        volume: data.volume,
        pitch: data.pitch,
        loop_audio: data.loop_audio,
        spatial: data.spatial,
        max_distance: data.max_distance,
        ref_distance: data.ref_distance,
        rolloff_factor: data.rolloff_factor,
        autoplay: data.autoplay,
        bus: data.bus,
        clip: data.clip,
    };

    if queue_audio_update_from_bridge(update) {
        tracing::info!("Queued audio update for entity: {}", data.entity_id);
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Handle remove_audio command.
fn handle_remove_audio(payload: serde_json::Value) -> super::CommandResult {
    let entity_id = payload.get("entityId")
        .and_then(|v| v.as_str())
        .ok_or("Missing entityId")?
        .to_string();

    let removal = AudioRemoval {
        entity_id: entity_id.clone(),
    };

    if queue_audio_removal_from_bridge(removal) {
        tracing::info!("Queued audio removal for entity: {}", entity_id);
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Handle play_audio command.
fn handle_play_audio(payload: serde_json::Value) -> super::CommandResult {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct PlayAudioPayload {
        entity_id: String,
        volume: Option<f32>,
        pitch: Option<f32>,
    }

    let data: PlayAudioPayload = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid play_audio payload: {}", e))?;

    let playback = AudioPlayback {
        entity_id: data.entity_id.clone(),
        action: "play".to_string(),
        volume: data.volume,
        pitch: data.pitch,
    };

    if queue_audio_playback_from_bridge(playback) {
        tracing::info!("Queued audio play for entity: {}", data.entity_id);
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Handle stop_audio command.
fn handle_stop_audio(payload: serde_json::Value) -> super::CommandResult {
    let entity_id = payload.get("entityId")
        .and_then(|v| v.as_str())
        .ok_or("Missing entityId")?
        .to_string();

    let playback = AudioPlayback {
        entity_id: entity_id.clone(),
        action: "stop".to_string(),
        volume: None,
        pitch: None,
    };

    if queue_audio_playback_from_bridge(playback) {
        tracing::info!("Queued audio stop for entity: {}", entity_id);
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Handle pause_audio command.
fn handle_pause_audio(payload: serde_json::Value) -> super::CommandResult {
    let entity_id = payload.get("entityId")
        .and_then(|v| v.as_str())
        .ok_or("Missing entityId")?
        .to_string();

    let playback = AudioPlayback {
        entity_id: entity_id.clone(),
        action: "pause".to_string(),
        volume: None,
        pitch: None,
    };

    if queue_audio_playback_from_bridge(playback) {
        tracing::info!("Queued audio pause for entity: {}", entity_id);
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

// ---------------------------------------------------------------------------
// Audio bus handlers
// ---------------------------------------------------------------------------

/// The mixer is saved with the scene. JSON has no NaN or infinity, so one of them
/// would be saved as null, and the scene could not be opened again.
fn finite(what: &str, values: impl IntoIterator<Item = f32>) -> super::CommandResult {
    if values.into_iter().all(f32::is_finite) {
        Ok(())
    } else {
        Err(format!("Audio bus {what} must be a number"))
    }
}

/// Payload for update_audio_bus command.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateAudioBusPayload {
    bus_name: String,
    volume: Option<f32>,
    muted: Option<bool>,
    soloed: Option<bool>,
}

/// Handle update_audio_bus command.
fn handle_update_audio_bus(payload: serde_json::Value) -> super::CommandResult {
    let data: UpdateAudioBusPayload = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid update_audio_bus payload: {}", e))?;

    finite("volume", data.volume)?;

    let update = AudioBusUpdate {
        bus_name: data.bus_name.clone(),
        volume: data.volume,
        muted: data.muted,
        soloed: data.soloed,
    };

    if queue_audio_bus_change_from_bridge(AudioBusChange::Update(update)) {
        tracing::info!("Queued audio bus update: {}", data.bus_name);
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Payload for create_audio_bus command.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateAudioBusPayload {
    name: String,
    #[serde(default = "super::default_volume")]
    volume: f32,
}

/// Handle create_audio_bus command.
fn handle_create_audio_bus(payload: serde_json::Value) -> super::CommandResult {
    let data: CreateAudioBusPayload = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid create_audio_bus payload: {}", e))?;

    // Reject "master" name
    if data.name == "master" {
        return Err("Cannot create a bus named 'master' (reserved)".to_string());
    }

    if data.name.is_empty() {
        return Err("Bus name cannot be empty".to_string());
    }

    finite("volume", [data.volume])?;

    let create = AudioBusCreate {
        name: data.name.clone(),
        volume: data.volume.clamp(0.0, 1.0),
        muted: false,
        soloed: false,
    };

    if queue_audio_bus_change_from_bridge(AudioBusChange::Create(create)) {
        tracing::info!("Queued audio bus creation: {}", data.name);
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Payload for delete_audio_bus command.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeleteAudioBusPayload {
    bus_name: String,
}

/// Handle delete_audio_bus command.
fn handle_delete_audio_bus(payload: serde_json::Value) -> super::CommandResult {
    let data: DeleteAudioBusPayload = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid delete_audio_bus payload: {}", e))?;

    if crate::core::audio::PERMANENT_BUSES.contains(&data.bus_name.as_str()) {
        return Err(format!("Cannot delete the '{}' bus: other sounds need it", data.bus_name));
    }

    let delete = AudioBusDelete {
        bus_name: data.bus_name.clone(),
    };

    if queue_audio_bus_change_from_bridge(AudioBusChange::Delete(delete)) {
        tracing::info!("Queued audio bus deletion: {}", data.bus_name);
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Payload for set_bus_effects command.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SetBusEffectsPayload {
    bus_name: String,
    effects: Vec<crate::core::audio::AudioEffectDef>,
}

/// Handle set_bus_effects command (A-2).
fn handle_set_bus_effects(payload: serde_json::Value) -> super::CommandResult {
    let data: SetBusEffectsPayload = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid set_bus_effects payload: {}", e))?;

    finite("effect parameter", data.effects.iter().flat_map(|e| e.params.values().copied()))?;

    let update = AudioBusEffectsUpdate {
        bus_name: data.bus_name.clone(),
        effects: data.effects,
    };

    if queue_audio_bus_change_from_bridge(AudioBusChange::Effects(update)) {
        tracing::info!("Queued audio bus effects update: {}", data.bus_name);
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

// ---------------------------------------------------------------------------
// Reverb zone handlers
// ---------------------------------------------------------------------------

/// Payload for set_reverb_zone command.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SetReverbZonePayload {
    entity_id: String,
    #[serde(flatten)]
    reverb_data: crate::core::reverb_zone::ReverbZoneData,
}

/// Handle set_reverb_zone command.
fn handle_set_reverb_zone(payload: serde_json::Value) -> super::CommandResult {
    let data: SetReverbZonePayload = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid set_reverb_zone payload: {}", e))?;

    let command = ReverbZoneCommand::Set {
        entity_id: data.entity_id.clone(),
        data: data.reverb_data,
    };

    if queue_reverb_zone_command_from_bridge(command) {
        tracing::info!("Queued reverb zone update for entity: {}", data.entity_id);
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Handle toggle_reverb_zone command.
fn handle_toggle_reverb_zone(payload: serde_json::Value) -> super::CommandResult {
    let entity_id = payload.get("entityId")
        .and_then(|v| v.as_str())
        .ok_or("Missing entityId")?
        .to_string();
    let enabled = payload.get("enabled")
        .and_then(|v| v.as_bool())
        .ok_or("Missing enabled")?;

    let command = ReverbZoneCommand::Toggle {
        entity_id: entity_id.clone(),
        enabled,
    };

    if queue_reverb_zone_command_from_bridge(command) {
        tracing::info!("Queued reverb zone toggle for entity: {}", entity_id);
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

/// Handle remove_reverb_zone command.
fn handle_remove_reverb_zone(payload: serde_json::Value) -> super::CommandResult {
    let entity_id = payload.get("entityId")
        .and_then(|v| v.as_str())
        .ok_or("Missing entityId")?
        .to_string();

    let command = ReverbZoneCommand::Remove {
        entity_id: entity_id.clone(),
    };

    if queue_reverb_zone_command_from_bridge(command) {
        tracing::info!("Queued reverb zone removal for entity: {}", entity_id);
        Ok(())
    } else {
        Err("PendingCommands resource not initialized".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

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
        let _guard = PendingGuard;
        let result = dispatch(command, &payload).expect("known audio command");
        assert!(result.is_ok(), "audio command failed: {:?}", result);
        pending
    }

    #[test]
    fn set_audio_takes_the_edit_of_a_sound_along() {
        let clip = json!({ "sourceAssetId": "beep", "trimEndSec": 0.5 });
        let pending = run_with_queue("set_audio", json!({ "entityId": "speaker", "clip": clip }));
        assert_eq!(pending.audio_updates[0].clip, Some(clip));
    }

    #[test]
    fn mixer_commands_keep_their_order() {
        let mut pending = crate::core::pending::PendingCommands::default();
        crate::core::pending::register_pending_commands(&mut pending as *mut _);
        let _guard = PendingGuard;
        let mut mixer = crate::core::audio::AudioBusConfig::default();
        // The payloads the editor sends (web/src/stores/slices/audioSlice.ts).
        for (command, payload) in [
            ("delete_audio_bus", json!({ "busName": "voice" })),
            ("create_audio_bus", json!({ "name": "voice", "volume": 0.25 })),
            ("set_bus_effects", json!({ "busName": "voice", "effects": [
                { "effectType": "reverb", "params": { "wet": 0.5 }, "enabled": true },
            ] })),
            ("update_audio_bus", json!({ "busName": "voice", "muted": true })),
        ] {
            assert_eq!(dispatch(command, &payload), Some(Ok(())), "{command}");
        }
        for change in std::mem::take(&mut pending.audio_bus_changes) {
            mixer.apply(change);
        }
        let voice = mixer.buses.last().unwrap();
        assert_eq!((voice.name.as_str(), voice.volume, voice.muted), ("voice", 0.25, true));
        assert_eq!(voice.effects[0].effect_type, "reverb");
        assert_eq!(mixer.buses.len(), 5);
    }

    /// The load runs before the mixer changes: see `an_export_runs_before_the_mode_change`
    /// in `schedule_smoke.rs`. What is still queued then must be for the new scene.
    #[test]
    fn a_mixer_change_belongs_to_the_scene_that_was_open_when_it_was_sent() {
        let scene = crate::core::scene_file::test_scene_json();
        for (command, payload) in [("load_scene", json!({ "json": scene })), ("new_scene", json!({}))] {
            let mut pending = crate::core::pending::PendingCommands::default();
            crate::core::pending::register_pending_commands(&mut pending as *mut _);
            let _guard = PendingGuard;
            let send = |command: &str, payload| assert_eq!(super::super::dispatch(command, payload), Ok(()), "{command}");
            send("update_audio_bus", json!({ "busName": "music", "volume": 0.1 }));
            send(command, payload);
            send("update_audio_bus", json!({ "busName": "sfx", "volume": 0.2 }));
            let changed: Vec<_> = pending.audio_bus_changes.iter().map(|change| match change {
                AudioBusChange::Update(update) => update.bus_name.as_str(),
                other => panic!("unexpected {other:?}"),
            }).collect();
            assert_eq!(changed, ["sfx"], "{command}");
        }
    }

    #[test]
    fn a_mixer_value_that_json_cannot_hold_is_refused() {
        // 1e300 is a JSON number, and infinity as an f32.
        for (command, payload) in [
            ("update_audio_bus", json!({ "busName": "sfx", "volume": 1e300 })),
            ("create_audio_bus", json!({ "name": "new", "volume": 1e300 })),
            ("set_bus_effects", json!({ "busName": "sfx", "effects": [
                { "effectType": "delay", "params": { "time": 1e300 }, "enabled": true },
            ] })),
        ] {
            let error = dispatch(command, &payload).unwrap().unwrap_err();
            assert!(error.contains("must be a number"), "{command}: {error}");
        }
    }

    #[test]
    fn play_audio_queues_transient_volume_and_pitch() {
        let pending = run_with_queue(
            "play_audio",
            json!({"entityId": "music", "volume": 0.4, "pitch": 1.5}),
        );

        assert_eq!(pending.audio_playback.len(), 1);
        let playback = &pending.audio_playback[0];
        assert_eq!(playback.entity_id, "music");
        assert_eq!(playback.action, "play");
        assert_eq!(playback.volume, Some(0.4));
        assert_eq!(playback.pitch, Some(1.5));
    }

    #[test]
    fn play_audio_leaves_absent_overrides_unset() {
        let pending = run_with_queue("play_audio", json!({"entityId": "music"}));
        let playback = &pending.audio_playback[0];

        assert_eq!(playback.volume, None);
        assert_eq!(playback.pitch, None);
    }
}
