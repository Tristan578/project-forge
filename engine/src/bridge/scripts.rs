//! Script bridge — stores script metadata on ECS entities and handles play-tick input dispatch.
//! Actual script execution happens in the JS Web Worker sandbox, not in Rust.

use bevy::prelude::*;
use std::collections::HashMap;
use crate::core::{
    entity_id::{EntityId, EntityName},
    history::{HistoryStack, UndoableAction},
    input::{InputMap, InputState},
    pending_commands::{EntityType, PendingCommands},
    scripting::ScriptData,
    engine_mode::EngineMode,
};
use crate::bridge::events;
// Editor-only: consumed solely by the selection-emit systems below, which
// already carry `#[cfg(not(feature = "runtime"))]`.
// `events` stays ungated — `emit_play_tick_system` is always-active.
#[cfg(not(feature = "runtime"))]
use crate::bridge::{Selection, SelectionChangedEvent};

use crate::core::play_tick_delta::{CachedEntityState, PlayTickDeltaCache};

/// Resource that holds the previous emitted play-tick frame.
///
/// A newtype over the `std`-only `PlayTickDeltaCache`, so the diff and the
/// clear-on-transition rule live in `core/play_tick_delta.rs` where native
/// tests run; this is only the Bevy `Resource` wrapper. Emptied on every frame
/// outside Play by `emit_play_tick_system`, AND by
/// `core_systems::apply_mode_change_requests` on every accepted transition out
/// of Play — the module doc of `core/play_tick_delta.rs` says why the second
/// clear exists (#10375).
#[derive(Resource, Default)]
pub(crate) struct PlayTickCache(pub PlayTickDeltaCache);

impl std::ops::Deref for PlayTickCache {
    type Target = PlayTickDeltaCache;
    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

impl std::ops::DerefMut for PlayTickCache {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.0
    }
}

/// System that applies pending input binding updates (works in all modes).
pub(super) fn apply_input_binding_updates(
    mut pending: ResMut<PendingCommands>,
    mut input_map: ResMut<InputMap>,
) {
    let mut changed = false;

    // A PRESET ADDS BINDINGS. IT DOES NOT REPLACE A CREATOR'S VOCABULARY.
    //
    // This was `*input_map = request.preset.default_bindings()` — choosing a
    // starting point destroyed every action the project had, including the
    // working defaults a new scene now begins with and any action the creator
    // had authored themselves. That is what made "pick a genre" the whole
    // input model rather than a convenience: a template declaring
    // `inputPreset: 'platformer'` ended up with exactly five actions and no
    // `move_left` at all, which is why nothing responded to the left key.
    //
    // Merged, with the preset's own definitions winning where the names
    // collide, so applying one is additive and never silently discards work.
    // Clearing bindings is `remove_input_binding` — an explicit act, on a named
    // action, rather than a side effect of picking a starting point.
    for request in pending.input_preset_requests.drain(..) {
        // Scoped by player slot: applying a preset to player 2 merges into player
        // 2 alone, and marks only that slot's provenance. `apply_preset` keeps
        // the additive semantics — the preset's own definitions win on name
        // collisions and nothing already in the slot is discarded.
        input_map.apply_preset(request.player, request.preset);
        changed = true;
        tracing::info!("Merged input preset {:?} into player {}", request.preset, request.player);
    }

    // Process individual binding updates (per player slot)
    for update in pending.input_binding_updates.drain(..) {
        let name = update.action_def.name.clone();
        input_map.set_binding(update.player, update.action_def);
        changed = true;
        tracing::info!("Updated input binding {} for player {}", name, update.player);
    }

    // Process binding removals (per player slot)
    for removal in pending.input_binding_removals.drain(..) {
        if input_map.remove_binding(removal.player, &removal.action_name) {
            changed = true;
            tracing::info!("Removed input binding {} for player {}", removal.action_name, removal.player);
        }
    }

    if changed {
        events::emit_input_bindings_changed(&input_map);
    }
}

/// System that emits entity states every frame during Play mode for the script runtime.
///
/// Uses delta compression: only entities whose state changed since the previous frame
/// (plus newly added and removed entities) are included in the event payload. This
/// reduces JS deserialization work proportionally to scene size.
pub(super) fn emit_play_tick_system(
    mode: Res<EngineMode>,
    query: Query<(&EntityId, &Transform, &EntityName, Option<&EntityType>, Option<&bevy_rapier3d::prelude::Velocity>)>,
    input_state: Res<InputState>,
    mut cache: ResMut<PlayTickCache>,
) {
    if !matches!(*mode, EngineMode::Play) {
        // Clear cache when not in Play mode so next entry emits a full frame.
        // Not the only clear: a leave-and-return applied in ONE update never
        // runs this system outside Play, so `apply_mode_change_requests`
        // clears on the transition itself (`core/play_tick_delta.rs`).
        if !cache.is_empty() {
            cache.clear();
        }
        return;
    }

    // Build current frame state
    let current_frame: HashMap<String, CachedEntityState> = query.iter()
        .map(|(eid, transform, ename, etype, velocity)| {
            let pos = transform.translation;
            let rot = transform.rotation.to_euler(bevy::math::EulerRot::XYZ);
            let scale = transform.scale;
            let type_str = etype.map(|t| format!("{:?}", t).to_lowercase()).unwrap_or_else(|| "unknown".to_string());
            let collider_r = scale.x.max(scale.y).max(scale.z) * 0.5;
            (eid.0.clone(), CachedEntityState {
                position: [pos.x, pos.y, pos.z],
                rotation: [rot.0, rot.1, rot.2],
                scale: [scale.x, scale.y, scale.z],
                name: ename.0.clone(),
                entity_type: type_str,
                collider_radius: collider_r,
                velocity: velocity.map(|v| v.linear.to_array()),
                angular_velocity: velocity.map(|v| v.angular.to_array()),
            })
        })
        .collect();

    // Diff against the previous emitted frame and adopt this one. The diff
    // itself lives in `core/play_tick_delta.rs`, where it is tested natively.
    let delta = cache.advance(current_frame);

    // Always emit (script runtime needs input state every frame even if no entity changed)
    events::emit_play_tick_delta(&delta.changed, &delta.removed, &input_state);
}

/// System that applies pending script updates (always-active).
pub(super) fn apply_script_updates(
    mut pending: ResMut<PendingCommands>,
    mut commands: Commands,
    query: Query<(Entity, &EntityId, Option<&ScriptData>)>,
    mut history: ResMut<HistoryStack>,
) {
    for update in pending.script_updates.drain(..) {
        for (entity, entity_id, current_script) in query.iter() {
            if entity_id.0 == update.entity_id {
                let old_script = current_script.cloned();
                let new_script = ScriptData {
                    source: update.source.clone(),
                    enabled: update.enabled,
                    template: update.template.clone(),
                };

                // Insert or update script component
                commands.entity(entity).insert(new_script.clone());

                // Record for undo
                history.push(UndoableAction::ScriptChange {
                    entity_id: update.entity_id.clone(),
                    old_script,
                    new_script: Some(new_script.clone()),
                });

                // Emit change event
                events::emit_script_changed(&update.entity_id, Some(&new_script));
                break;
            }
        }
    }
}

/// System that applies pending script removals (always-active).
pub(super) fn apply_script_removals(
    mut pending: ResMut<PendingCommands>,
    mut commands: Commands,
    query: Query<(Entity, &EntityId, Option<&ScriptData>)>,
    mut history: ResMut<HistoryStack>,
) {
    for removal in pending.script_removals.drain(..) {
        for (entity, entity_id, current_script) in query.iter() {
            if entity_id.0 == removal.entity_id {
                let old_script = current_script.cloned();

                // Remove script component
                commands.entity(entity).remove::<ScriptData>();

                // Record for undo
                history.push(UndoableAction::ScriptChange {
                    entity_id: removal.entity_id.clone(),
                    old_script,
                    new_script: None,
                });

                // Emit change event
                events::emit_script_changed(&removal.entity_id, None);
                break;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_state(x: f32) -> CachedEntityState {
        CachedEntityState {
            position: [x, 0.0, 0.0],
            rotation: [0.0, 0.0, 0.0],
            scale: [1.0, 1.0, 1.0],
            name: "Cube".to_string(),
            entity_type: "cube".to_string(),
            collider_radius: 0.5,
            velocity: None,
            angular_velocity: None,
        }
    }

    // === PlayTickCache struct tests (PF-623) ===

    #[test]
    fn play_tick_cache_starts_empty() {
        let cache = PlayTickCache::default();
        assert!(cache.states.is_empty());
    }

    #[test]
    fn cached_entity_state_equality_detects_position_change() {
        let a = make_state(0.0);
        let b = make_state(1.0);
        assert_ne!(a, b);
    }

    #[test]
    fn cached_entity_state_equality_same_state_is_equal() {
        let a = make_state(5.0);
        let b = make_state(5.0);
        assert_eq!(a, b);
    }

    #[test]
    fn play_tick_cache_stores_and_retrieves_state() {
        let mut cache = PlayTickCache::default();
        cache.states.insert("entity-1".to_string(), make_state(3.0));
        let retrieved = cache.states.get("entity-1").unwrap();
        assert_eq!(retrieved.position[0], 3.0);
    }

    #[test]
    fn play_tick_cache_clear_removes_all_entries() {
        let mut cache = PlayTickCache::default();
        cache.states.insert("entity-1".to_string(), make_state(0.0));
        cache.states.insert("entity-2".to_string(), make_state(1.0));
        cache.states.clear();
        assert!(cache.states.is_empty());
    }

    #[test]
    fn delta_detection_identifies_new_entity() {
        let cache_states: HashMap<String, CachedEntityState> = HashMap::new();
        let current = HashMap::from([("entity-1".to_string(), make_state(0.0))]);
        // entity-1 is in current but not cache → should be emitted as changed
        let changed: Vec<_> = current.iter()
            .filter(|(id, state)| cache_states.get(id.as_str()).map_or(true, |prev| prev != *state))
            .collect();
        assert_eq!(changed.len(), 1);
        assert_eq!(changed[0].0, "entity-1");
    }

    #[test]
    fn delta_detection_identifies_removed_entity() {
        let mut cache_states: HashMap<String, CachedEntityState> = HashMap::new();
        cache_states.insert("entity-old".to_string(), make_state(0.0));
        let current: HashMap<String, CachedEntityState> = HashMap::new();
        // entity-old is in cache but not current → removed
        let removed: Vec<_> = cache_states.keys()
            .filter(|id| !current.contains_key(id.as_str()))
            .collect();
        assert_eq!(removed.len(), 1);
        assert_eq!(removed[0], "entity-old");
    }

    #[test]
    fn delta_detection_skips_unchanged_entity() {
        let state = make_state(2.5);
        let mut cache_states: HashMap<String, CachedEntityState> = HashMap::new();
        cache_states.insert("entity-1".to_string(), state.clone());
        let current = HashMap::from([("entity-1".to_string(), state)]);
        let changed: Vec<_> = current.iter()
            .filter(|(id, st)| cache_states.get(id.as_str()).map_or(true, |prev| prev != *st))
            .collect();
        assert!(changed.is_empty(), "unchanged entity should not appear in delta");
    }
}

/// Emit script changed events on selection changes and script data changes.
#[cfg(not(feature = "runtime"))]
pub(super) fn emit_script_on_selection(
    selection: Res<Selection>,
    query: Query<(&EntityId, &ScriptData), Changed<ScriptData>>,
    selection_query: Query<(&EntityId, Option<&ScriptData>)>,
    mut selection_events: MessageReader<SelectionChangedEvent>,
) {
    // Emit on selection change
    for _event in selection_events.read() {
        if let Some(primary) = selection.primary {
            if let Ok((entity_id, script_data)) = selection_query.get(primary) {
                events::emit_script_changed(&entity_id.0, script_data);
            }
        }
    }

    // Emit when script data changes on selected entity
    if let Some(primary) = selection.primary {
        if let Ok((entity_id, script_data)) = query.get(primary) {
            events::emit_script_changed(&entity_id.0, Some(script_data));
        }
    }
}
