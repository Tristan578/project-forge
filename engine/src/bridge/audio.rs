//! Audio and reverb zone systems for the bridge layer.

use bevy::prelude::*;
use crate::core::{
    entity_id::EntityId,
    audio::{AudioData, AudioEnabled, AudioBusConfig},
    reverb_zone::{
        plan_reverb_zone_write, resolve_reverb_zone_commands, ReverbZoneCommand, ReverbZoneData,
        ReverbZoneEnabled, ReverbZoneEvent, ReverbZoneResync,
    },
    pending_commands::PendingCommands,
    sound_places::SoundPlaces,
    history::{HistoryStack, UndoableAction},
};
// Editor-only: consumed solely by the selection-emit systems below, which
// already carry `#[cfg(not(feature = "runtime"))]`.
#[cfg(not(feature = "runtime"))]
use crate::core::selection::{Selection, SelectionReported};
use super::events;

// ---------------------------------------------------------------------------
// Audio systems
// ---------------------------------------------------------------------------

/// System that applies pending audio updates (always-active).
pub(super) fn apply_audio_updates(
    mut pending: ResMut<PendingCommands>,
    mut commands: Commands,
    query: Query<(Entity, &EntityId, Option<&AudioData>, Has<AudioEnabled>)>,
    mut history: ResMut<HistoryStack>,
) {
    // Commands are deferred: later updates in this batch must record the
    // preceding update, not the same pre-frame audio and enablement.
    let mut changed: std::collections::HashMap<Entity, AudioData> = Default::default();
    for update in pending.audio_updates.drain(..) {
        for (entity, entity_id, current_audio, enabled) in query.iter() {
            if entity_id.0 == update.entity_id {
                let (old_audio, old_enabled) = match changed.get(&entity) {
                    Some(previous) => (Some(previous.clone()), true),
                    None => (current_audio.cloned(), enabled),
                };

                // Merge partial update with existing data or defaults
                let base = old_audio.clone().unwrap_or_default();
                let new_audio = AudioData {
                    asset_id: update.asset_id.or(base.asset_id),
                    volume: update.volume.unwrap_or(base.volume),
                    pitch: update.pitch.unwrap_or(base.pitch),
                    loop_audio: update.loop_audio.unwrap_or(base.loop_audio),
                    spatial: update.spatial.unwrap_or(base.spatial),
                    max_distance: update.max_distance.unwrap_or(base.max_distance),
                    ref_distance: update.ref_distance.unwrap_or(base.ref_distance),
                    rolloff_factor: update.rolloff_factor.unwrap_or(base.rolloff_factor),
                    autoplay: update.autoplay.unwrap_or(base.autoplay),
                    bus: update.bus.unwrap_or(base.bus),
                };

                // Insert or update audio components
                commands.entity(entity)
                    .insert(new_audio.clone())
                    .insert(AudioEnabled);

                // Record for undo
                history.push(UndoableAction::AudioChange {
                    entity_id: update.entity_id.clone(),
                    old_audio,
                    new_audio: Some(new_audio.clone()),
                    old_enabled,
                    new_enabled: true,
                });

                // Emit change event
                events::emit_audio_changed(&update.entity_id, Some(&new_audio));
                changed.insert(entity, new_audio);
                break;
            }
        }
    }
}

/// System that applies pending audio removals (always-active).
pub(super) fn apply_audio_removals(
    mut pending: ResMut<PendingCommands>,
    mut commands: Commands,
    query: Query<(Entity, &EntityId, Option<&AudioData>, Has<AudioEnabled>)>,
    mut history: ResMut<HistoryStack>,
) {
    let mut removed: std::collections::HashSet<Entity> = Default::default();
    for removal in pending.audio_removals.drain(..) {
        for (entity, entity_id, current_audio, enabled) in query.iter() {
            if entity_id.0 == removal.entity_id {
                // A second removal in the same batch follows an empty state,
                // even though the first command has not yet been applied.
                let (old_audio, old_enabled) = if removed.insert(entity) {
                    (current_audio.cloned(), enabled)
                } else {
                    (None, false)
                };

                // Remove audio components
                commands.entity(entity)
                    .remove::<AudioData>()
                    .remove::<AudioEnabled>();

                // Record for undo
                history.push(UndoableAction::AudioChange {
                    entity_id: removal.entity_id.clone(),
                    old_audio,
                    new_audio: None,
                    old_enabled,
                    new_enabled: false,
                });

                // Emit change event
                events::emit_audio_changed(&removal.entity_id, None);
                break;
            }
        }
    }
}

/// System that applies pending audio playback actions (always-active).
pub(super) fn apply_audio_playback(
    mut pending: ResMut<PendingCommands>,
) {
    for playback in pending.audio_playback.drain(..) {
        // Emit playback event to JS (Web Audio API handles actual playback)
        events::emit_audio_playback(
            &playback.entity_id,
            &playback.action,
            playback.volume,
            playback.pitch,
        );
    }
}

/// Tell the browser where the sounds are. Always-active, like the playback above. A published
/// or exported game has no sound yet and ignores it.
pub(super) fn report_sound_places(In(places): In<Option<SoundPlaces>>) {
    if let Some(places) = places {
        events::emit_event("SOUND_PLACES", &places);
    }
}

/// System that applies pending changes of the audio mixer, in their order
/// (always-active: scripts can change it too).
///
/// The answer goes out also when a change did nothing. The editor shows a change
/// before the engine has applied it, and this is what corrects it.
pub(super) fn apply_audio_bus_changes(
    mut pending: ResMut<PendingCommands>,
    mut bus_config: ResMut<AudioBusConfig>,
) {
    if pending.audio_bus_changes.is_empty() {
        return;
    }
    for change in pending.audio_bus_changes.drain(..) {
        bus_config.apply(change);
    }
    events::emit_audio_buses_changed(&bus_config);
}

/// Emit audio changed events on selection changes and audio data changes.
///
/// This covers ONLY the selected-entity path, and deliberately still does. The
/// two cases it cannot see — an undo/redo of a NON-selected entity, and a
/// component REMOVAL (`Changed<T>` cannot fire for a component that no longer
/// exists, and there is no `RemovedComponents` watcher in `bridge/`) — are
/// covered by `bridge::component_resync::apply_component_resyncs`, which the
/// history arms feed through `core::component_resync::ComponentResync` (#9290).
#[cfg(not(feature = "runtime"))]
pub(super) fn emit_audio_on_selection(
    selection: Res<Selection>,
    query: Query<(&EntityId, &AudioData), Changed<AudioData>>,
    selection_query: Query<(&EntityId, Option<&AudioData>)>,
    mut selection_events: MessageReader<SelectionReported>,
) {
    // Emit on selection change
    for _event in selection_events.read() {
        if let Some(primary) = selection.primary {
            if let Ok((entity_id, audio_data)) = selection_query.get(primary) {
                events::emit_audio_changed(&entity_id.0, audio_data);
            }
        }
    }

    // Emit when audio data changes on selected entity
    if let Some(primary) = selection.primary {
        if let Ok((entity_id, audio_data)) = query.get(primary) {
            events::emit_audio_changed(&entity_id.0, Some(audio_data));
        }
    }
}

// ---------------------------------------------------------------------------
// Reverb Zone systems
// ---------------------------------------------------------------------------

/// System that applies every pending reverb-zone command (always-active).
///
/// One system, not three. `set_reverb_zone`, `toggle_reverb_zone` and
/// `remove_reverb_zone` all write the same two components — `ReverbZoneData` and
/// the `ReverbZoneEnabled` marker — and `Commands` are *deferred*, so separate
/// systems cannot see each other's writes within a frame. As two unordered
/// systems this was a coin flip: the toggle's "insert default data if missing"
/// branch still read `None` after an update had queued the real config, so
/// enabling a zone in the same frame you authored it could overwrite it with
/// `ReverbZoneData::default()`.
///
/// Folding the frame's commands into one intent per entity
/// (`resolve_reverb_zone_commands`) and then deciding the writes against the
/// entity's *current* state (`plan_reverb_zone_write`) makes that
/// unrepresentable, and delivers exactly one event per entity per frame by
/// construction. Both of those functions live in `core/` and are unit-tested
/// natively — this system is a thin applicator, which is the only shape testable
/// at all given the bridge is `wasm32`-only.
///
/// It also drains `reverb_zone_resyncs`, the queue the undo and redo arms push to.
/// Those arms live in `core/entity_factory.rs` and cannot emit, and the only other
/// emitter (`emit_reverb_zone_on_selection`) needs `selection.primary` AND
/// `Changed<ReverbZoneData>` — so it reaches neither a non-selected entity nor a
/// component *removal*, and the browser's mirror silently kept a zone the engine
/// had dropped. A resync applies nothing and records no history: the ECS write
/// already happened in the arm, this only re-reports it.
pub(super) fn apply_reverb_zone_commands(
    mut pending: ResMut<PendingCommands>,
    mut commands: Commands,
    query: Query<(Entity, &EntityId, Option<&ReverbZoneData>, Option<&ReverbZoneEnabled>)>,
    mut history: ResMut<HistoryStack>,
) {
    // Collected rather than passed as lazy iterators: both queues live on the
    // same `PendingCommands`, so they cannot be borrowed mutably at once.
    let queued: Vec<ReverbZoneCommand> = pending.reverb_zone_commands.drain(..).collect();
    let resyncs: Vec<ReverbZoneResync> = pending.reverb_zone_resyncs.drain(..).collect();

    if queued.is_empty() && resyncs.is_empty() {
        return;
    }

    let resolved = resolve_reverb_zone_commands(queued);
    // A command and a resync for the same entity in one frame is not producible
    // from the UI (it needs an undo and an authoring action in the same frame),
    // but if it ever happens the command wins: it involves an actual ECS write,
    // while the resync only re-reports one that already landed.
    let commanded: Vec<String> = resolved.iter().map(|(id, _)| id.clone()).collect();

    for (entity_id, intent) in resolved {
        for (entity, eid, current_data, current_enabled) in query.iter() {
            if eid.0 != entity_id {
                continue;
            }

            let write = plan_reverb_zone_write(&intent, current_data, current_enabled.is_some());

            if let Some(data) = write.insert_data {
                commands.entity(entity).insert(data);
            }
            if write.remove_data {
                commands.entity(entity).remove::<ReverbZoneData>();
            }
            match write.set_enabled {
                Some(true) => {
                    commands.entity(entity).insert(ReverbZoneEnabled);
                }
                Some(false) => {
                    commands.entity(entity).remove::<ReverbZoneEnabled>();
                }
                None => {}
            }

            if let Some(h) = write.history {
                history.push(UndoableAction::ReverbZoneChange {
                    entity_id: entity_id.clone(),
                    old_reverb: h.old_data,
                    new_reverb: h.new_data,
                    old_enabled: h.old_enabled,
                    new_enabled: h.new_enabled,
                });
            }

            match write.event {
                Some(ReverbZoneEvent::Changed { data, enabled }) => {
                    events::emit_reverb_zone_changed(&entity_id, &data, enabled);
                }
                Some(ReverbZoneEvent::Removed) => {
                    events::emit_reverb_zone_removed(&entity_id);
                }
                None => {}
            }

            break;
        }
    }

    for resync in resyncs {
        if commanded.iter().any(|id| *id == resync.entity_id) {
            continue;
        }
        // The state comes off the resync, never re-read from the ECS: the undo
        // arm and this system are separate systems in the same unordered tuple
        // and both write through a deferred `Commands`, so a re-query here can
        // still observe pre-undo values.
        match resync.event() {
            ReverbZoneEvent::Changed { data, enabled } => {
                events::emit_reverb_zone_changed(&resync.entity_id, &data, enabled);
            }
            ReverbZoneEvent::Removed => {
                events::emit_reverb_zone_removed(&resync.entity_id);
            }
        }
    }
}

/// Editor-only: emit reverb zone data when entity is selected.
#[cfg(not(feature = "runtime"))]
pub(super) fn emit_reverb_zone_on_selection(
    selection: Res<Selection>,
    query: Query<(&EntityId, &ReverbZoneData), Changed<ReverbZoneData>>,
    selection_query: Query<(&EntityId, Option<&ReverbZoneData>, Option<&ReverbZoneEnabled>)>,
    mut selection_events: MessageReader<SelectionReported>,
) {
    // Emit on selection change
    for _event in selection_events.read() {
        if let Some(primary) = selection.primary {
            if let Ok((entity_id, reverb_zone_data, rz_enabled)) = selection_query.get(primary) {
                if let Some(data) = reverb_zone_data {
                    events::emit_reverb_zone_changed(&entity_id.0, data, rz_enabled.is_some());
                }
            }
        }
    }

    // Emit when reverb zone data changes on selected entity
    if let Some(primary) = selection.primary {
        if let Ok((entity_id, reverb_zone_data)) = query.get(primary) {
            // Check if enabled
            if let Ok((_, _, rz_enabled)) = selection_query.get(primary) {
                events::emit_reverb_zone_changed(&entity_id.0, reverb_zone_data, rz_enabled.is_some());
            }
        }
    }
}
