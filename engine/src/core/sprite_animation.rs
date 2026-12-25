//! Sprite sheet slicing, frame timing and animation state machines.
//!
//! These systems read the authored components ([`SpriteSheetData`],
//! [`SpriteAnimatorData`], [`AnimationStateMachineData`]) and write only to the
//! runtime ones. They run in Edit mode too, where the inspector previews clips, so
//! writing playback into an authored component would save whatever frame or state
//! the preview had reached. It would also fail every checkpoint restore of a
//! playing sprite, which compares the loaded scene with a fresh export of it.

use bevy::ecs::schedule::ScheduleConfigs;
use bevy::ecs::system::ScheduleSystem;
use bevy::image::TextureAtlasLayout;
use bevy::prelude::*;
use std::collections::HashSet;

use super::asset_manager::TextureHandleMap;
use super::engine_mode::EngineMode;
use super::entity_id::EntityName;
use super::finite::DEFAULT_FRAME_SECONDS;
use super::sprite::{
    AnimParam, AnimationStateMachineData, AnimationStateMachineRuntime, FloatOp, FrameDuration,
    SliceMode, SpriteAnimationPlayback, SpriteAnimatorData, SpriteData, SpriteSheetData, TransitionCondition,
};

/// The most tiles an atlas grid may have. The layout stores one rectangle for each,
/// and the counts can come from a stranger's scene file.
const MAX_ATLAS_TILES: u64 = 1 << 20;

/// The most tiles that all atlases may have together, about 32 MB. One small image and
/// many sheets that each claim the most would otherwise fill the memory of a visitor.
const MAX_SCENE_TILES: u64 = 2 * MAX_ATLAS_TILES;

/// How many tiles all atlases have together.
pub fn tiles_in_use(layouts: &Assets<TextureAtlasLayout>) -> u64 {
    layouts.iter().map(|(_, layout)| layout.len() as u64).sum()
}

/// Whether a grid of this size may be built, next to the `in_use` tiles there are.
pub fn atlas_grid_fits(columns: u32, rows: u32, in_use: u64) -> bool {
    let tiles = u64::from(columns) * u64::from(rows);
    tiles <= MAX_ATLAS_TILES && in_use + tiles <= MAX_SCENE_TILES
}

/// The sprite animation systems, in the order they depend on each other.
pub fn sprite_animation_systems() -> ScheduleConfigs<ScheduleSystem> {
    (
        sync_sprite_sheet_atlas,
        start_sprite_playback,
        evaluate_animation_state_machine,
        animate_sprite_frames,
    )
        .chain()
}

/// Keeps an entity's atlas layout alive while its sprite uses it.
#[derive(Component)]
pub struct AtlasLayoutHandle(#[allow(dead_code)] pub Handle<TextureAtlasLayout>);

/// Whether a sheet was left whole since the bridge last looked, because it or the scene
/// has too many frames. The command cannot answer with this: it does not see the scene.
///
/// Holds the names of the objects.
#[derive(Resource, Default)]
pub struct SheetLeftWhole(pub Vec<String>);

/// The image that a sprite shows: its sheet's, when it has one that is here. The frames of
/// a sheet are places in that image, and mean nothing in another.
pub fn shown_image(
    sprite: &SpriteData,
    sheet: Option<&SpriteSheetData>,
    textures: &TextureHandleMap,
) -> Option<Handle<Image>> {
    let of_sheet = sheet.and_then(|sheet| textures.0.get(&sheet.asset_id));
    let own = || sprite.texture_asset_id.as_ref().and_then(|id| textures.0.get(id));
    of_sheet.or_else(own).cloned()
}

/// Cut each sprite's texture into frames as its sheet says.
///
/// This runs until the atlas exists, not only when the sheet changes: on a loaded or
/// copied entity the sheet comes first, and the `Sprite` and the texture later.
fn sync_sprite_sheet_atlas(
    mut sprites: Query<(Entity, Ref<SpriteSheetData>, &mut Sprite, Option<&EntityName>)>,
    mut without_sheet: Query<(&mut Sprite, Option<&SpriteData>), Without<SpriteSheetData>>,
    mut removed_sheets: RemovedComponents<SpriteSheetData>,
    texture_handles: Res<TextureHandleMap>,
    images: Res<Assets<Image>>,
    mut atlas_layouts: ResMut<Assets<TextureAtlasLayout>>,
    mut commands: Commands,
    mut reported: Local<HashSet<String>>,
    mut left_whole: ResMut<SheetLeftWhole>,
) {
    // Counted at most once a frame, however many sheets are waiting.
    let mut in_use: Option<u64> = None;
    for entity in removed_sheets.read() {
        if let Ok((mut sprite, data)) = without_sheet.get_mut(entity) {
            sprite.texture_atlas = None;
            if let Some(data) = data {
                sprite.image = shown_image(data, None, &texture_handles).unwrap_or_default();
            }
            commands.entity(entity).try_remove::<AtlasLayoutHandle>();
        }
    }

    for (entity, sheet, mut sprite, name) in sprites.iter_mut() {
        if !sheet.is_changed() && sprite.texture_atlas.is_some() {
            continue;
        }
        let Some(image) = texture_handles.0.get(&sheet.asset_id) else {
            // Do not keep the slicing of the sheet this one replaced.
            if sprite.texture_atlas.is_some() {
                sprite.texture_atlas = None;
            }
            continue;
        };

        let layout = match &sheet.slice_mode {
            SliceMode::Grid { columns, rows, tile_size, padding, offset } => {
                let total = in_use.get_or_insert_with(|| tiles_in_use(&atlas_layouts));
                if !atlas_grid_fits(*columns, *rows, *total) {
                    let is_first = reported.insert(sheet.asset_id.clone());
                    if is_first || sheet.is_changed() {
                        left_whole.0.push(name.map_or_else(|| "A sprite".to_string(), |name| name.0.clone()));
                    }
                    if is_first {
                        tracing::warn!(
                            "Sprite sheet '{}' was not sliced: it, or the scene, has too many frames",
                            sheet.asset_id
                        );
                    }
                    if sprite.texture_atlas.is_some() {
                        sprite.texture_atlas = None;
                    }
                    continue;
                }
                *total += u64::from(*columns) * u64::from(*rows);
                let pixels = |[x, y]: [f32; 2]| UVec2::new(x as u32, y as u32);
                TextureAtlasLayout::from_grid(
                    pixels(*tile_size),
                    *columns,
                    *rows,
                    Some(pixels(*padding)),
                    Some(pixels(*offset)),
                )
            }
            SliceMode::Manual { regions } => {
                let size = images.get(image).map_or(UVec2::splat(1024), Image::size);
                let mut layout = TextureAtlasLayout::new_empty(size);
                for region in regions {
                    layout.add_texture(URect::new(
                        region.x as u32,
                        region.y as u32,
                        (region.x + region.width) as u32,
                        (region.y + region.height) as u32,
                    ));
                }
                layout
            }
        };

        if sprite.image != *image {
            sprite.image = image.clone();
        }
        let layout = atlas_layouts.add(layout);
        // Stop can remove the object before this is applied.
        commands.entity(entity).try_insert(AtlasLayoutHandle(layout.clone()));
        sprite.texture_atlas = Some(TextureAtlas { layout, index: 0 });
    }
}

/// Start playback from the authored values whenever they are set: by a command, a
/// scene load, an undo, a copy, or Stop putting back what Play changed. A change of
/// speed alone carries on from the frame on screen.
pub fn start_sprite_playback(
    mut animators: Query<
        (&SpriteAnimatorData, &mut SpriteAnimationPlayback),
        Changed<SpriteAnimatorData>,
    >,
    mut machines: Query<
        (&mut AnimationStateMachineData, &mut AnimationStateMachineRuntime),
        Changed<AnimationStateMachineData>,
    >,
) {
    for (animator, mut playback) in animators.iter_mut() {
        let only_speed_changed = playback.started_from.as_ref().is_some_and(|from| {
            from.speed != animator.speed
                && *animator == SpriteAnimatorData { speed: animator.speed, ..from.clone() }
        });
        if !only_speed_changed {
            *playback = SpriteAnimationPlayback {
                clip: animator.current_clip.clone(),
                frame: animator.frame_index,
                playing: animator.playing,
                ..default()
            };
        }
        playback.started_from = Some(animator.clone());
    }
    for (mut machine, mut runtime) in machines.iter_mut() {
        runtime.state = machine.current_state.clone();
        runtime.parameters = machine.parameters.clone();
        // A trigger is a pulse. Left set here, it would be saved and fire again on
        // every load.
        for param in machine.bypass_change_detection().parameters.values_mut() {
            if let AnimParam::Trigger { value } = param {
                *value = false;
            }
        }
    }
}

/// Set one parameter of a running state machine, which stays in its state and frame.
///
/// While editing, this also changes the authored value. During Play it does not. A
/// trigger is a pulse, so it is never authored as set.
pub fn set_animation_param(
    mode: EngineMode,
    machine: &mut Mut<AnimationStateMachineData>,
    runtime: &mut AnimationStateMachineRuntime,
    name: String,
    value: AnimParam,
) {
    if mode.is_edit() {
        let authored = match &value {
            AnimParam::Trigger { .. } => AnimParam::Trigger { value: false },
            other => other.clone(),
        };
        // Not a change to `start_sprite_playback`, which would restart the machine.
        machine.bypass_change_detection().parameters.insert(name.clone(), authored);
    }
    runtime.parameters.insert(name, value);
}

/// Show the current frame of every sprite, and advance those that play.
fn animate_sprite_frames(
    time: Res<Time>,
    mut query: Query<(
        &SpriteAnimatorData,
        &SpriteSheetData,
        &mut SpriteAnimationPlayback,
        &mut Sprite,
    )>,
) {
    for (animator, sheet, mut playback, mut sprite) in query.iter_mut() {
        let Some(clip) = playback.clip.as_ref().and_then(|name| sheet.clips.get(name)) else {
            continue;
        };
        if clip.frames.is_empty() {
            continue;
        }

        let last = clip.frames.len() - 1;
        let current = playback.frame.min(last);
        let duration = match &clip.frame_durations {
            FrameDuration::Uniform { duration } => *duration,
            FrameDuration::PerFrame { durations } => {
                durations.get(current).copied().unwrap_or(DEFAULT_FRAME_SECONDS)
            }
        };

        playback.frame = current;
        if playback.playing {
            playback.elapsed += time.delta_secs() * animator.speed;
        }
        if playback.playing && duration > 0.0 && playback.elapsed >= duration {
            playback.elapsed -= duration;
            playback.frame = if clip.ping_pong {
                if current == 0 {
                    playback.forward = true;
                } else if current == last {
                    playback.forward = false;
                }
                if playback.forward {
                    (current + 1).min(last)
                } else {
                    current - 1
                }
            } else if clip.looping {
                (current + 1) % clip.frames.len()
            } else {
                (current + 1).min(last)
            };
        }

        let index = clip.frames[playback.frame];
        if let Some(atlas) = sprite.texture_atlas.as_mut() {
            atlas.index = index;
        }
    }
}

/// Follow the state machine's transitions, and play the clip of the current state.
fn evaluate_animation_state_machine(
    mut query: Query<(
        &AnimationStateMachineData,
        &mut AnimationStateMachineRuntime,
        &mut SpriteAnimationPlayback,
    )>,
) {
    for (machine, mut runtime, mut playback) in query.iter_mut() {
        if runtime.state.is_empty() {
            continue;
        }

        let taken = machine.transitions.iter().find(|transition| {
            transition.from_state == runtime.state
                && condition_met(&transition.condition, &runtime)
        });
        if let Some(transition) = taken {
            if let TransitionCondition::ParamTrigger { name } = &transition.condition {
                runtime
                    .parameters
                    .insert(name.clone(), AnimParam::Trigger { value: false });
            }
            runtime.state = transition.to_state.clone();
        }

        if let Some(clip) = machine.states.get(&runtime.state) {
            if taken.is_some() || playback.clip.as_ref() != Some(clip) {
                playback.clip = Some(clip.clone());
                playback.frame = 0;
                playback.playing = true;
            }
        }
    }
}

fn condition_met(condition: &TransitionCondition, runtime: &AnimationStateMachineRuntime) -> bool {
    let param = |name: &String| runtime.parameters.get(name);
    match condition {
        TransitionCondition::Always => true,
        TransitionCondition::ParamBool { name, value } => {
            matches!(param(name), Some(AnimParam::Bool { value: v }) if v == value)
        }
        TransitionCondition::ParamFloat { name, op, threshold } => match param(name) {
            Some(AnimParam::Float { value }) => match op {
                FloatOp::Greater => value > threshold,
                FloatOp::Less => value < threshold,
                FloatOp::Equal => (value - threshold).abs() < f32::EPSILON,
            },
            _ => false,
        },
        TransitionCondition::ParamTrigger { name } => {
            matches!(param(name), Some(AnimParam::Trigger { value: true }))
        }
    }
}

#[cfg(test)]
#[path = "sprite_animation_tests.rs"]
mod sprite_animation_tests;
