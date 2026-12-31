//! 2D Skeletal animation system.
//!
//! This module provides keyframe animation for 2D skeletons,
//! including animation clips, playback, and blending.

use bevy::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

use super::engine_mode::EngineMode;
use super::skeleton2d::{Bone2dDef, SkeletonData2d, SkeletonPose2d};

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

/// Pose every skeleton for this frame: its authored bones, moved by the clip that plays.
///
/// The pose is a copy, so that a preview in the editor never bends the rig that is saved
/// with the scene. A preview plays one round, also of a looping clip, because nothing in
/// the editor stops one; the rig is back in its rest pose afterwards. In a game the bones
/// stay where the clip ended, and Stop puts the authored ones back.
pub fn advance_skeleton_animation(
    time: Res<Time>,
    mode: Res<EngineMode>,
    mut query: Query<(
        &mut SkeletonData2d,
        &mut SkeletonPose2d,
        Option<(&SkeletalAnimation2d, &mut SkeletalAnimPlayer2d)>,
    )>,
) {
    for (mut skeleton, mut pose, clip) in query.iter_mut() {
        pose.0.clone_from(&skeleton.bones);
        let Some((animation, mut player)) = clip else {
            continue;
        };
        if !player.playing || player.current_animation.as_ref() != Some(&animation.name) {
            continue;
        }

        // Advance time
        player.time += time.delta_secs() * player.speed;

        // Handle looping / clamp
        if player.time >= animation.duration {
            if animation.looping && !mode.is_edit() {
                player.time %= animation.duration;
            } else {
                player.time = animation.duration;
                player.playing = false;
            }
        }

        // Interpolate each bone track
        for bone in pose.0.iter_mut() {
            if let Some(keyframes) = animation.tracks.get(&bone.name) {
                if keyframes.is_empty() {
                    continue;
                }
                interpolate_bone(bone, keyframes, player.time);
            }
        }

        if !player.playing && !mode.is_edit() {
            skeleton.bones.clone_from(&pose.0);
        }
    }
}

/// Interpolate bone properties from keyframes at the given time.
fn interpolate_bone(bone: &mut Bone2dDef, keyframes: &[BoneKeyframe], t: f32) {
    // Find the two keyframes surrounding `t`
    let mut prev_idx = 0;
    for (i, kf) in keyframes.iter().enumerate() {
        if kf.time <= t {
            prev_idx = i;
        }
    }

    let prev = &keyframes[prev_idx];
    let next_idx = if prev_idx + 1 < keyframes.len() {
        prev_idx + 1
    } else if keyframes.len() > 1 {
        0 // wrap for looping
    } else {
        prev_idx // single keyframe
    };
    let next = &keyframes[next_idx];

    let alpha = if (next.time - prev.time).abs() < 1e-6 {
        0.0
    } else {
        ((t - prev.time) / (next.time - prev.time)).clamp(0.0, 1.0)
    };

    let eased = apply_easing(alpha, prev.easing);

    if let (Some(p0), Some(p1)) = (prev.position, next.position) {
        // Preserve Z from current bone — only interpolate XY from 2D keyframes.
        bone.local_position = [
            p0[0] + (p1[0] - p0[0]) * eased,
            p0[1] + (p1[1] - p0[1]) * eased,
            bone.local_position[2],
        ];
    } else if let Some(p) = prev.position {
        bone.local_position = [p[0], p[1], bone.local_position[2]];
    }

    if let (Some(r0), Some(r1)) = (prev.rotation, next.rotation) {
        bone.local_rotation = r0 + (r1 - r0) * eased;
    } else if let Some(r) = prev.rotation {
        bone.local_rotation = r;
    }

    if let (Some(s0), Some(s1)) = (prev.scale, next.scale) {
        bone.local_scale = [
            s0[0] + (s1[0] - s0[0]) * eased,
            s0[1] + (s1[1] - s0[1]) * eased,
        ];
    } else if let Some(s) = prev.scale {
        bone.local_scale = s;
    }
}

fn apply_easing(t: f32, easing: EasingType2d) -> f32 {
    match easing {
        EasingType2d::Linear => t,
        EasingType2d::EaseIn => t * t,
        EasingType2d::EaseOut => 1.0 - (1.0 - t) * (1.0 - t),
        EasingType2d::EaseInOut => {
            if t < 0.5 {
                2.0 * t * t
            } else {
                1.0 - (-2.0 * t + 2.0).powi(2) / 2.0
            }
        }
        EasingType2d::Step => if t >= 1.0 { 1.0 } else { 0.0 },
    }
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

#[cfg(test)]
mod pose_tests {
    use super::*;
    use std::time::Duration;

    /// A rig whose root turns to 90 degrees in one second, with the clip started.
    fn playing(mode: EngineMode, looping: bool) -> (App, Entity) {
        let key = |time, rotation| BoneKeyframe {
            time,
            position: None,
            rotation: Some(rotation),
            scale: None,
            easing: EasingType2d::Linear,
        };
        let mut app = App::new();
        app.init_resource::<Time>().insert_resource(mode).add_systems(Update, advance_skeleton_animation);
        let rig = app.world_mut().spawn((
            SkeletonData2d::default(),
            SkeletonPose2d::default(),
            SkeletalAnimation2d {
                name: "wave".into(),
                duration: 1.0,
                looping,
                tracks: HashMap::from([("root".into(), vec![key(0.0, 0.0), key(1.0, 90.0)])]),
            },
            SkeletalAnimPlayer2d { current_animation: Some("wave".into()), playing: true, ..default() },
        )).id();
        (app, rig)
    }

    /// The turn of the root as it is stored, and as it is drawn, after `seconds` more.
    fn after(app: &mut App, rig: Entity, seconds: f32) -> (f32, f32) {
        app.world_mut().resource_mut::<Time>().advance_by(Duration::from_secs_f32(seconds));
        app.update();
        let rig = app.world().entity(rig);
        let turn = |bones: &[Bone2dDef]| bones[0].local_rotation.round();
        (turn(&rig.get::<SkeletonData2d>().unwrap().bones), turn(&rig.get::<SkeletonPose2d>().unwrap().0))
    }

    #[test]
    fn a_preview_leaves_the_stored_rig_alone_and_ends_in_the_rest_pose() {
        for looping in [false, true] {
            let (mut app, rig) = playing(EngineMode::Edit, looping);
            assert_eq!(after(&mut app, rig, 0.5), (0.0, 45.0));
            assert_eq!(after(&mut app, rig, 0.75), (0.0, 90.0));
            assert_eq!(after(&mut app, rig, 0.1), (0.0, 0.0), "looping: {looping}");
        }
    }

    #[test]
    fn in_a_game_a_clip_loops_or_the_bones_stay_where_it_ended() {
        let (mut app, rig) = playing(EngineMode::Play, true);
        assert_eq!(after(&mut app, rig, 1.5), (0.0, 45.0));
        let (mut app, rig) = playing(EngineMode::Play, false);
        after(&mut app, rig, 1.5);
        assert_eq!(after(&mut app, rig, 0.1), (90.0, 90.0));
        // A script may move a bone after that.
        app.world_mut().get_mut::<SkeletonData2d>(rig).unwrap().bones[0].local_rotation = 30.0;
        assert_eq!(after(&mut app, rig, 0.1), (30.0, 30.0));
    }
}
