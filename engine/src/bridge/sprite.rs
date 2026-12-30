//! Sprite rendering pipeline, animation engine, and 2D camera management.
//!
//! This module handles:
//! - Processing pending sprite data updates from the bridge
//! - Processing pending sprite removals
//! - Syncing SpriteData changes to Bevy's Sprite rendering component
//! - Emitting sprite state on selection change
//! - Managing Camera2d lifecycle (spawn/despawn orthographic camera)
//! - Syncing Camera2dData -> Bevy Camera2d + OrthographicProjection
//! - Processing project type changes
//! - Sprite sheet slicing (TextureAtlas from SpriteSheetData grid/manual config)
//! - Frame timing (advancing current frame based on fps and delta time)
//! - Animation state machine (state-based clip selection with transitions)

use bevy::prelude::*;
use bevy::image::{Image, TextureAtlasLayout};
// ClearColorConfig and Projection are in bevy::prelude::*
use bevy::sprite::Anchor;

use crate::core::{
    asset_manager::TextureHandleMap,
    camera_2d::{Camera2dData, Camera2dEnabled, CameraBounds, Managed2dCamera},
    engine_mode::JustRestored,
    entity_id::{EntityId, EntityName, EntityVisible},
    history::{HistoryStack, UndoableAction},
    pending_commands::PendingCommands,
    project_type::ProjectType,
    sprite::{
        AnimParam, AnimationStateMachineData, FloatOp, FrameDuration, SliceMode,
        SortingLayerConfig, SpriteAnchor, SpriteAnimationTimer, SpriteAnimatorData,
        SpriteData, SpriteEnabled, SpriteSheetData, TransitionCondition,
        z_from_sorting, z_from_sorting_with_config,
    },
    tilemap::{
        apply_tile_collision_shape_edit, paint_terrain_region, tile_flat_index, Grid2dConfig, TilemapData, TilemapEnabled,
        TilemapOrigin,
    },
    tileset::{TilesetData, TilesetRegistry},
};
use super::events;
// Editor-only: consumed solely by the selection-emit systems below, which
// already carry `#[cfg(not(feature = "runtime"))]`.
// `events` stays ungated — the sprite/tilemap query handlers are always-active.
#[cfg(not(feature = "runtime"))]
use super::{Selection, SelectionChangedEvent};

/// Marker component for child entities that represent individual tile sprites.
#[derive(Component)]
pub struct TileEntity;

/// Tracks a version counter so we know when to rebuild tile children.
#[derive(Component, Default)]
pub struct TilemapRenderState {
    /// Number of layers * tiles last time we rendered.
    pub last_hash: u64,
}

/// Newtype wrapper for Handle<TextureAtlasLayout> since Handle<T> is not a Component in Bevy 0.16.
///
/// The handle is never read back out — the component exists so the entity OWNS a
/// strong handle to its atlas layout. Dropping it (via `remove::<AtlasLayoutHandle>()`
/// on animation teardown) is what lets the layout asset be reclaimed. So the field is
/// load-bearing through its lifetime, not its value, which is exactly the shape
/// `dead_code` cannot see.
#[allow(dead_code)]
#[derive(Component)]
pub struct AtlasLayoutHandle(pub Handle<TextureAtlasLayout>);

/// Default pixel size for sprites that have no texture and no explicit custom_size.
const DEFAULT_SPRITE_SIZE: f32 = 64.0;

/// Convert our SpriteAnchor enum to Bevy's Anchor constant.
/// In Bevy 0.17+, Anchor variants are UPPER_CASE associated constants.
fn to_bevy_anchor(anchor: &SpriteAnchor) -> Anchor {
    match anchor {
        SpriteAnchor::Center => Anchor::CENTER,
        SpriteAnchor::TopLeft => Anchor::TOP_LEFT,
        SpriteAnchor::TopCenter => Anchor::TOP_CENTER,
        SpriteAnchor::TopRight => Anchor::TOP_RIGHT,
        SpriteAnchor::MiddleLeft => Anchor::CENTER_LEFT,
        SpriteAnchor::MiddleRight => Anchor::CENTER_RIGHT,
        SpriteAnchor::BottomLeft => Anchor::BOTTOM_LEFT,
        SpriteAnchor::BottomCenter => Anchor::BOTTOM_CENTER,
        SpriteAnchor::BottomRight => Anchor::BOTTOM_RIGHT,
    }
}

/// System that processes pending spawn_sprite requests from the bridge.
/// Creates a new entity with EntityType::Sprite, SpriteData, SpriteEnabled, Transform.
pub(super) fn apply_spawn_sprite_requests(
    mut pending: ResMut<PendingCommands>,
    mut commands: Commands,
    mut name_counter: Local<crate::core::entity_factory::EntityNameCounter>,
    mut history: ResMut<HistoryStack>,
) {
    use crate::core::entity_factory::{EntitySnapshot, TransformSnapshot};
    use crate::core::pending_commands::EntityType;

    for request in pending.spawn_sprite_requests.drain(..) {
        let name = request.name.unwrap_or_else(|| {
            name_counter.next_name(EntityType::Sprite)
        });

        let entity_id = EntityId::default();
        let eid_str = entity_id.0.clone();

        let position = request.position.unwrap_or([0.0, 0.0, 0.0]);

        let mut sprite_data = SpriteData::default();
        if let Some(texture_id) = request.texture_asset_id {
            sprite_data.texture_asset_id = Some(texture_id);
        }
        if let Some(layer) = request.sorting_layer {
            sprite_data.sorting_layer = layer;
        }
        if let Some(order) = request.sorting_order {
            sprite_data.sorting_order = order;
        }

        let z = crate::core::sprite::z_from_sorting(&sprite_data);

        commands.spawn((
            EntityType::Sprite,
            entity_id,
            EntityName::new(&name),
            EntityVisible(true),
            sprite_data.clone(),
            SpriteEnabled,
            Transform::from_xyz(position[0], position[1], z),
        ));

        // Record spawn in history — use the calculated z so undo/redo restores correct depth
        let mut snapshot = EntitySnapshot::new(
            eid_str,
            EntityType::Sprite,
            name,
            TransformSnapshot {
                position: [position[0], position[1], z],
                rotation: [0.0, 0.0, 0.0, 1.0],
                scale: [1.0, 1.0, 1.0],
            },
        );
        snapshot.sprite_data = Some(sprite_data);
        history.push(UndoableAction::Spawn { snapshot });
    }
}

/// System that processes pending sprite data updates from the bridge.
/// Applies SpriteData fields from the pending queue to matching entities.
pub(super) fn apply_sprite_data_updates(
    mut pending: ResMut<PendingCommands>,
    mut query: Query<(&EntityId, &mut SpriteData)>,
    mut history: ResMut<HistoryStack>,
) {
    for update in pending.sprite_data_updates.drain(..) {
        let found = query.iter_mut().find(|(eid, _)| eid.0 == update.entity_id);
        let Some((_, mut sprite_data)) = found else { continue };

        // Clone old state for undo
        let old_sprite = Some(sprite_data.clone());

        // Apply partial updates
        if let Some(texture_asset_id) = update.texture_asset_id {
            sprite_data.texture_asset_id = texture_asset_id;
        }
        if let Some(color_tint) = update.color_tint {
            sprite_data.color_tint = color_tint;
        }
        if let Some(flip_x) = update.flip_x {
            sprite_data.flip_x = flip_x;
        }
        if let Some(flip_y) = update.flip_y {
            sprite_data.flip_y = flip_y;
        }
        if let Some(custom_size) = update.custom_size {
            sprite_data.custom_size = custom_size;
        }
        if let Some(sorting_layer) = update.sorting_layer {
            sprite_data.sorting_layer = sorting_layer;
        }
        if let Some(sorting_order) = update.sorting_order {
            sprite_data.sorting_order = sorting_order;
        }
        if let Some(anchor_str) = update.anchor {
            sprite_data.anchor = match anchor_str.as_str() {
                "TopLeft" => SpriteAnchor::TopLeft,
                "TopCenter" => SpriteAnchor::TopCenter,
                "TopRight" => SpriteAnchor::TopRight,
                "MiddleLeft" => SpriteAnchor::MiddleLeft,
                "MiddleRight" => SpriteAnchor::MiddleRight,
                "BottomLeft" => SpriteAnchor::BottomLeft,
                "BottomCenter" => SpriteAnchor::BottomCenter,
                "BottomRight" => SpriteAnchor::BottomRight,
                _ => SpriteAnchor::Center,
            };
        }

        let new_sprite = Some(sprite_data.clone());

        // Record undo
        history.push(UndoableAction::SpriteChange {
            entity_id: update.entity_id,
            old_sprite,
            new_sprite,
        });
    }
}

/// System that processes pending sprite removal requests from the bridge.
pub(super) fn apply_sprite_removals(
    mut pending: ResMut<PendingCommands>,
    query: Query<(Entity, &EntityId, Option<&SpriteData>)>,
    mut commands: Commands,
    mut history: ResMut<HistoryStack>,
) {
    for removal in pending.sprite_removals.drain(..) {
        let found = query.iter().find(|(_, eid, _)| eid.0 == removal.entity_id);
        let Some((entity, _, old_sprite)) = found else { continue };

        let old_sprite_clone = old_sprite.cloned();

        // Remove sprite components
        commands.entity(entity)
            .remove::<SpriteData>()
            .remove::<SpriteEnabled>()
            .remove::<Sprite>();

        // Record undo
        history.push(UndoableAction::SpriteChange {
            entity_id: removal.entity_id,
            old_sprite: old_sprite_clone,
            new_sprite: None,
        });
    }
}

/// System that syncs SpriteData changes to Bevy's Sprite rendering component.
/// Runs every frame on entities where SpriteData has changed.
/// Also updates Transform.translation.z based on sorting layer/order.
/// Preserves the existing texture_atlas if present (set by sprite sheet systems).
pub(super) fn sync_sprite_rendering(
    mut query: Query<(Entity, &SpriteData, Option<&mut Sprite>, Has<JustRestored>), Changed<SpriteData>>,
    texture_handles: Res<TextureHandleMap>,
    mut commands: Commands,
    mut transform_query: Query<&mut Transform>,
) {
    for (entity, sprite_data, existing_sprite, just_restored) in query.iter_mut() {
        // Resolve texture handle from asset ID
        let image_handle = sprite_data.texture_asset_id.as_ref()
            .and_then(|asset_id| texture_handles.0.get(asset_id))
            .cloned()
            .unwrap_or_default();

        // Preserve existing texture_atlas if present (set by sprite sheet slicing)
        let existing_atlas = existing_sprite
            .as_ref()
            .and_then(|s| s.texture_atlas.clone());

        // Default sprite size: if no texture and no custom_size, use 64x64
        let effective_custom_size = if sprite_data.custom_size.is_some() {
            sprite_data.custom_size.map(|s| Vec2::new(s[0], s[1]))
        } else if sprite_data.texture_asset_id.is_none() {
            Some(Vec2::new(DEFAULT_SPRITE_SIZE, DEFAULT_SPRITE_SIZE))
        } else {
            None
        };

        // Build and insert/update the Bevy Sprite component
        // In Bevy 0.17+, Anchor is a separate required component on Sprite.
        let bevy_sprite = Sprite {
            image: image_handle,
            color: Color::linear_rgba(
                sprite_data.color_tint[0],
                sprite_data.color_tint[1],
                sprite_data.color_tint[2],
                sprite_data.color_tint[3],
            ),
            flip_x: sprite_data.flip_x,
            flip_y: sprite_data.flip_y,
            custom_size: effective_custom_size,
            texture_atlas: existing_atlas,
            ..default()
        };

        let anchor = to_bevy_anchor(&sprite_data.anchor);
        // The object can be gone when this is applied: a game changes it in the frame of Stop.
        commands.entity(entity).try_insert((bevy_sprite, anchor));

        // Update Z position based on sorting layer and order
        if just_restored {
            continue;
        }
        let target_z = z_from_sorting(sprite_data);
        if let Ok(mut transform) = transform_query.get_mut(entity) {
            transform.translation.z = target_z;
        }
    }
}

/// System that emits sprite data when the primary selection has a SpriteData component (editor-only).
#[cfg(not(feature = "runtime"))]
pub(super) fn emit_sprite_on_selection(
    selection: Res<Selection>,
    query: Query<(&EntityId, &SpriteData), Changed<SpriteData>>,
    selection_query: Query<(&EntityId, Option<&SpriteData>)>,
    mut selection_events: MessageReader<SelectionChangedEvent>,
) {
    // Emit on selection change
    for _event in selection_events.read() {
        if let Some(primary) = selection.primary {
            if let Ok((entity_id, sprite_data)) = selection_query.get(primary) {
                events::emit_sprite_changed(&entity_id.0, sprite_data);
            }
        }
    }

    // Emit when sprite data changes on selected entity
    if let Some(primary) = selection.primary {
        if let Ok((entity_id, sprite_data)) = query.get(primary) {
            events::emit_sprite_changed(&entity_id.0, Some(sprite_data));
        }
    }
}

// ========== Project Type Systems ==========

/// System that processes pending project type changes.
/// Updates the ProjectType resource and manages Camera2d lifecycle.
///
/// Requests come from the `set_project_type` command (always `Some`) and from
/// `apply_scene_load`, which queues the scene file's `metadata.projectType` as
/// it stands so a reopened or published 2D game gets its 2D camera back
/// (#10227). `ProjectType::apply_request` decides: `Some` applies that type,
/// `None` — a scene saved before the field existed — leaves the resource as it
/// is, so a key-less scene inherits the session's dimension rather than
/// flipping the editor to 3D. Every processed request — changed or not, `Some`
/// or `None` — is reported to the web layer as `PROJECT_TYPE_CHANGED` carrying
/// the RESOURCE's value, so `spriteSlice.projectType` follows the engine
/// rather than only the AI handlers that used to be its sole writers: a store
/// that drifted (say, a `set_project_type` refused before the engine attached)
/// converges on the next load instead of staying wrong until an AI turn.
///
/// Ordered `.after(apply_scene_load)` and `.before(apply_scene_export)` in
/// `bridge/mod.rs`, so the type a load carries is applied in the same frame
/// and the export that `checkpointRecovery.matchesExpected` compares against
/// the loaded scene already reflects it.
pub(super) fn apply_project_type_changes(
    mut pending: ResMut<PendingCommands>,
    mut project_type: ResMut<ProjectType>,
    mut commands: Commands,
    camera_2d_query: Query<Entity, With<Managed2dCamera>>,
    mut camera_3d_query: Query<&mut Camera, With<crate::core::camera::EditorCamera>>,
) {
    for request in pending.set_project_type_requests.drain(..) {
        let (resolved, changed) = project_type.apply_request(request.project_type);

        if changed {
            *project_type = resolved;
            switch_cameras_for(resolved, &mut commands, &camera_2d_query, &mut camera_3d_query);
        }

        // Inside the loop — once per request, including a `None` that changed
        // nothing — and the RESOURCE rather than the request, so a key-less
        // load reports the type the session actually has. After the camera
        // work, so a 2D switch's CAMERA_2D_CHANGED has landed in the store by
        // the time the inspector flips to its 2D sections.
        events::emit_project_type_changed(*project_type);
    }
}

/// Camera lifecycle for a dimension switch: 2D disables the editor's 3D camera
/// and spawns the managed orthographic one sprites render through; 3D does the
/// reverse. Only called when the resource actually changed.
fn switch_cameras_for(
    new_type: ProjectType,
    commands: &mut Commands,
    camera_2d_query: &Query<Entity, With<Managed2dCamera>>,
    camera_3d_query: &mut Query<&mut Camera, With<crate::core::camera::EditorCamera>>,
) {
    match new_type {
        ProjectType::TwoD => {
            // Disable the 3D camera (do NOT despawn — it has Undeletable marker)
            if let Ok(mut cam) = camera_3d_query.single_mut() {
                cam.is_active = false;
            }

            // Spawn a 2D camera if none exists
            if camera_2d_query.is_empty() {
                let camera_data = Camera2dData::default();
                let scale = 1.0 / camera_data.zoom;

                commands.spawn((
                    Managed2dCamera,
                    Camera2dEnabled,
                    camera_data.clone(),
                    Camera2d,
                    Camera {
                        order: 1,
                        clear_color: ClearColorConfig::Default,
                        ..default()
                    },
                    Projection::Orthographic(OrthographicProjection {
                        scale,
                        ..OrthographicProjection::default_2d()
                    }),
                    Transform::from_xyz(0.0, 0.0, 999.9),
                ));

                events::emit_camera_2d_changed(&camera_data);
            }
        }
        ProjectType::ThreeD => {
            // Re-enable the 3D camera
            if let Ok(mut cam) = camera_3d_query.single_mut() {
                cam.is_active = true;
            }

            // Despawn the managed 2D camera when switching back to 3D
            for entity in camera_2d_query.iter() {
                commands.entity(entity).despawn();
            }
        }
    }
}

// ========== Camera 2D Systems ==========

/// System that processes pending Camera2dData updates from the bridge.
/// Applies partial updates (zoom, pixel_perfect, bounds) to the Camera2dData component.
pub(super) fn apply_camera_2d_updates(
    mut pending: ResMut<PendingCommands>,
    mut camera_query: Query<&mut Camera2dData, With<Managed2dCamera>>,
) {
    for update in pending.camera_2d_data_updates.drain(..) {
        let Ok(mut camera_data) = camera_query.single_mut() else {
            continue;
        };

        if let Some(zoom) = update.zoom {
            camera_data.zoom = zoom.max(0.01); // Prevent zero/negative zoom
        }
        if let Some(pixel_perfect) = update.pixel_perfect {
            camera_data.pixel_perfect = pixel_perfect;
        }
        if let Some(bounds) = update.bounds {
            camera_data.bounds = bounds.map(|b| CameraBounds {
                min_x: b.min_x,
                max_x: b.max_x,
                min_y: b.min_y,
                max_y: b.max_y,
            });
        }
    }
}

/// System that syncs Camera2dData changes to Bevy's Projection and Camera.
/// Runs when Camera2dData is changed on the managed 2D camera entity.
pub(super) fn sync_camera_2d_rendering(
    query: Query<
        (Entity, &Camera2dData),
        (With<Managed2dCamera>, Changed<Camera2dData>),
    >,
    mut projection_query: Query<&mut Projection>,
) {
    for (entity, camera_data) in query.iter() {
        // Sync zoom -> OrthographicProjection.scale via the Projection component
        // zoom > 1 means zoomed in (things appear bigger), so scale = 1/zoom
        if let Ok(mut projection) = projection_query.get_mut(entity) {
            if let Projection::Orthographic(ref mut ortho) = *projection {
                ortho.scale = 1.0 / camera_data.zoom.max(0.01);
            }
        }

        // Emit the updated state to the frontend
        events::emit_camera_2d_changed(camera_data);
    }
}

// ========== Sprite Sheet Systems ==========

/// System that processes pending sprite sheet updates from the bridge.
/// Inserts/updates SpriteSheetData on matching entities.
pub(super) fn apply_sprite_sheet_updates(
    mut pending: ResMut<PendingCommands>,
    mut query: Query<(Entity, &EntityId, Option<&mut SpriteSheetData>)>,
    mut commands: Commands,
) {
    for update in pending.sprite_sheet_updates.drain(..) {
        let found = query.iter_mut().find(|(_, eid, _)| eid.0 == update.entity_id);
        let Some((entity, _, existing)) = found else { continue };

        if let Some(mut existing_data) = existing {
            *existing_data = update.sprite_sheet_data;
        } else {
            commands.entity(entity).insert(update.sprite_sheet_data);
        }
    }
}

/// System that processes pending sprite sheet removals.
pub(super) fn apply_sprite_sheet_removals(
    mut pending: ResMut<PendingCommands>,
    query: Query<(Entity, &EntityId)>,
    mut commands: Commands,
    mut sprite_query: Query<&mut Sprite>,
) {
    for removal in pending.sprite_sheet_removals.drain(..) {
        let found = query.iter().find(|(_, eid)| eid.0 == removal.entity_id);
        let Some((entity, _)) = found else { continue };

        // Clear the atlas from the Sprite component
        if let Ok(mut sprite) = sprite_query.get_mut(entity) {
            sprite.texture_atlas = None;
        }
        commands.entity(entity)
            .remove::<SpriteSheetData>()
            .remove::<AtlasLayoutHandle>();
    }
}

/// System that processes pending sprite animator updates from the bridge.
/// Inserts/updates SpriteAnimatorData and ensures SpriteAnimationTimer exists.
pub(super) fn apply_sprite_animator_updates(
    mut pending: ResMut<PendingCommands>,
    mut query: Query<(Entity, &EntityId, Option<&mut SpriteAnimatorData>)>,
    mut commands: Commands,
) {
    for update in pending.sprite_animator_updates.drain(..) {
        let found = query.iter_mut().find(|(_, eid, _)| eid.0 == update.entity_id);
        let Some((entity, _, existing)) = found else { continue };

        if let Some(mut existing_data) = existing {
            *existing_data = update.animator_data;
        } else {
            commands.entity(entity)
                .insert(update.animator_data)
                .insert(SpriteAnimationTimer::default());
        }
    }
}

/// System that processes pending sprite animator removals.
pub(super) fn apply_sprite_animator_removals(
    mut pending: ResMut<PendingCommands>,
    query: Query<(Entity, &EntityId)>,
    mut commands: Commands,
) {
    for removal in pending.sprite_animator_removals.drain(..) {
        let found = query.iter().find(|(_, eid)| eid.0 == removal.entity_id);
        let Some((entity, _)) = found else { continue };

        commands.entity(entity)
            .remove::<SpriteAnimatorData>()
            .remove::<SpriteAnimationTimer>();
    }
}

/// System that processes pending animation state machine updates.
pub(super) fn apply_animation_state_machine_updates(
    mut pending: ResMut<PendingCommands>,
    mut query: Query<(Entity, &EntityId, Option<&mut AnimationStateMachineData>)>,
    mut commands: Commands,
) {
    for update in pending.animation_state_machine_updates.drain(..) {
        let found = query.iter_mut().find(|(_, eid, _)| eid.0 == update.entity_id);
        let Some((entity, _, existing)) = found else { continue };

        if let Some(mut existing_data) = existing {
            *existing_data = update.state_machine_data;
        } else {
            commands.entity(entity).insert(update.state_machine_data);
        }
    }
}

/// System that processes pending animation state machine removals.
pub(super) fn apply_animation_state_machine_removals(
    mut pending: ResMut<PendingCommands>,
    query: Query<(Entity, &EntityId)>,
    mut commands: Commands,
) {
    for removal in pending.animation_state_machine_removals.drain(..) {
        let found = query.iter().find(|(_, eid)| eid.0 == removal.entity_id);
        let Some((entity, _)) = found else { continue };

        commands.entity(entity).remove::<AnimationStateMachineData>();
    }
}

// ========== Sprite Sheet Atlas Sync ==========

/// System that builds/updates the TextureAtlas inside the Sprite from SpriteSheetData when it changes.
/// This handles the "sheet slicing" step: computing the atlas layout from grid/manual config.
pub(super) fn sync_sprite_sheet_atlas(
    query: Query<(Entity, &SpriteSheetData), Changed<SpriteSheetData>>,
    texture_handles: Res<TextureHandleMap>,
    images: Res<Assets<Image>>,
    mut atlas_layouts: ResMut<Assets<TextureAtlasLayout>>,
    mut sprite_query: Query<&mut Sprite>,
    mut commands: Commands,
) {
    for (entity, sheet_data) in query.iter() {
        // Resolve the texture handle
        let Some(image_handle) = texture_handles.0.get(&sheet_data.asset_id) else {
            continue;
        };

        let layout_handle = match &sheet_data.slice_mode {
            SliceMode::Grid { columns, rows, tile_size, padding, offset } => {
                let tile = UVec2::new(tile_size[0] as u32, tile_size[1] as u32);
                let cols = *columns;
                let rws = *rows;
                let pad = Some(UVec2::new(padding[0] as u32, padding[1] as u32));
                let off = Some(UVec2::new(offset[0] as u32, offset[1] as u32));

                let layout = TextureAtlasLayout::from_grid(tile, cols, rws, pad, off);
                atlas_layouts.add(layout)
            }
            SliceMode::Manual { regions } => {
                // For manual mode, build a custom layout from frame rects
                let mut layout = TextureAtlasLayout::new_empty(
                    // Try to get the actual image size for the atlas
                    images.get(image_handle)
                        .map(|img| img.size())
                        .unwrap_or(UVec2::new(1024, 1024)),
                );

                for region in regions {
                    layout.add_texture(URect::new(
                        region.x as u32,
                        region.y as u32,
                        (region.x + region.width) as u32,
                        (region.y + region.height) as u32,
                    ));
                }

                atlas_layouts.add(layout)
            }
        };

        // Store the layout handle as a component for reference
        commands.entity(entity).try_insert(AtlasLayoutHandle(layout_handle.clone()));

        // Set the texture_atlas on the Sprite component
        if let Ok(mut sprite) = sprite_query.get_mut(entity) {
            sprite.texture_atlas = Some(TextureAtlas {
                layout: layout_handle,
                index: 0,
            });
        }
    }
}

// ========== Frame Timing System ==========

/// System that advances sprite animation frames based on delta time.
/// Runs every frame on entities that have an active SpriteAnimatorData + SpriteSheetData.
/// Mutates `Sprite.texture_atlas.index` to show the correct frame.
pub(super) fn animate_sprite_frames(
    time: Res<Time>,
    mut query: Query<(
        &mut SpriteAnimatorData,
        &SpriteSheetData,
        &mut SpriteAnimationTimer,
        &mut Sprite,
    )>,
) {
    let dt = time.delta_secs();

    for (mut animator, sheet, mut timer, mut sprite) in query.iter_mut() {
        // Only animate if playing and a clip is selected
        if !animator.playing {
            continue;
        }
        let Some(clip_name) = &animator.current_clip else {
            continue;
        };
        let Some(clip) = sheet.clips.get(clip_name) else {
            continue;
        };
        if clip.frames.is_empty() {
            continue;
        }

        // Need a texture_atlas on the sprite to animate
        let Some(atlas) = sprite.texture_atlas.as_mut() else {
            continue;
        };

        // Determine the duration for the current frame
        let current_frame_in_clip = animator.frame_index.min(clip.frames.len() - 1);
        let frame_dur = match &clip.frame_durations {
            FrameDuration::Uniform { duration } => *duration,
            FrameDuration::PerFrame { durations } => {
                durations.get(current_frame_in_clip).copied().unwrap_or(0.1)
            }
        };

        // Accumulate time (adjusted by speed)
        timer.elapsed += dt * animator.speed;

        // Check if we need to advance frames
        if frame_dur > 0.0 && timer.elapsed >= frame_dur {
            timer.elapsed -= frame_dur;

            // Calculate next frame index within the clip
            let num_clip_frames = clip.frames.len();
            let next_frame = if clip.ping_pong {
                // Ping-pong: reverse direction at boundaries
                if timer.forward {
                    if current_frame_in_clip + 1 >= num_clip_frames {
                        timer.forward = false;
                        current_frame_in_clip.saturating_sub(1)
                    } else {
                        current_frame_in_clip + 1
                    }
                } else if current_frame_in_clip == 0 {
                    timer.forward = true;
                    1.min(num_clip_frames - 1)
                } else {
                    current_frame_in_clip - 1
                }
            } else if clip.looping {
                (current_frame_in_clip + 1) % num_clip_frames
            } else {
                // Non-looping: clamp at last frame
                (current_frame_in_clip + 1).min(num_clip_frames - 1)
            };

            // Map clip frame index to the atlas index
            let atlas_index = clip.frames.get(next_frame).copied().unwrap_or(0);
            atlas.index = atlas_index;

            // Write back the frame index so it's accurate for queries
            animator.frame_index = next_frame;
        }
    }
}

// ========== Animation State Machine System ==========

/// System that evaluates the animation state machine and updates the animator's current clip.
/// Checks transition conditions and switches states when conditions are met.
pub(super) fn evaluate_animation_state_machine(
    mut query: Query<(
        &mut AnimationStateMachineData,
        &mut SpriteAnimatorData,
    )>,
) {
    for (mut state_machine, mut animator) in query.iter_mut() {
        let current_state = state_machine.current_state.clone();
        if current_state.is_empty() {
            continue;
        }

        // Find the first valid transition from the current state
        let mut next_state: Option<String> = None;
        let mut consumed_trigger: Option<String> = None;

        for transition in &state_machine.transitions {
            if transition.from_state != current_state {
                continue;
            }

            let condition_met = match &transition.condition {
                TransitionCondition::Always => true,
                TransitionCondition::ParamBool { name, value } => {
                    state_machine.parameters.get(name).map_or(false, |p| {
                        matches!(p, AnimParam::Bool { value: v } if *v == *value)
                    })
                }
                TransitionCondition::ParamFloat { name, op, threshold } => {
                    state_machine.parameters.get(name).map_or(false, |p| {
                        if let AnimParam::Float { value } = p {
                            match op {
                                FloatOp::Greater => *value > *threshold,
                                FloatOp::Less => *value < *threshold,
                                FloatOp::Equal => (*value - *threshold).abs() < f32::EPSILON,
                            }
                        } else {
                            false
                        }
                    })
                }
                TransitionCondition::ParamTrigger { name } => {
                    let triggered = state_machine.parameters.get(name).map_or(false, |p| {
                        matches!(p, AnimParam::Trigger { value: true })
                    });
                    if triggered {
                        consumed_trigger = Some(name.clone());
                    }
                    triggered
                }
            };

            if condition_met {
                next_state = Some(transition.to_state.clone());
                break;
            }
        }

        // Consume trigger (reset to false after evaluation)
        if let Some(trigger_name) = consumed_trigger {
            if let Some(param) = state_machine.parameters.get_mut(&trigger_name) {
                *param = AnimParam::Trigger { value: false };
            }
        }

        // Transition to the new state
        if let Some(new_state) = next_state {
            state_machine.current_state = new_state.clone();

            // Look up the clip name for this state
            if let Some(clip_name) = state_machine.states.get(&new_state) {
                animator.current_clip = Some(clip_name.clone());
                animator.frame_index = 0;
                animator.playing = true;
            }
        } else {
            // Ensure the animator is playing the clip for the current state
            if let Some(clip_name) = state_machine.states.get(&current_state) {
                if animator.current_clip.as_ref() != Some(clip_name) {
                    animator.current_clip = Some(clip_name.clone());
                    animator.frame_index = 0;
                    animator.playing = true;
                }
            }
        }
    }
}

// ========== Tilemap Systems ==========

/// System that processes pending tilemap data updates from the bridge.
/// Inserts/updates TilemapData and TilemapEnabled on matching entities.
pub(super) fn apply_tilemap_data_updates(
    mut pending: ResMut<PendingCommands>,
    mut query: Query<(Entity, &EntityId, Option<&mut TilemapData>)>,
    mut commands: Commands,
    mut history: ResMut<HistoryStack>,
) {
    for update in pending.tilemap_data_updates.drain(..) {
        let found = query.iter_mut().find(|(_, eid, _)| eid.0 == update.entity_id);
        let Some((entity, _, existing)) = found else { continue };

        let old_tilemap = existing.as_deref().cloned();

        if let Some(mut existing_data) = existing {
            *existing_data = update.tilemap_data.clone();
        } else {
            commands.entity(entity)
                .insert(update.tilemap_data.clone())
                .insert(TilemapEnabled)
                .insert(TilemapRenderState::default());
        }

        // Record undo
        history.push(UndoableAction::TilemapChange {
            entity_id: update.entity_id,
            old_tilemap,
            new_tilemap: Some(update.tilemap_data),
        });
    }
}

/// System that processes pending tilemap data removals from the bridge.
pub(super) fn apply_tilemap_data_removals(
    mut pending: ResMut<PendingCommands>,
    query: Query<(Entity, &EntityId, Option<&TilemapData>)>,
    tile_entities: Query<Entity, With<TileEntity>>,
    children_query: Query<&Children>,
    mut commands: Commands,
    mut history: ResMut<HistoryStack>,
) {
    for removal in pending.tilemap_data_removals.drain(..) {
        let found = query.iter().find(|(_, eid, _)| eid.0 == removal.entity_id);
        let Some((entity, _, old_tilemap)) = found else { continue };

        let old_tilemap_clone = old_tilemap.cloned();

        // Despawn child tile entities
        if let Ok(children) = children_query.get(entity) {
            for child in children.iter() {
                if tile_entities.contains(child) {
                    commands.entity(child).despawn();
                }
            }
        }

        commands.entity(entity)
            .remove::<TilemapData>()
            .remove::<TilemapEnabled>()
            .remove::<TilemapRenderState>();

        // Record undo
        history.push(UndoableAction::TilemapChange {
            entity_id: removal.entity_id,
            old_tilemap: old_tilemap_clone,
            new_tilemap: None,
        });
    }
}

/// Compute a simple hash of the tilemap data for change detection.
fn tilemap_data_hash(data: &TilemapData, tileset: Option<&TilesetData>) -> u64 {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    let mut hasher = DefaultHasher::new();
    // Hash structural properties
    data.tileset_asset_id.hash(&mut hasher);
    data.tile_size[0].hash(&mut hasher);
    data.tile_size[1].hash(&mut hasher);
    data.map_size[0].hash(&mut hasher);
    data.map_size[1].hash(&mut hasher);
    data.layers.len().hash(&mut hasher);
    for layer in &data.layers {
        layer.name.hash(&mut hasher);
        layer.visible.hash(&mut hasher);
        layer.is_collision.hash(&mut hasher);
        // Hash a sample of tile data to detect changes
        for tile in &layer.tiles {
            tile.hash(&mut hasher);
        }
    }
    if let Some(tileset) = tileset {
        tileset.grid_size.hash(&mut hasher);
        tileset.spacing.hash(&mut hasher);
        tileset.margin.hash(&mut hasher);
    }
    hasher.finish()
}

/// System that renders tilemap data as child sprite entities.
/// When TilemapData changes (detected via hash), despawns old tile children and rebuilds.
/// Each visible tile becomes a Sprite child with a TextureAtlas index.
pub(super) fn sync_tilemap_rendering(
    mut tilemap_query: Query<
        (Entity, &TilemapData, &mut TilemapRenderState),
        With<TilemapEnabled>,
    >,
    tile_entities: Query<Entity, With<TileEntity>>,
    children_query: Query<&Children>,
    tilesets: Res<TilesetRegistry>,
    texture_handles: Res<TextureHandleMap>,
    mut atlas_layouts: ResMut<Assets<TextureAtlasLayout>>,
    mut commands: Commands,
    transform_query: Query<&Transform>,
) {
    for (tilemap_entity, tilemap_data, mut render_state) in tilemap_query.iter_mut() {
        let tileset_opt = tilesets.0.get(&tilemap_data.tileset_asset_id);
        let current_hash = tilemap_data_hash(tilemap_data, tileset_opt);
        if current_hash == render_state.last_hash {
            continue;
        }
        render_state.last_hash = current_hash;

        // Despawn old tile children
        if let Ok(children) = children_query.get(tilemap_entity) {
            for child in children.iter() {
                if tile_entities.contains(child) {
                    commands.entity(child).despawn();
                }
            }
        }

        // Resolve tileset texture handle from the tilemap's tileset_asset_id
        let Some(image_handle) = texture_handles.0.get(&tilemap_data.tileset_asset_id) else {
            continue;
        };

        // Calculate atlas columns/rows from tileset or tilemap data
        let tile_w = tilemap_data.tile_size[0];
        let tile_h = tilemap_data.tile_size[1];

        // Compute atlas grid from tileset if available, otherwise estimate
        let (atlas_cols, atlas_rows) = if let Some(ts) = tileset_opt {
            (ts.grid_size[0], ts.grid_size[1])
        } else {
            // Fallback: assume a reasonable default
            (16u32, 16u32)
        };

        let spacing = tileset_opt.map(|ts| ts.spacing).unwrap_or(0);
        let margin = tileset_opt.map(|ts| ts.margin).unwrap_or(0);

        // Build the atlas layout
        let layout = TextureAtlasLayout::from_grid(
            UVec2::new(tile_w, tile_h),
            atlas_cols,
            atlas_rows,
            Some(UVec2::new(spacing, spacing)),
            Some(UVec2::new(margin, margin)),
        );
        let layout_handle = atlas_layouts.add(layout);

        let map_w = tilemap_data.map_size[0] as i32;
        let map_h = tilemap_data.map_size[1] as i32;

        // Get the tilemap entity's world position for offset calculation
        let tilemap_z = transform_query.get(tilemap_entity)
            .map(|t| t.translation.z)
            .unwrap_or(0.0);

        // Base Z for tilemap layers. Layer 0 starts at the entity's Z, each layer adds 0.01.
        let base_z = tilemap_z;

        let mut tiles = Vec::new();
        for (layer_idx, layer) in tilemap_data.layers.iter().enumerate() {
            if !layer.visible {
                continue;
            }

            let layer_z = base_z + (layer_idx as f32 * 0.01);
            let alpha = layer.opacity;

            for row in 0..map_h {
                for col in 0..map_w {
                    let tile_index = (row * map_w + col) as usize;
                    let Some(tile_id) = layer.tiles.get(tile_index).copied().flatten() else {
                        continue;
                    };

                    // Compute world position relative to the tilemap entity.
                    // The tile positions are offsets from the tilemap entity's Transform.
                    let (x, y) = match tilemap_data.origin {
                        TilemapOrigin::TopLeft => {
                            // X increases right, Y decreases down
                            (
                                col as f32 * tile_w as f32,
                                -(row as f32 * tile_h as f32),
                            )
                        }
                        TilemapOrigin::Center => {
                            // Center the map
                            let half_w = (map_w as f32 * tile_w as f32) / 2.0;
                            let half_h = (map_h as f32 * tile_h as f32) / 2.0;
                            (
                                col as f32 * tile_w as f32 - half_w + (tile_w as f32 / 2.0),
                                -(row as f32 * tile_h as f32) + half_h - (tile_h as f32 / 2.0),
                            )
                        }
                    };

                    let tile_sprite = Sprite {
                        image: image_handle.clone(),
                        color: Color::linear_rgba(1.0, 1.0, 1.0, alpha),
                        custom_size: Some(Vec2::new(tile_w as f32, tile_h as f32)),
                        texture_atlas: Some(TextureAtlas {
                            layout: layout_handle.clone(),
                            index: tile_id as usize,
                        }),
                        ..default()
                    };

                    tiles.push((
                        TileEntity,
                        tile_sprite,
                        Transform::from_xyz(x, y, layer_z),
                    ));
                }
            }
        }
        // The tilemap can be gone when this is applied. Tiles without it would stay.
        commands.entity(tilemap_entity).queue_silenced(move |mut map: EntityWorldMut| {
            for tile in tiles {
                map.with_child(tile);
            }
        });
    }
}

// ========== Tile Paint / Erase / Fill Systems ==========

/// System that applies pending paint_tile requests: sets a single tile in a TilemapData layer.
pub(super) fn apply_paint_tile_requests(
    mut pending: ResMut<PendingCommands>,
    mut query: Query<(&EntityId, &mut TilemapData)>,
) {
    for request in pending.paint_tile_requests.drain(..) {
        let found = query.iter_mut().find(|(eid, _)| eid.0 == request.entity_id);
        let Some((_, mut tilemap_data)) = found else { continue };

        let map_w = tilemap_data.map_size[0] as usize;
        let map_h = tilemap_data.map_size[1] as usize;

        if request.layer >= tilemap_data.layers.len() {
            continue;
        }
        let tiles_len = tilemap_data.layers[request.layer].tiles.len();
        let Some(tile_index) = tile_flat_index(request.x, request.y, map_w, map_h, tiles_len)
        else {
            continue;
        };
        tilemap_data.layers[request.layer].tiles[tile_index] = Some(request.tile_index);
    }
}

/// System that applies pending erase_tile requests: clears a single tile in a TilemapData layer.
pub(super) fn apply_erase_tile_requests(
    mut pending: ResMut<PendingCommands>,
    mut query: Query<(&EntityId, &mut TilemapData)>,
) {
    for request in pending.erase_tile_requests.drain(..) {
        let found = query.iter_mut().find(|(eid, _)| eid.0 == request.entity_id);
        let Some((_, mut tilemap_data)) = found else { continue };

        let map_w = tilemap_data.map_size[0] as usize;
        let map_h = tilemap_data.map_size[1] as usize;

        if request.layer >= tilemap_data.layers.len() {
            continue;
        }
        let tiles_len = tilemap_data.layers[request.layer].tiles.len();
        let Some(tile_index) = tile_flat_index(request.x, request.y, map_w, map_h, tiles_len)
        else {
            continue;
        };
        tilemap_data.layers[request.layer].tiles[tile_index] = None;
    }
}

/// System that applies pending fill_tiles requests: batch-sets tiles in a TilemapData layer.
pub(super) fn apply_fill_tiles_requests(
    mut pending: ResMut<PendingCommands>,
    mut query: Query<(&EntityId, &mut TilemapData)>,
) {
    for request in pending.fill_tiles_requests.drain(..) {
        let found = query.iter_mut().find(|(eid, _)| eid.0 == request.entity_id);
        let Some((_, mut tilemap_data)) = found else { continue };

        let map_w = tilemap_data.map_size[0] as usize;
        let map_h = tilemap_data.map_size[1] as usize;
        let layer_count = tilemap_data.layers.len();

        if request.layer >= layer_count {
            continue;
        }

        let tiles_len = tilemap_data.layers[request.layer].tiles.len();
        for placement in &request.tiles {
            // Bounds AND checked arithmetic live in `core::tilemap`; see
            // `tile_flat_index` for why a bare `y * map_w + x` is unsafe here.
            let Some(tile_index) =
                tile_flat_index(placement.x, placement.y, map_w, map_h, tiles_len)
            else {
                continue;
            };
            // `placement.tile_index` is already `Option<u32>`: `None` erases,
            // so one `fill_tiles` covers a rectangular clear (PF-1181).
            tilemap_data.layers[request.layer].tiles[tile_index] = placement.tile_index;
        }
    }
}

/// System that applies pending `set_tile_collision_shape` requests: authors one
/// cell's collision silhouette on a TilemapData layer.
///
/// Unlike `apply_paint_tile_requests`, this one records undo and re-reports to
/// the browser, matching `apply_tilemap_data_updates`:
///
/// - It pushes `TilemapChange` so the edit is undoable through the same arm the
///   full-replace path uses (no new undo arm, and — critically — no sibling
///   `*Enabled` marker: the whole `TilemapData` is snapshotted, so undo restores
///   the exact prior shapes without touching `TilemapEnabled`).
/// - It emits `TILEMAP_CHANGED` so the Zustand mirror updates even when the edit
///   originates from a script (`forge.tilemap.setCollisionShape`), where the
///   store never optimistically applied it, and even when the tilemap entity is
///   not the selected one — the selection-emit systems only cover the selection.
///
/// Invalid coordinates and unchanged effective shapes write nothing, preserve
/// undo/redo history, and produce no update event.
pub(super) fn apply_set_tile_collision_shape_requests(
    mut pending: ResMut<PendingCommands>,
    mut query: Query<(&EntityId, &mut TilemapData)>,
    mut history: ResMut<HistoryStack>,
) {
    for request in pending.set_tile_collision_shape_requests.drain(..) {
        let found = query.iter_mut().find(|(eid, _)| eid.0 == request.entity_id);
        let Some((_, mut tilemap_data)) = found else { continue };

        if apply_tile_collision_shape_edit(
            &mut tilemap_data,
            &request.entity_id,
            request.layer,
            request.x,
            request.y,
            request.shape,
            &mut history,
        ) {
            events::emit_tilemap_changed(&request.entity_id, Some(&tilemap_data));
        }
    }
}

/// System that applies pending `paint_terrain_region` requests, and answers each one.
///
/// The rules are in `core::tilemap`. As above, the browser is told of the whole map, because
/// the request can come from a script or name an object that is not selected.
pub(super) fn apply_paint_terrain_region_requests(
    mut pending: ResMut<PendingCommands>,
    mut query: Query<(&EntityId, &mut TilemapData)>,
    tilesets: Res<TilesetRegistry>,
    mut history: ResMut<HistoryStack>,
) {
    for request in pending.paint_terrain_region_requests.drain(..) {
        let result = match query.iter_mut().find(|(eid, _)| eid.0 == request.entity_id) {
            Some((_, mut tilemap)) => {
                let tileset = tilesets.0.get(&tilemap.tileset_asset_id);
                let result = paint_terrain_region(&mut tilemap, tileset, &request, &mut history);
                if result.as_ref().is_ok_and(|changed| *changed > 0) {
                    events::emit_tilemap_changed(&request.entity_id, Some(&tilemap));
                }
                result
            }
            None => Err(format!("There is no tilemap on object '{}'", request.entity_id)),
        };
        events::emit_terrain_painted(&request.entity_id, request.request_id.as_deref(), result);
    }
}

// ========== Animated Tiles System ==========

/// System that advances tile animation frames.
/// This is a placeholder — TilemapData stores static tile indices for now.
/// If TileMetadata with animation data is added in the future, this system
/// would be expanded to advance per-tile frame indices based on elapsed time.
pub(super) fn animate_tilemap_tiles(
    _time: Res<Time>,
    _query: Query<(&EntityId, &mut TilemapData), With<TilemapEnabled>>,
) {
    // Currently TilemapLayer.tiles stores direct atlas indices (Option<u32>).
    // Animated tiles would require a separate AnimatedTileData component or
    // a TilemapLayer.animated_tiles HashMap<(x,y), AnimatedTileState>.
    // This system exists as the registration hook; the body is a no-op until
    // that data structure is added.
}

// ========== Grid 2D System ==========

/// System that processes pending set_grid_2d requests and updates the Grid2dConfig resource.
pub(super) fn apply_set_grid_2d_requests(
    mut pending: ResMut<PendingCommands>,
    mut grid_config: ResMut<Grid2dConfig>,
) {
    for request in pending.set_grid_2d_requests.drain(..) {
        grid_config.visible = request.visible;
        grid_config.cell_size = request.cell_size;
        grid_config.color = request.color;
    }
}

/// System that renders the 2D editor grid using Bevy gizmos.
/// Only runs in editor mode (not in runtime builds).
#[cfg(not(feature = "runtime"))]
pub(super) fn render_2d_grid(
    grid_config: Res<Grid2dConfig>,
    camera_query: Query<(&Camera2dData, &Transform), With<Managed2dCamera>>,
    mut gizmos: Gizmos,
) {
    if !grid_config.visible {
        return;
    }

    let Ok((camera_data, cam_transform)) = camera_query.single() else {
        return;
    };

    let cell = grid_config.cell_size.max(1.0);
    let [r, g, b, a] = grid_config.color;
    let color = Color::linear_rgba(r, g, b, a);

    // Calculate visible area based on camera zoom and position
    // Default viewport size approximation: 1280x720 logical pixels
    let viewport_w = 1280.0;
    let viewport_h = 720.0;
    let scale = 1.0 / camera_data.zoom.max(0.01);
    let half_w = viewport_w * scale / 2.0;
    let half_h = viewport_h * scale / 2.0;

    let cx = cam_transform.translation.x;
    let cy = cam_transform.translation.y;

    let left = cx - half_w;
    let right = cx + half_w;
    let bottom = cy - half_h;
    let top = cy + half_h;

    // Snap grid start to cell boundary
    let start_x = (left / cell).floor() * cell;
    let start_y = (bottom / cell).floor() * cell;

    // Draw vertical lines
    let mut x = start_x;
    while x <= right {
        gizmos.line_2d(Vec2::new(x, bottom), Vec2::new(x, top), color);
        x += cell;
    }

    // Draw horizontal lines
    let mut y = start_y;
    while y <= top {
        gizmos.line_2d(Vec2::new(left, y), Vec2::new(right, y), color);
        y += cell;
    }
}

/// System that answers `get_sprite` and `get_camera_2d` reads (editor-only).
///
/// Both names were routed AND armed, and then dropped on the floor:
/// `process_query_requests` sorted them into its `handled` bucket behind empty
/// arms commented "handled separately", and no separate system existed. A
/// query that is never answered is indistinguishable from one whose entity has
/// no data, so nothing surfaced it (PF-1181/PF-1194).
///
/// The replies go out on the existing `SPRITE_CHANGED` / `CAMERA_2D_CHANGED`
/// channels, which `web/src/hooks/events/spriteEvents.ts` already handles,
/// rather than inventing a second wire shape per read.
pub(super) fn handle_sprite_and_camera2d_queries(
    mut pending: ResMut<PendingCommands>,
    sprite_query: Query<(&EntityId, Option<&SpriteData>)>,
    camera_query: Query<&Camera2dData, With<Managed2dCamera>>,
) {
    use crate::core::pending_commands::QueryRequest;

    let requests = pending
        .take_queries(|r| matches!(r, QueryRequest::SpriteState { .. } | QueryRequest::Camera2dState));

    for request in requests {
        match request {
            QueryRequest::SpriteState { entity_id } => {
                // Only answer for an entity that exists. `sprite: None` is the
                // engine saying "this entity has no sprite", and the browser
                // handler clears its copy on it — emitting that for an unknown
                // id would let a typo wipe a real sprite from the store.
                if let Some((_, sprite)) = sprite_query.iter().find(|(eid, _)| eid.0 == entity_id) {
                    events::emit_sprite_changed(&entity_id, sprite);
                }
            }
            QueryRequest::Camera2dState => {
                if let Ok(camera_data) = camera_query.single() {
                    events::emit_camera_2d_changed(camera_data);
                }
            }
            _ => {}
        }
    }
}

/// System that handles sprite sheet state queries.
pub(super) fn handle_sprite_sheet_state_queries(
    mut pending: ResMut<PendingCommands>,
    query: Query<(&EntityId, Option<&SpriteSheetData>)>,
) {
    use crate::core::pending_commands::QueryRequest;

    let requests = pending.take_queries(|req| matches!(req, QueryRequest::SpriteSheetState { .. }));

    for request in requests {
        if let QueryRequest::SpriteSheetState { entity_id } = &request {
            #[derive(serde::Serialize)]
            #[serde(rename_all = "camelCase")]
            struct SpriteSheetStateResponse {
                entity_id: String,
                has_sprite_sheet: bool,
                asset_id: Option<String>,
                total_frames: usize,
                clip_names: Vec<String>,
            }

            let mut found = false;
            for (eid, sheet_data) in query.iter() {
                if eid.0 == *entity_id {
                    found = true;
                    let response = if let Some(sheet) = sheet_data {
                        let total_frames = match &sheet.slice_mode {
                            SliceMode::Grid { columns, rows, .. } => (*columns * *rows) as usize,
                            SliceMode::Manual { regions } => regions.len(),
                        };
                        SpriteSheetStateResponse {
                            entity_id: entity_id.clone(),
                            has_sprite_sheet: true,
                            asset_id: Some(sheet.asset_id.clone()),
                            total_frames,
                            clip_names: sheet.clips.keys().cloned().collect(),
                        }
                    } else {
                        SpriteSheetStateResponse {
                            entity_id: entity_id.clone(),
                            has_sprite_sheet: false,
                            asset_id: None,
                            total_frames: 0,
                            clip_names: vec![],
                        }
                    };

                    super::events::emit_event("QUERY_SPRITE_SHEET_STATE", &response);
                    break;
                }
            }

            if !found {
                // Emit a not-found response so the client-side promise resolves
                // instead of hanging indefinitely.
                let response = SpriteSheetStateResponse {
                    entity_id: entity_id.clone(),
                    has_sprite_sheet: false,
                    asset_id: None,
                    total_frames: 0,
                    clip_names: vec![],
                };
                super::events::emit_event("QUERY_SPRITE_SHEET_STATE", &response);
            }
        }
    }
}

/// System that handles sprite animator state queries.
pub(super) fn handle_sprite_animator_state_queries(
    mut pending: ResMut<PendingCommands>,
    query: Query<(&EntityId, Option<&SpriteAnimatorData>, Option<&AnimationStateMachineData>)>,
) {
    use crate::core::pending_commands::QueryRequest;

    let requests = pending.take_queries(|req| matches!(req, QueryRequest::SpriteAnimatorState { .. }));

    for request in requests {
        if let QueryRequest::SpriteAnimatorState { entity_id } = &request {
            #[derive(serde::Serialize)]
            #[serde(rename_all = "camelCase")]
            struct SpriteAnimatorStateResponse {
                entity_id: String,
                has_animator: bool,
                current_clip: Option<String>,
                frame_index: usize,
                playing: bool,
                speed: f32,
                current_state: Option<String>,
                available_states: Vec<String>,
            }

            let mut found = false;
            for (eid, animator_data, state_machine) in query.iter() {
                if eid.0 == *entity_id {
                    found = true;
                    let response = if let Some(animator) = animator_data {
                        let (current_state, available_states) = if let Some(sm) = state_machine {
                            (
                                Some(sm.current_state.clone()),
                                sm.states.keys().cloned().collect(),
                            )
                        } else {
                            (None, vec![])
                        };
                        SpriteAnimatorStateResponse {
                            entity_id: entity_id.clone(),
                            has_animator: true,
                            current_clip: animator.current_clip.clone(),
                            frame_index: animator.frame_index,
                            playing: animator.playing,
                            speed: animator.speed,
                            current_state,
                            available_states,
                        }
                    } else {
                        SpriteAnimatorStateResponse {
                            entity_id: entity_id.clone(),
                            has_animator: false,
                            current_clip: None,
                            frame_index: 0,
                            playing: false,
                            speed: 1.0,
                            current_state: None,
                            available_states: vec![],
                        }
                    };

                    super::events::emit_event("QUERY_SPRITE_ANIMATOR_STATE", &response);
                    break;
                }
            }

            if !found {
                let response = SpriteAnimatorStateResponse {
                    entity_id: entity_id.clone(),
                    has_animator: false,
                    current_clip: None,
                    frame_index: 0,
                    playing: false,
                    speed: 1.0,
                    current_state: None,
                    available_states: vec![],
                };
                super::events::emit_event("QUERY_SPRITE_ANIMATOR_STATE", &response);
            }
        }
    }
}

/// System that emits tilemap data when the primary selection has a TilemapData component (editor-only).
#[cfg(not(feature = "runtime"))]
pub(super) fn emit_tilemap_on_selection(
    selection: Res<Selection>,
    query: Query<(&EntityId, &TilemapData), Changed<TilemapData>>,
    selection_query: Query<(&EntityId, Option<&TilemapData>)>,
    mut selection_events: MessageReader<SelectionChangedEvent>,
) {
    // Emit on selection change
    for _event in selection_events.read() {
        if let Some(primary) = selection.primary {
            if let Ok((entity_id, tilemap_data)) = selection_query.get(primary) {
                events::emit_tilemap_changed(&entity_id.0, tilemap_data);
            }
        }
    }

    // Emit when tilemap data changes on selected entity
    if let Some(primary) = selection.primary {
        if let Ok((entity_id, tilemap_data)) = query.get(primary) {
            events::emit_tilemap_changed(&entity_id.0, Some(tilemap_data));
        }
    }
}

// ========== Sorting Layer Systems ==========

/// System that processes pending set_sorting_layers requests from the bridge.
/// Updates the SortingLayerConfig resource.
pub(super) fn apply_set_sorting_layers(
    mut pending: ResMut<PendingCommands>,
    mut config: ResMut<SortingLayerConfig>,
) {
    for request in pending.set_sorting_layers_requests.drain(..) {
        config.layers = request.layers;
    }
}

// ========== Tileset CRUD Systems ==========

/// System that processes pending set_tileset requests from the bridge.
/// Inserts or updates tileset metadata by its atlas asset id.
pub(super) fn apply_set_tileset_requests(
    mut pending: ResMut<PendingCommands>,
    mut tilesets: ResMut<TilesetRegistry>,
) {
    for request in pending.set_tileset_requests.drain(..) {
        tilesets.insert(request.tileset_data);
    }
}

/// System that processes pending remove_tileset requests from the bridge.
/// Removes tileset metadata by atlas asset id.
pub(super) fn apply_remove_tileset_requests(
    mut pending: ResMut<PendingCommands>,
    mut tilesets: ResMut<TilesetRegistry>,
) {
    for request in pending.remove_tileset_requests.drain(..) {
        tilesets.remove(&request.asset_id);
    }
}

// ========== Camera 2D Play-Mode Systems ==========

/// System that clamps camera 2D translation within configured bounds during play mode.
/// Runs in PlaySystemSet only.
pub(super) fn clamp_camera_2d_bounds(
    mut query: Query<(&Camera2dData, &mut Transform), With<Managed2dCamera>>,
) {
    for (cam, mut transform) in query.iter_mut() {
        if let Some(bounds) = &cam.bounds {
            transform.translation.x = transform.translation.x.clamp(bounds.min_x, bounds.max_x);
            transform.translation.y = transform.translation.y.clamp(bounds.min_y, bounds.max_y);
        }
    }
}

/// System that snaps sprite positions to whole pixel values when pixel_perfect is enabled.
/// Runs in PlaySystemSet only.
pub(super) fn apply_pixel_perfect_snapping(
    camera_query: Query<&Camera2dData, With<Managed2dCamera>>,
    mut sprite_query: Query<&mut Transform, With<SpriteData>>,
) {
    let pixel_perfect = camera_query.iter().any(|c| c.pixel_perfect);
    if pixel_perfect {
        for mut transform in sprite_query.iter_mut() {
            transform.translation.x = transform.translation.x.round();
            transform.translation.y = transform.translation.y.round();
        }
    }
}

/// System that syncs SpriteData Z with SortingLayerConfig during play mode.
/// Re-runs z_from_sorting whenever the config changes.
pub(super) fn sync_sprite_z_with_sorting_config(
    config: Res<SortingLayerConfig>,
    mut query: Query<(&SpriteData, &mut Transform)>,
) {
    if !config.is_changed() {
        return;
    }
    for (sprite_data, mut transform) in query.iter_mut() {
        transform.translation.z = z_from_sorting_with_config(sprite_data, Some(&config));
    }
}
