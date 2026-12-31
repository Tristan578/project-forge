//! Animation management for glTF skeletal animation playback.
//!
//! Pure Rust, no browser dependencies. Provides the AnimationRegistry
//! resource that maps entities to their available animation clips.

use bevy::prelude::*;
use bevy::animation::RepeatAnimation;
use bevy::animation::graph::AnimationNodeIndex;
use bevy::ecs::lifecycle::HookContext;
use bevy::ecs::world::DeferredWorld;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// Information about a single animation clip available on an entity.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnimationClipInfo {
    /// Human-readable name from the glTF file (e.g., "Walk", "Idle", "Run")
    pub name: String,
    /// Index into the AnimationGraph for this entity
    pub node_index: u32,
    /// Duration of the clip in seconds
    pub duration_secs: f32,
}

/// Snapshot of the current playback state for an animation on an entity.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnimationPlaybackState {
    /// EntityId string of the entity owning this animation
    pub entity_id: String,
    /// List of all available clips
    pub available_clips: Vec<AnimationClipInfo>,
    /// Name of the currently active clip, if any
    pub active_clip_name: Option<String>,
    /// Node index of the currently active clip
    pub active_node_index: Option<u32>,
    /// Whether an animation is currently playing (not paused, not finished)
    pub is_playing: bool,
    /// Whether an animation is currently paused
    pub is_paused: bool,
    /// Current elapsed time in seconds
    pub elapsed_secs: f32,
    /// Playback speed multiplier (1.0 = normal)
    pub speed: f32,
    /// Whether the animation is set to loop
    pub is_looping: bool,
    /// Whether the animation has completed (non-looping only)
    pub is_finished: bool,
}

/// Per-entity record in the AnimationRegistry.
/// Stores the mapping from clip names to AnimationGraph node indices.
#[derive(Debug, Clone)]
pub struct EntityAnimationData {
    /// Map from clip name -> (NodeIndex, duration_secs)
    pub clips: HashMap<String, (AnimationNodeIndex, f32)>,
    /// Ordered list of clip names (for consistent UI ordering)
    pub clip_names: Vec<String>,
    /// The Bevy Entity that holds the AnimationPlayer (descendant of the top-level entity)
    pub player_entity: Entity,
    /// Handle to the AnimationGraph asset for this entity
    pub graph_handle: Handle<AnimationGraph>,
}

/// What an object's animation is doing now.
pub fn playback_state(entity_id: &str, entry: &EntityAnimationData, player: &AnimationPlayer) -> AnimationPlaybackState {
    // Build available clips list
    let available_clips: Vec<AnimationClipInfo> = entry.clip_names.iter().filter_map(|name| {
        let (node_index, duration) = entry.clips.get(name)?;
        Some(AnimationClipInfo {
            name: name.clone(),
            node_index: node_index.index() as u32,
            duration_secs: *duration,
        })
    }).collect();

    // Find the active animation
    let mut active_clip_name = None;
    let mut active_node_index = None;
    let mut is_playing = false;
    let mut is_paused = false;
    let mut elapsed_secs = 0.0;
    let mut speed = 1.0;
    let mut is_looping = false;
    let mut is_finished = false;

    // Check each known clip for active state
    for (name, (node_index, _duration)) in &entry.clips {
        if let Some(active) = player.animation(*node_index) {
            active_clip_name = Some(name.clone());
            active_node_index = Some(node_index.index() as u32);
            is_paused = active.is_paused();
            is_playing = !is_paused && !active.is_finished();
            elapsed_secs = active.seek_time();
            speed = active.speed();
            is_looping = matches!(active.repeat_mode(), RepeatAnimation::Forever);
            is_finished = active.is_finished();
            break;
        }
    }

    AnimationPlaybackState {
        entity_id: entity_id.to_string(),
        available_clips,
        active_clip_name,
        active_node_index,
        is_playing,
        is_paused,
        elapsed_secs,
        speed,
        is_looping,
        is_finished,
    }
}

/// Weight and speed of every clip of an object.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnimationGraphState {
    pub entity_id: String,
    pub nodes: Vec<AnimationNodeState>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnimationNodeState {
    pub clip_name: String,
    pub node_index: u32,
    pub weight: f32,
    pub speed: f32,
    pub is_active: bool,
}

pub fn graph_state(
    entity_id: &str,
    entry: &EntityAnimationData,
    player: &AnimationPlayer,
) -> AnimationGraphState {
    let mut nodes = Vec::new();
    for (name, (node_index, _duration)) in &entry.clips {
        let animation = player.animation(*node_index);
        let (weight, speed, is_active) = if let Some(anim) = animation {
            (anim.weight(), anim.speed(), true)
        } else {
            (1.0, 1.0, false)
        };
        nodes.push(AnimationNodeState {
            clip_name: name.clone(),
            node_index: node_index.index() as u32,
            weight,
            speed,
            is_active,
        });
    }
    AnimationGraphState {
        entity_id: entity_id.to_string(),
        nodes,
    }
}

/// Global resource tracking all entities that have animation data.
/// Keyed by the EntityId string (from our EntityId component on the top-level entity).
#[derive(Resource, Default)]
pub struct AnimationRegistry {
    pub entries: HashMap<String, EntityAnimationData>,
}

/// The player of an imported model is gone. An undone delete or an opened scene brings the
/// object back with the same id and a new player, which is not registered while the id is taken.
fn forget_player(mut world: DeferredWorld, HookContext { entity, .. }: HookContext) {
    if let Some(mut registry) = world.get_resource_mut::<AnimationRegistry>() {
        registry.entries.retain(|_, entry| entry.player_entity != entity);
    }
}

/// Marker component placed on the entity with the `AnimationPlayer` once its animations are
/// registered. Used to avoid re-registering.
#[derive(Component)]
#[component(on_remove = forget_player)]
pub struct HasAnimations;

/// Plugin that registers the AnimationRegistry resource.
pub struct AnimationPlugin;

impl Plugin for AnimationPlugin {
    fn build(&self, app: &mut App) {
        app.init_resource::<AnimationRegistry>();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_deleted_model_gives_up_its_id_so_that_it_can_come_back() {
        let mut world = World::new();
        world.init_resource::<AnimationRegistry>();
        // As `register_gltf_animations` leaves it: the player is a node inside the model.
        let mut model = |id: &str| {
            let model = world.spawn_empty().id();
            let player_entity = world.spawn((ChildOf(model), AnimationPlayer::default(), HasAnimations)).id();
            world.resource_mut::<AnimationRegistry>().entries.insert(id.into(), EntityAnimationData {
                clips: HashMap::new(),
                clip_names: vec!["Walk".into()],
                player_entity,
                graph_handle: Handle::default(),
            });
            model
        };
        let (hero, _) = (model("hero"), model("boss"));

        world.despawn(hero);

        let ids: Vec<_> = world.resource::<AnimationRegistry>().entries.keys().collect();
        assert_eq!(ids, ["boss"]);
    }
}
