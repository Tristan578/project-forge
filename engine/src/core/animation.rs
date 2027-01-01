//! Animation management for glTF skeletal animation playback.
//!
//! Pure Rust, no browser dependencies. Provides the AnimationRegistry
//! resource that maps entities to their available animation clips.

use bevy::prelude::*;
use bevy::animation::{AnimationTargetId, RepeatAnimation};
use bevy::mesh::morph::MorphWeights;
use bevy::animation::graph::AnimationNodeIndex;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

use super::engine_mode::{EngineMode, ModeFollowSet};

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

/// Marker component placed on the top-level entity to indicate it has registered animations.
/// Used to avoid re-registering.
#[derive(Component)]
pub struct HasAnimations;

/// The animations of imported models, and the parts that they move, before Play.
#[derive(Default)]
struct AuthoredAnimations {
    players: HashMap<Entity, (AnimationPlayer, Option<AnimationTransitions>)>,
    parts: HashMap<Entity, (Transform, Option<MorphWeights>)>,
}

/// The parts of an imported model are not saved with the scene, so the snapshot of Play does
/// not hold them. Bevy's own player moves them, also in Edit mode. So Stop puts both back.
#[allow(clippy::type_complexity)]
fn restore_animations_after_stop(
    mode: Res<EngineMode>,
    mut players: Query<(Entity, &mut AnimationPlayer, Option<&mut AnimationTransitions>)>,
    mut parts: Query<(Entity, &mut Transform, Option<&mut MorphWeights>), With<AnimationTargetId>>,
    mut authored: Local<Option<AuthoredAnimations>>,
) {
    if !mode.is_edit() {
        authored.get_or_insert_with(|| AuthoredAnimations {
            players: players.iter().map(|(e, player, fades)| (e, (player.clone(), fades.cloned()))).collect(),
            parts: parts.iter().map(|(e, pose, morph)| (e, (*pose, morph.cloned()))).collect(),
        });
        return;
    }
    let Some(mut authored) = authored.take() else { return };
    for (entity, mut player, fades) in &mut players {
        // One that came during Play has nothing to go back to, and only stops.
        let (was, faded) = authored.players.remove(&entity).unwrap_or_default();
        *player = was;
        if let Some(mut fades) = fades {
            *fades = faded.unwrap_or_default();
        }
    }
    for (entity, mut pose, morph) in &mut parts {
        let Some((was, shape)) = authored.parts.remove(&entity) else { continue };
        *pose = was;
        if let (Some(mut morph), Some(shape)) = (morph, shape) {
            *morph = shape;
        }
    }
}

/// Plugin that registers the AnimationRegistry resource, and the way back at Stop.
pub struct AnimationPlugin;

impl Plugin for AnimationPlugin {
    fn build(&self, app: &mut App) {
        app.init_resource::<AnimationRegistry>()
            .add_systems(Update, restore_animations_after_stop.in_set(ModeFollowSet));
    }
}
