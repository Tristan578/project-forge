//! 2D Skeletal animation system.
//!
//! This module provides keyframe animation for 2D skeletons,
//! including animation clips, playback, and blending.

use bevy::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// Component containing a skeletal animation clip.
#[derive(Component, Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkeletalAnimation2d {
    pub name: String,
    pub duration: f32,
    pub looping: bool,
    pub tracks: HashMap<String, Vec<BoneKeyframe>>, // bone_name -> keyframes
}

/// A keyframe for a bone in an animation.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoneKeyframe {
    pub time: f32,
    pub position: Option<[f32; 2]>,
    pub rotation: Option<f32>,
    pub scale: Option<[f32; 2]>,
    pub easing: EasingType2d,
}

/// Easing function type for keyframe interpolation.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum EasingType2d {
    Linear,
    EaseIn,
    EaseOut,
    EaseInOut,
    Step,
}

/// Component for playing skeletal animations.
#[derive(Component, Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkeletalAnimPlayer2d {
    pub current_animation: Option<String>,
    pub time: f32,
    pub speed: f32,
    pub playing: bool,
    pub blend_animations: Vec<BlendEntry>,
}

/// A blend entry for animation blending.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlendEntry {
    pub animation_name: String,
    pub weight: f32,
    pub time: f32,
}

impl Default for SkeletalAnimPlayer2d {
    fn default() -> Self {
        Self {
            current_animation: None,
            time: 0.0,
            speed: 1.0,
            playing: false,
            blend_animations: vec![],
        }
    }
}

impl Default for EasingType2d {
    fn default() -> Self {
        Self::Linear
    }
}

/// Put `keyframe` into a bone track that is kept ordered by `time`, replacing a
/// keyframe at the same time. The player looks up the pair of keyframes around
/// the current time assuming that order, so an append out of order made a bone
/// freeze at an intermediate pose (#10498).
pub fn insert_keyframe_sorted(track: &mut Vec<BoneKeyframe>, keyframe: BoneKeyframe) {
    if let Some(existing) = track.iter_mut().find(|k| k.time == keyframe.time) {
        *existing = keyframe;
        return;
    }
    let index = track.partition_point(|k| k.time < keyframe.time);
    track.insert(index, keyframe);
}

#[cfg(test)]
mod insert_keyframe_sorted_tests {
    use super::*;

    fn key(time: f32, rotation: f32) -> BoneKeyframe {
        BoneKeyframe {
            time,
            position: None,
            rotation: Some(rotation),
            scale: None,
            easing: EasingType2d::Linear,
        }
    }

    #[test]
    fn keeps_the_track_ordered_when_keyframes_arrive_out_of_order() {
        let mut track = Vec::new();
        for (time, rotation) in [(1.0, 10.0), (0.0, 0.0), (0.5, 5.0), (2.0, 20.0)] {
            insert_keyframe_sorted(&mut track, key(time, rotation));
        }
        let times: Vec<f32> = track.iter().map(|k| k.time).collect();
        assert_eq!(times, vec![0.0, 0.5, 1.0, 2.0]);
    }

    #[test]
    fn replaces_a_keyframe_at_the_same_time() {
        let mut track = vec![key(0.0, 0.0), key(1.0, 10.0)];
        insert_keyframe_sorted(&mut track, key(1.0, 99.0));
        assert_eq!(track.len(), 2);
        assert_eq!(track[1].rotation, Some(99.0));
    }
}

/// A 2D animation that a game started would go on after Stop and bend the authored
/// skeleton on every frame. One that the author was previewing stops as well.
pub fn stop_players_after_play(
    mode: Res<super::engine_mode::EngineMode>,
    mut was_playing: Local<bool>,
    players: Query<Entity, With<SkeletalAnimPlayer2d>>,
    mut commands: Commands,
) {
    if mode.is_edit() && *was_playing {
        for entity in &players {
            commands.entity(entity).remove::<SkeletalAnimPlayer2d>();
        }
    }
    *was_playing = !mode.is_edit();
}
