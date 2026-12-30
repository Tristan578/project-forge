//! Game component bridge — applies game components, camera configs, and camera shake to ECS.

use bevy::prelude::*;
use crate::core::{
    entity_id::EntityId,
    game_components::GameComponentRuntime,
};
use crate::bridge::events;

use crate::core::{
    pending_commands::{PendingCommands, QueryRequest},
    game_camera::{GameCameraData, ActiveGameCamera},
    game_components::GameComponents,
};
#[cfg(not(feature = "runtime"))]
use crate::core::game_components;
#[cfg(not(feature = "runtime"))]
use crate::bridge::{Selection, SelectionChangedEvent};
use crate::core::character_controller::{
    CharacterControllerDiagnostics, CharacterMotionState, DiagnosticsMirror, GroundedMirror,
};
use std::collections::HashMap;

// ---- Game Component Apply Systems ----

/// System that adds, changes and removes game components, in the order that was sent.
#[cfg(not(feature = "runtime"))]
pub(super) fn apply_game_component_changes(world: &mut World) {
    for (entity_id, components) in game_components::apply_game_component_changes(world) {
        events::emit_game_component_changed(&entity_id, &components.components);
    }
}

pub(super) fn process_game_component_queries(
    mut pending: ResMut<PendingCommands>,
    gc_query: Query<(&EntityId, Option<&GameComponents>)>,
) {
    let requests = pending.take_queries(|r| matches!(r, QueryRequest::GameComponentState { .. }));

    for request in requests {
        if let QueryRequest::GameComponentState { entity_id } = request {
            let components = gc_query.iter()
                .find(|(eid, _)| eid.0 == entity_id)
                .and_then(|(_, gc)| gc.map(|gc| &gc.components))
                .cloned()
                .unwrap_or_default();

            let data = serde_json::json!({
                "entityId": entity_id,
                "components": components,
            });
            events::emit_event("QUERY_GAME_COMPONENTS", &data);
        }
    }
}

// ---- Game Camera Apply Systems ----

pub(super) fn apply_camera_shake_requests(
    mut pending: ResMut<PendingCommands>,
    mut camera_query: Query<&mut GameCameraData, With<ActiveGameCamera>>,
) {
    let requests: Vec<_> = pending.camera_shake_requests.drain(..).collect();
    for request in requests {
        if let Ok(mut camera_data) = camera_query.single_mut() {
            camera_data.shake_intensity = request.intensity;
            camera_data.shake_duration = request.duration;
            camera_data.shake_timer = request.duration;
        }
    }
}

pub(super) fn process_game_camera_queries(
    mut pending: ResMut<PendingCommands>,
    camera_query: Query<(&EntityId, Option<&GameCameraData>, Option<&ActiveGameCamera>)>,
) {
    let requests = pending.take_queries(|r| matches!(r, QueryRequest::GameCameraState { .. }));

    for request in requests {
        if let QueryRequest::GameCameraState { entity_id } = request {
            if let Some((_, cam_data, active)) = camera_query.iter().find(|(eid, _, _)| eid.0 == entity_id) {
                // Answer in the same flat wire form `set_game_camera` accepts. Serializing
                // `GameCameraData` directly emits the externally-tagged `{"ThirdPersonFollow": {...}}`
                // mode object plus snake_case `target_entity`, neither of which any JS consumer reads.
                let mut game_camera_data = serde_json::json!({});
                if let Some(cam) = cam_data {
                    game_camera_data = cam.mode.to_flat();
                    if let Some(obj) = game_camera_data.as_object_mut() {
                        obj.insert(
                            "targetEntity".to_string(),
                            serde_json::to_value(&cam.target_entity).unwrap_or(serde_json::Value::Null),
                        );
                    }
                }
                let data = serde_json::json!({
                    "entityId": entity_id,
                    "gameCameraData": if cam_data.is_some() { game_camera_data } else { serde_json::Value::Null },
                    "isActive": active.is_some(),
                });
                events::emit_event("QUERY_GAME_CAMERA", &data);
            }
        }
    }
}

/// Drain per-frame game events (`game_win`, `collectible_collected`, `entity_death`,
/// `dialogue_trigger`, …) accumulated by the core game-component systems and emit each
/// to JS as a `GAME_EVENT`.
///
/// `GameComponentRuntime` only exists from Play until Stop (a pause keeps it), so its
/// presence IS the play gate — no `EngineMode` read is needed, matching the other
/// game-component systems.
///
/// Without this drain the runtime's `pending_events` Vec is never consumed: the win
/// event never reaches scripts/UI AND the Vec grows unbounded for the whole play
/// session. Not gated by the `runtime` feature — exported games need win events too.
pub(super) fn emit_game_events_system(
    runtime: Option<ResMut<GameComponentRuntime>>,
) {
    let Some(mut runtime) = runtime else {
        return;
    };
    // `take_pending_events` empties the queue (native-tested in core); an empty
    // queue is a cheap no-op here. GameEvent serializes camelCase:
    // { eventName, sourceEntityId, targetEntityId }.
    for event in runtime.take_pending_events() {
        events::emit_event("GAME_EVENT", &event);
    }
}


/// Mirror each character's ground contact to JS.
///
/// Rapier decides ground contact inside its character sweep and nothing on the
/// JS side can see it: the play-tick wire carries transforms, not contact
/// state. Without this a script cannot tell a jump from a fall, so
/// `forge.physics.isGrounded()` had no 3D answer at all (PF-1214).
///
/// Reads [`CharacterMotionState`], NOT Rapier's raw
/// `KinematicCharacterControllerOutput`, and the distinction is behavioural.
/// Rapier writes its output in `PostUpdate`, so on the Update frame that
/// consumes a jump the raw output still carries the PREVIOUS frame's
/// `grounded == true` — a script polling `isGrounded()` right after takeoff
/// would be told the character is still standing on the floor.
/// `step_character` clears the flag on a successful jump, so the motion state
/// is the jump-corrected value and the one a script should see. It is also the
/// exact value the jump gating itself used, so script and engine cannot
/// disagree about whether a character was airborne.
///
/// Ordered after `system_character_controller`, which owns that write: without
/// an explicit edge the two systems conflict on `CharacterMotionState` and the
/// resolution — this frame's value or last frame's — is unspecified.
///
/// Only CHANGES go out — one event per character per frame for a whole play
/// session is not a wire, it is a leak.
///
/// The whole state machine — the previous-frame map, the diff, and the reset
/// that makes a stopped-then-restarted game re-emit rather than silently agree
/// with a stale mirror — lives in [`GroundedMirror`] in `core/`, where it is
/// natively testable. The bridge is a thin wrapper around it: it collects the
/// query into a map, hands it over, and emits whatever comes back. Presence of
/// the runtime IS the play gate, matching every other game-component system.
///
/// Not gated by the `runtime` feature: an exported game runs the same scripts.
pub(super) fn emit_character_grounded_system(
    runtime: Option<Res<GameComponentRuntime>>,
    characters: Query<(&EntityId, &CharacterMotionState)>,
    mut mirror: Local<GroundedMirror>,
) {
    let current: HashMap<String, bool> = characters
        .iter()
        .map(|(eid, state)| (eid.0.clone(), state.grounded))
        .collect();

    for (entity_id, grounded) in mirror.observe(runtime.is_some(), current) {
        events::emit_character_grounded(&entity_id, grounded);
    }
}

/// Warn the creator about characters the controller had to skip.
///
/// `manage_character_controller_lifecycle` cannot attach a kinematic controller
/// to a character with no collider, so it records those entities instead of
/// dropping them silently. Before this the list was written and read by
/// nothing: the creator pressed Play, the player did not move, and the engine
/// knew exactly why but never said so (PF-1214, finding #2).
///
/// Emitted on CHANGE only, including the change to an empty list — that is how
/// the UI learns a previously-skipped character has been fixed and the warning
/// can be dismissed. [`DiagnosticsMirror`] owns that state machine in `core/`
/// so it can be tested natively; leaving Play resets it, so a restarted game
/// re-reports rather than staying quiet about a problem that is still there.
pub(super) fn emit_character_controller_diagnostics_system(
    diagnostics: Option<Res<CharacterControllerDiagnostics>>,
    mut mirror: Local<DiagnosticsMirror>,
) {
    let skipped: &[String] = diagnostics
        .as_ref()
        .map_or(&[], |d| d.skipped_without_collider.as_slice());

    if let Some(changed) = mirror.observe(diagnostics.is_some(), skipped) {
        events::emit_character_controller_diagnostics(&changed);
    }
}

/// Emit game camera data when selection changes.
#[cfg(not(feature = "runtime"))]
pub(super) fn emit_game_camera_on_selection(
    selection: Res<Selection>,
    camera_query: Query<(&EntityId, Option<&GameCameraData>, Option<&ActiveGameCamera>)>,
    mut selection_events: MessageReader<SelectionChangedEvent>,
) {
    for _event in selection_events.read() {
        if let Some(primary) = selection.primary {
            if let Ok((eid, cam_data, active)) = camera_query.get(primary) {
                if let Some(data) = cam_data {
                    events::emit_game_camera_changed(&eid.0, &data.mode, &data.target_entity);
                }
                if active.is_some() {
                    events::emit_active_game_camera_changed(Some(&eid.0));
                }
            }
        }
    }
}
