//! GLTF animation bridge — registers clips, drives playback, and polls state back to JS.

use bevy::prelude::*;
use crate::core::{
    animation::{playback_state, AnimationRegistry, HasAnimations, AnimationPlaybackState, AnimationClipInfo},
    animation_clip,
    entity_id::EntityId,
    pending_commands::PendingCommands,
};
use bevy::animation::{AnimationPlayer, RepeatAnimation, AnimationClip};
use bevy::animation::graph::AnimationGraph;
use bevy::animation::transition::AnimationTransitions;
#[cfg(not(feature = "runtime"))]
use crate::core::animation_clip::AnimationClipData;
// Editor-only: consumed solely by the selection-emit systems below, which
// already carry `#[cfg(not(feature = "runtime"))]`.
#[cfg(not(feature = "runtime"))]
use crate::core::selection::{Selection, SelectionChangedEvent};
use super::events;
use bevy::gltf::Gltf;

/// Helper: Build an AnimationPlaybackState from the registry and player.
pub(super) fn build_animation_state(
    entity_id: &str,
    registry: &AnimationRegistry,
    player_query: &Query<&AnimationPlayer>,
) -> Option<AnimationPlaybackState> {
    let entry = registry.entries.get(entity_id)?;

    let player = player_query.get(entry.player_entity).ok()?;

    Some(playback_state(entity_id, entry, player))
}

/// System that detects newly-loaded glTF scenes with AnimationPlayer components
/// and registers their animation clips in the AnimationRegistry.
pub(super) fn register_gltf_animations(
    mut animation_registry: ResMut<AnimationRegistry>,
    player_query: Query<(Entity, &AnimationPlayer), Without<HasAnimations>>,
    child_of_query: Query<&ChildOf>,
    entity_id_query: Query<&EntityId>,
    gltf_assets: Res<Assets<Gltf>>,
    gltf_handle_query: Query<&crate::core::asset_manager::GltfSourceHandle>,
    clip_assets: Res<Assets<AnimationClip>>,
    mut commands: Commands,
    mut graphs: ResMut<Assets<AnimationGraph>>,
) {
    for (player_entity, _player) in player_query.iter() {
        // Walk up the hierarchy to find the ancestor with our EntityId component
        let mut ancestor = player_entity;
        let mut found_entity_id: Option<String> = None;

        for _depth in 0..20 {
            if let Ok(eid) = entity_id_query.get(ancestor) {
                found_entity_id = Some(eid.0.clone());
                break;
            }
            if let Ok(child_of) = child_of_query.get(ancestor) {
                ancestor = child_of.parent();
            } else {
                break;
            }
        }

        let entity_id_str = match found_entity_id {
            Some(id) => id,
            None => continue, // Not one of our managed entities
        };

        // Already registered?
        if animation_registry.entries.contains_key(&entity_id_str) {
            continue;
        }

        // Try to find the Gltf asset to discover named animations
        // Walk up hierarchy again to find the entity with GltfSourceHandle
        let mut gltf_ancestor = player_entity;
        let mut gltf_handle_opt: Option<&Handle<Gltf>> = None;
        for _depth in 0..20 {
            if let Ok(source_handle) = gltf_handle_query.get(gltf_ancestor) {
                gltf_handle_opt = Some(&source_handle.0);
                break;
            }
            if let Ok(child_of) = child_of_query.get(gltf_ancestor) {
                gltf_ancestor = child_of.parent();
            } else {
                break;
            }
        }

        // Get the Gltf asset to discover animations
        let gltf_asset = gltf_handle_opt.and_then(|h| gltf_assets.get(h));
        let Some(gltf) = gltf_asset else {
            // Asset not loaded yet, try next frame
            continue;
        };

        if gltf.named_animations.is_empty() {
            // No animations in this glTF, mark as processed to avoid rechecking
            commands.entity(player_entity).try_insert(HasAnimations);
            continue;
        }

        // Build AnimationGraph from the clips
        let mut clip_handles: Vec<Handle<AnimationClip>> = Vec::new();
        let mut clip_names_ordered: Vec<String> = Vec::new();

        for (name, handle) in &gltf.named_animations {
            clip_handles.push(handle.clone());
            clip_names_ordered.push(name.to_string());
        }

        let (graph, node_indices) = AnimationGraph::from_clips(clip_handles.iter().cloned());
        let graph_handle = graphs.add(graph);

        // Build the clips map
        let mut clips = std::collections::HashMap::new();
        for (i, name) in clip_names_ordered.iter().enumerate() {
            let node_index = node_indices[i];
            let duration = clip_handles.get(i)
                .and_then(|h| clip_assets.get(h))
                .map(|c| c.duration())
                .unwrap_or(0.0);
            clips.insert(name.clone(), (node_index, duration));
        }

        // Auto-generate names for unnamed animations
        let mut final_names = Vec::new();
        for (i, name) in clip_names_ordered.iter().enumerate() {
            let display_name = if name.is_empty() {
                format!("Animation {}", i + 1)
            } else {
                name.clone()
            };
            final_names.push(display_name);
        }

        // Insert AnimationGraphHandle and AnimationTransitions on the player entity
        commands.entity(player_entity)
            .try_insert(AnimationGraphHandle(graph_handle.clone()))
            .try_insert(AnimationTransitions::new())
            .try_insert(HasAnimations);

        // Register in the animation registry
        let entry = crate::core::animation::EntityAnimationData {
            clips,
            clip_names: final_names.clone(),
            player_entity,
            graph_handle,
        };
        animation_registry.entries.insert(entity_id_str.clone(), entry);

        // Build and emit the initial state
        let available_clips: Vec<AnimationClipInfo> = final_names.iter().enumerate().filter_map(|(i, name)| {
            let duration = clip_handles.get(i)
                .and_then(|h| clip_assets.get(h))
                .map(|c| c.duration())
                .unwrap_or(0.0);
            Some(AnimationClipInfo {
                name: name.clone(),
                node_index: node_indices[i].index() as u32,
                duration_secs: duration,
            })
        }).collect();

        let state = AnimationPlaybackState {
            entity_id: entity_id_str.clone(),
            available_clips,
            active_clip_name: None,
            active_node_index: None,
            is_playing: false,
            is_paused: false,
            elapsed_secs: 0.0,
            speed: 1.0,
            is_looping: false,
            is_finished: false,
        };

        events::emit_animation_list_changed(&state);
        tracing::info!("Registered {} animations for entity {}", final_names.len(), entity_id_str);
    }
}

/// System that applies pending animation requests to AnimationPlayer components.
pub(super) fn apply_animation_requests(
    mut pending: ResMut<PendingCommands>,
    animation_registry: Res<AnimationRegistry>,
    mut player_query: Query<(&mut AnimationPlayer, Option<&mut AnimationTransitions>)>,
) {
    use crate::core::pending_commands::AnimationAction;

    for request in pending.animation_requests.drain(..) {
        let entry = match animation_registry.entries.get(&request.entity_id) {
            Some(e) => e,
            None => {
                tracing::warn!("No animation data for entity: {}", request.entity_id);
                continue;
            }
        };

        let (mut player, mut transitions_opt) = match player_query.get_mut(entry.player_entity) {
            Ok(p) => p,
            Err(_) => {
                tracing::warn!("AnimationPlayer not found for entity: {}", request.entity_id);
                continue;
            }
        };

        match request.action {
            AnimationAction::Play { clip_name, crossfade_secs } => {
                if let Some((node_index, _duration)) = entry.clips.get(&clip_name) {
                    // `from_secs_f32` panics on a negative, NaN or over-large
                    // value, which in wasm takes the engine down. `core` rejects
                    // those before they get here; fall back to an instant switch
                    // rather than trusting that from inside the bridge.
                    let crossfade = std::time::Duration::try_from_secs_f32(crossfade_secs).ok();
                    if let Some(crossfade) = crossfade.filter(|d| !d.is_zero()) {
                        if let Some(transitions) = transitions_opt.as_mut() {
                            transitions.play(
                                &mut player,
                                *node_index,
                                crossfade,
                            ).repeat();
                        } else {
                            player.start(*node_index).repeat();
                        }
                    } else {
                        player.start(*node_index).repeat();
                    }
                } else {
                    tracing::warn!("Unknown clip '{}' for entity: {}", clip_name, request.entity_id);
                }
            }
            AnimationAction::Pause => {
                player.pause_all();
            }
            AnimationAction::Resume => {
                player.resume_all();
            }
            AnimationAction::Stop => {
                player.stop_all();
            }
            AnimationAction::Seek { time_secs } => {
                for (_name, (node_index, _)) in &entry.clips {
                    if let Some(active) = player.animation_mut(*node_index) {
                        active.seek_to(time_secs);
                        break;
                    }
                }
            }
            AnimationAction::SetSpeed { speed } => {
                for (_name, (node_index, _)) in &entry.clips {
                    if let Some(active) = player.animation_mut(*node_index) {
                        active.set_speed(speed);
                        break;
                    }
                }
            }
            AnimationAction::SetLoop { looping } => {
                for (_name, (node_index, _)) in &entry.clips {
                    if let Some(active) = player.animation_mut(*node_index) {
                        if looping {
                            active.set_repeat(RepeatAnimation::Forever);
                        } else {
                            active.set_repeat(RepeatAnimation::Never);
                        }
                        break;
                    }
                }
            }
            AnimationAction::SetBlendWeight { clip_name, weight } => {
                if let Some((node_index, _)) = entry.clips.get(&clip_name) {
                    if let Some(active) = player.animation_mut(*node_index) {
                        active.set_weight(weight);
                    }
                } else {
                    tracing::warn!("Unknown clip '{}' for entity: {}", clip_name, request.entity_id);
                }
            }
            AnimationAction::SetClipSpeed { clip_name, speed } => {
                if let Some((node_index, _)) = entry.clips.get(&clip_name) {
                    if let Some(active) = player.animation_mut(*node_index) {
                        active.set_speed(speed);
                    }
                } else {
                    tracing::warn!("Unknown clip '{}' for entity: {}", clip_name, request.entity_id);
                }
            }
        }
    }
}

/// System that applies the commands about keyframe clips, in the order that was sent, and
/// emits the resulting clip so the inspector mirrors the engine rather than its own
/// optimistic copy. It runs in BOTH builds: the queue is filled unconditionally by
/// `core::commands::animation`, and `core::pending::runtime_drains` pins that a
/// runtime build drains it (#9550).
pub(super) fn apply_animation_clip_changes(world: &mut World) {
    for (entity_id, clip) in animation_clip::apply_animation_clip_changes(world) {
        match clip {
            Some(clip) => events::emit_animation_clip_changed(&entity_id, &clip),
            None => events::emit_animation_clip_removed(&entity_id),
        }
    }
}

/// Emit the keyframe clip of the newly selected entity, so the inspector's
/// `primaryAnimationClip` reflects the engine and not the store's last write.
#[cfg(not(feature = "runtime"))]
pub(super) fn emit_animation_clip_on_selection(
    selection: Res<Selection>,
    clip_query: Query<(&EntityId, Option<&AnimationClipData>)>,
    mut selection_events: MessageReader<SelectionChangedEvent>,
) {
    for _event in selection_events.read() {
        let Some(primary) = selection.primary else { continue };
        if let Ok((entity_id, Some(clip))) = clip_query.get(primary) {
            events::emit_animation_clip_changed(&entity_id.0, clip);
        } else if let Ok((entity_id, None)) = clip_query.get(primary) {
            events::emit_animation_clip_removed(&entity_id.0);
        }
    }
}

/// Emit animation state when selection changes.
#[cfg(not(feature = "runtime"))]
pub(super) fn emit_animation_on_selection(
    selection: Res<Selection>,
    animation_registry: Res<AnimationRegistry>,
    player_query: Query<&AnimationPlayer>,
    entity_id_query: Query<&EntityId>,
    mut selection_events: MessageReader<SelectionChangedEvent>,
) {
    for _event in selection_events.read() {
        if let Some(primary) = selection.primary {
            if let Ok(eid) = entity_id_query.get(primary) {
                if let Some(state) = build_animation_state(&eid.0, &animation_registry, &player_query) {
                    events::emit_animation_state_changed(&state);
                }
            }
        }
    }
}

/// Periodically emit animation state while playing (throttled to ~200ms).
#[cfg(not(feature = "runtime"))]
pub(super) fn poll_animation_state(
    selection: Res<Selection>,
    animation_registry: Res<AnimationRegistry>,
    player_query: Query<&AnimationPlayer>,
    entity_id_query: Query<&EntityId>,
    time: Res<Time>,
    mut last_emit: Local<f32>,
) {
    let elapsed = time.elapsed_secs();
    if elapsed - *last_emit < 0.2 {
        return;
    }

    if let Some(primary) = selection.primary {
        if let Ok(eid) = entity_id_query.get(primary) {
            if let Some(state) = build_animation_state(&eid.0, &animation_registry, &player_query) {
                if state.is_playing {
                    events::emit_animation_state_changed(&state);
                    *last_emit = elapsed;
                }
            }
        }
    }
}
