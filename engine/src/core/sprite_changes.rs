//! What the commands change on a sprite, its animation and its tilemap.

use bevy::prelude::*;

use super::entity_id::find_entity;
use super::history::{HistoryStack, UndoableAction};
use super::pending::*;
use super::sprite::{
    AnimationStateMachineData, SpriteAnchor, SpriteAnimationTimer, SpriteAnimatorData, SpriteData, SpriteEnabled,
    SpriteSheetData,
};
use super::tilemap::{TilemapData, TilemapEnabled};

/// Set and remove sprites, sheets, animators, state machines and tilemaps in the order in
/// which the changes were sent, so that the last one counts (#10832).
///
/// Returns the objects that changed.
pub fn apply_sprite_changes(world: &mut World) -> Vec<Entity> {
    let pending = &mut *world.resource_mut::<PendingCommands>();
    let changes = std::mem::take(&mut pending.sprite_changes);
    let mut changed = Vec::new();
    for change in changes {
        let (SpriteChange::Set(SpriteDataUpdate { entity_id, .. })
        | SpriteChange::Remove(SpriteRemoval { entity_id })
        | SpriteChange::SetSheet(SpriteSheetUpdate { entity_id, .. })
        | SpriteChange::RemoveSheet(SpriteSheetRemoval { entity_id })
        | SpriteChange::SetAnimator(SpriteAnimatorUpdate { entity_id, .. })
        | SpriteChange::RemoveAnimator(SpriteAnimatorRemoval { entity_id })
        | SpriteChange::SetStateMachine(AnimationStateMachineUpdate { entity_id, .. })
        | SpriteChange::RemoveStateMachine(AnimationStateMachineRemoval { entity_id })
        | SpriteChange::SetTilemap(TilemapDataUpdate { entity_id, .. })
        | SpriteChange::RemoveTilemap(TilemapDataRemoval { entity_id })) = &change;
        let entity_id = entity_id.clone();
        let Some(entity) = find_entity(world, &entity_id) else { continue };
        let mut object = world.entity_mut(entity);
        changed.push(entity);

        let step = match change {
            SpriteChange::Set(update) => {
                let Some(mut sprite) = object.get_mut::<SpriteData>() else { continue };
                let old_sprite = Some(sprite.clone());
                set_sprite(&mut sprite, update);
                UndoableAction::SpriteChange { entity_id, old_sprite, new_sprite: Some(sprite.clone()) }
            }
            SpriteChange::Remove(_) => {
                let Some(old_sprite) = object.take::<SpriteData>() else { continue };
                object.remove::<(SpriteEnabled, Sprite)>();
                UndoableAction::SpriteChange { entity_id, old_sprite: Some(old_sprite), new_sprite: None }
            }
            SpriteChange::SetSheet(update) => {
                object.insert(update.sprite_sheet_data);
                continue;
            }
            SpriteChange::RemoveSheet(_) => {
                object.remove::<SpriteSheetData>();
                continue;
            }
            SpriteChange::SetAnimator(update) => {
                object.insert(update.animator_data).insert_if_new(SpriteAnimationTimer::default());
                continue;
            }
            SpriteChange::RemoveAnimator(_) => {
                object.remove::<(SpriteAnimatorData, SpriteAnimationTimer)>();
                continue;
            }
            SpriteChange::SetStateMachine(update) => {
                object.insert(update.state_machine_data);
                continue;
            }
            SpriteChange::RemoveStateMachine(_) => {
                object.remove::<AnimationStateMachineData>();
                continue;
            }
            SpriteChange::SetTilemap(update) => {
                let old_tilemap = object.get::<TilemapData>().cloned();
                object.insert(update.tilemap_data.clone());
                if old_tilemap.is_none() {
                    object.insert(TilemapEnabled);
                }
                UndoableAction::TilemapChange { entity_id, old_tilemap, new_tilemap: Some(update.tilemap_data) }
            }
            SpriteChange::RemoveTilemap(_) => {
                let Some(old_tilemap) = object.take::<TilemapData>() else { continue };
                object.remove::<TilemapEnabled>();
                UndoableAction::TilemapChange { entity_id, old_tilemap: Some(old_tilemap), new_tilemap: None }
            }
        };
        world.resource_mut::<HistoryStack>().push(step);
    }
    changed
}

/// An absent value keeps what the sprite has.
fn set_sprite(sprite: &mut SpriteData, update: SpriteDataUpdate) {
    if let Some(texture_asset_id) = update.texture_asset_id {
        sprite.texture_asset_id = texture_asset_id;
    }
    if let Some(color_tint) = update.color_tint {
        sprite.color_tint = color_tint;
    }
    if let Some(flip_x) = update.flip_x {
        sprite.flip_x = flip_x;
    }
    if let Some(flip_y) = update.flip_y {
        sprite.flip_y = flip_y;
    }
    if let Some(custom_size) = update.custom_size {
        sprite.custom_size = custom_size;
    }
    if let Some(sorting_layer) = update.sorting_layer {
        sprite.sorting_layer = sorting_layer;
    }
    if let Some(sorting_order) = update.sorting_order {
        sprite.sorting_order = sorting_order;
    }
    if let Some(anchor_str) = update.anchor {
        sprite.anchor = match anchor_str.as_str() {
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
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::pending::world_with_object;
    use crate::core::tileset::TilesetRegistry;
    use serde_json::json;

    fn read<T: serde::de::DeserializeOwned>(value: serde_json::Value) -> T {
        serde_json::from_value(value).expect("test data")
    }

    fn sheet(name: &str) -> SpriteSheetUpdate {
        SpriteSheetUpdate {
            entity_id: "a".into(),
            sprite_sheet_data: read(json!({ "asset_id": name, "slice_mode": { "type": "manual", "regions": [] }, "frames": [], "clips": {} })),
        }
    }

    fn animator(name: &str) -> SpriteAnimatorUpdate {
        SpriteAnimatorUpdate {
            entity_id: "a".into(),
            animator_data: read(json!({ "sprite_sheet_id": name, "current_clip": null, "frame_index": 0, "playing": true, "speed": 1.0 })),
        }
    }

    fn state_machine(name: &str) -> AnimationStateMachineUpdate {
        AnimationStateMachineUpdate {
            entity_id: "a".into(),
            state_machine_data: read(json!({ "states": {}, "transitions": [], "current_state": name, "parameters": {} })),
        }
    }

    fn tilemap(name: &str) -> TilemapDataUpdate {
        TilemapDataUpdate {
            entity_id: "a".into(),
            tilemap_data: read(json!({ "tilesetAssetId": name, "tileSize": [8, 8], "mapSize": [1, 1], "layers": [], "origin": "TopLeft" })),
        }
    }

    /// Queue "set name" or "remove" for one kind in each frame's commands, and return the name
    /// that the object has then, and how many steps of undo they made.
    fn send(kind: &str, changes: &[Option<&str>]) -> (Option<String>, usize) {
        let (mut world, object) = world_with_object("a");
        if kind == "sprite" {
            world.entity_mut(object).insert((SpriteData::default(), SpriteEnabled));
        }
        let mut pending = world.resource_mut::<PendingCommands>();
        let entity_id = || "a".to_string();
        for change in changes {
            match (kind, change) {
                ("sprite", Some(name)) => pending.queue_sprite_data_update(SpriteDataUpdate {
                    entity_id: entity_id(), sorting_layer: Some(name.to_string()), texture_asset_id: None, color_tint: None,
                    flip_x: None, flip_y: None, custom_size: None, sorting_order: None, anchor: None,
                }),
                ("sprite", None) => pending.queue_sprite_removal(SpriteRemoval { entity_id: entity_id() }),
                ("sheet", Some(name)) => pending.queue_sprite_sheet_update(sheet(name)),
                ("sheet", None) => pending.queue_sprite_sheet_removal(SpriteSheetRemoval { entity_id: entity_id() }),
                ("animator", Some(name)) => pending.queue_sprite_animator_update(animator(name)),
                ("animator", None) => pending.queue_sprite_animator_removal(SpriteAnimatorRemoval { entity_id: entity_id() }),
                ("machine", Some(name)) => pending.queue_animation_state_machine_update(state_machine(name)),
                ("machine", None) => pending.queue_animation_state_machine_removal(AnimationStateMachineRemoval { entity_id: entity_id() }),
                ("tilemap", Some(name)) => pending.queue_tilemap_data_update(tilemap(name)),
                ("tilemap", None) => pending.queue_tilemap_data_removal(TilemapDataRemoval { entity_id: entity_id() }),
                _ => unreachable!(),
            }
        }
        apply_sprite_changes(&mut world);
        let mut steps = 0;
        while world.resource_mut::<HistoryStack>().pop_undo().is_some() {
            steps += 1;
        }
        let object = world.entity(object);
        // The marker or timer comes and goes with the data.
        match kind {
            "sprite" => assert_eq!(object.contains::<SpriteEnabled>(), object.contains::<SpriteData>()),
            "animator" => assert_eq!(object.contains::<SpriteAnimationTimer>(), object.contains::<SpriteAnimatorData>()),
            "tilemap" => assert_eq!(object.contains::<TilemapEnabled>(), object.contains::<TilemapData>()),
            _ => {}
        }
        let name = match kind {
            "sprite" => object.get::<SpriteData>().map(|it| it.sorting_layer.clone()),
            "sheet" => object.get::<SpriteSheetData>().map(|it| it.asset_id.clone()),
            "animator" => object.get::<SpriteAnimatorData>().map(|it| it.sprite_sheet_id.clone()),
            "machine" => object.get::<AnimationStateMachineData>().map(|it| it.current_state.clone()),
            _ => object.get::<TilemapData>().map(|it| it.tileset_asset_id.clone()),
        };
        (name, steps)
    }

    #[test]
    fn the_last_of_setting_and_removing_a_part_of_a_sprite_in_a_frame_counts() {
        for (kind, steps_each) in [("sheet", 0), ("animator", 0), ("machine", 0), ("tilemap", 1)] {
            assert_eq!(send(kind, &[Some("one"), None]), (None, 2 * steps_each), "{kind}: set, then remove");
            assert_eq!(send(kind, &[Some("one"), None, Some("two")]), (Some("two".into()), 3 * steps_each), "{kind}: remove, then set");
            assert_eq!(send(kind, &[None]), (None, 0), "{kind}: nothing to remove is no step of undo");
        }
    }

    /// A change of a sprite does not make one, so nothing brings it back but undo.
    #[test]
    fn a_sprite_that_is_changed_and_removed_in_a_frame_is_gone() {
        assert_eq!(send("sprite", &[Some("Front"), Some("Back")]), (Some("Back".into()), 2));
        assert_eq!(send("sprite", &[Some("Front"), None]), (None, 2));
        assert_eq!(send("sprite", &[None, Some("Front")]), (None, 1));
    }

    #[test]
    fn the_last_of_setting_and_removing_a_tileset_in_a_frame_counts() {
        let after = |changes: &[Option<u32>]| {
            let mut pending = PendingCommands::default();
            for change in changes {
                match change {
                    Some(margin) => pending.queue_set_tileset(SetTilesetRequest { tileset_data: read(json!({
                        "assetId": "grass", "tileSize": [8, 8], "gridSize": [1, 1], "spacing": 0, "margin": margin, "tiles": [],
                    })) }),
                    None => pending.queue_remove_tileset(RemoveTilesetRequest { asset_id: "grass".into() }),
                }
            }
            let mut tilesets = TilesetRegistry::default();
            for change in pending.tileset_changes {
                tilesets.apply(change);
            }
            tilesets.0.get("grass").map(|tileset| tileset.margin)
        };
        assert_eq!(after(&[Some(1), None]), None);
        assert_eq!(after(&[Some(1), None, Some(2)]), Some(2));
    }
}
