//! Sprite sheets, animators, state machines and tilesets through save and load,
//! undo of a delete, and duplicate (#10559).

use std::collections::HashMap;
use std::time::Duration;

use bevy::image::TextureAtlasLayout;
use bevy::prelude::*;

use super::{atlas_grid_fits, set_animation_param, shown_image, sprite_animation_systems, SheetLeftWhole};
use crate::core::asset_manager::TextureHandleMap;
use crate::core::component_resync::{ComponentResync, ResyncReport};
use crate::core::engine_mode::EngineMode;
use crate::core::entity_factory::{
    apply_delete_requests, apply_duplicate_requests, apply_undo_requests, spawn_from_snapshot,
};
use crate::core::entity_id::EntityId;
use crate::core::history::{
    queue_undo_from_bridge, EntitySnapshot, HistoryStack, TransformSnapshot,
};
use crate::core::pending_commands::{
    DeleteRequest, DuplicateRequest, EntityType, PendingCommands,
};
use crate::core::quality::QualitySettings;
use crate::core::scene_file::{build_scene_file, parse_scene_file, test_scene_json, SceneFile};
use crate::core::selection::{Selection, SelectionChangedEvent};
use crate::core::sprite::*;
use crate::core::tilemap::{TilemapData, TilemapRenderState};
use crate::core::tileset::{TileAnimation, TileMetadata, TilesetData, TilesetRegistry};

const HERO: &str = "hero";
const FRAME: Duration = Duration::from_millis(100);

fn sheet() -> SpriteSheetData {
    SpriteSheetData {
        asset_id: "hero-sheet".into(),
        slice_mode: SliceMode::Grid {
            columns: 4,
            rows: 2,
            tile_size: [16.0, 24.0],
            padding: [1.0, 2.0],
            offset: [3.0, 4.0],
        },
        frames: vec![FrameRect { index: 0, x: 3.0, y: 4.0, width: 16.0, height: 24.0 }],
        clips: HashMap::from([
            (
                "idle".into(),
                SpriteAnimClip {
                    name: "idle".into(),
                    frames: vec![0],
                    frame_durations: FrameDuration::PerFrame { durations: vec![0.25] },
                    looping: false,
                    ping_pong: true,
                },
            ),
            (
                "run".into(),
                SpriteAnimClip {
                    name: "run".into(),
                    frames: vec![4, 5, 6],
                    frame_durations: FrameDuration::Uniform { duration: 0.1 },
                    looping: true,
                    ping_pong: false,
                },
            ),
        ]),
    }
}

fn animator() -> SpriteAnimatorData {
    SpriteAnimatorData {
        sprite_sheet_id: HERO.into(),
        current_clip: Some("run".into()),
        frame_index: 1,
        playing: true,
        speed: 1.0,
    }
}

fn machine() -> AnimationStateMachineData {
    let to = |from: &str, to: &str, condition| StateTransition {
        from_state: from.into(),
        to_state: to.into(),
        condition,
        duration: 0.5,
    };
    AnimationStateMachineData {
        states: HashMap::from([("standing".into(), "idle".into()), ("running".into(), "run".into())]),
        transitions: vec![
            to("standing", "running", TransitionCondition::ParamTrigger { name: "go".into() }),
            to(
                "standing",
                "running",
                TransitionCondition::ParamFloat { name: "speed".into(), op: FloatOp::Greater, threshold: 0.5 },
            ),
            to("running", "standing", TransitionCondition::ParamBool { name: "tired".into(), value: true }),
        ],
        current_state: "standing".into(),
        parameters: HashMap::from([
            ("speed".into(), AnimParam::Float { value: 2.0 }),
            ("tired".into(), AnimParam::Bool { value: false }),
            ("go".into(), AnimParam::Trigger { value: false }),
        ]),
    }
}

fn hero_snapshot() -> EntitySnapshot {
    let mut hero = EntitySnapshot::new(
        HERO.into(),
        EntityType::Sprite,
        "Hero".into(),
        TransformSnapshot::from(&Transform::default()),
    );
    hero.sprite_data = Some(SpriteData::default());
    hero.sprite_sheet_data = Some(sheet());
    hero.sprite_animator_data = Some(animator());
    hero
}

fn save_and_load(scene: &SceneFile) -> SceneFile {
    parse_scene_file(&serde_json::to_string(scene).unwrap()).unwrap()
}

/// An engine that has loaded `snapshot`, with the sheet's texture available.
fn engine_with(snapshot: EntitySnapshot) -> (World, Schedule) {
    let mut world = World::new();
    world.init_resource::<Time>();
    world.init_resource::<Assets<Mesh>>();
    world.init_resource::<Assets<StandardMaterial>>();
    world.init_resource::<Assets<Image>>();
    world.init_resource::<Assets<TextureAtlasLayout>>();
    world.init_resource::<HistoryStack>();
    world.init_resource::<Selection>();
    world.init_resource::<QualitySettings>();
    world.init_resource::<PendingCommands>();
    world.init_resource::<SheetLeftWhole>();
    world.init_resource::<Messages<SelectionChangedEvent>>();
    let image = world.resource_mut::<Assets<Image>>().add(Image::default());
    world.insert_resource(TextureHandleMap(HashMap::from([("hero-sheet".to_string(), image)])));

    run(
        &mut world,
        move |mut commands: Commands,
              mut meshes: ResMut<Assets<Mesh>>,
              mut materials: ResMut<Assets<StandardMaterial>>| {
            spawn_from_snapshot(
                &mut commands,
                &mut meshes,
                &mut materials,
                &snapshot,
                ResyncReport::Silent,
            );
        },
    );
    let mut schedule = Schedule::default();
    schedule.add_systems(sprite_animation_systems());
    (world, schedule)
}

fn run<M>(world: &mut World, system: impl IntoScheduleConfigs<bevy::ecs::system::ScheduleSystem, M>) {
    let mut schedule = Schedule::default();
    schedule.add_systems(system);
    schedule.run(world);
}

fn tick(world: &mut World, schedule: &mut Schedule) {
    world.resource_mut::<Time>().advance_by(FRAME);
    schedule.run(world);
    world.clear_trackers();
}

fn entity(world: &mut World, id: &str) -> Entity {
    let mut query = world.query::<(Entity, &EntityId)>();
    query.iter(world).find(|(_, eid)| eid.0 == id).expect("entity exists").0
}

fn shown_frame(world: &World, entity: Entity) -> Option<usize> {
    world.get::<Sprite>(entity)?.texture_atlas.as_ref().map(|atlas| atlas.index)
}

#[test]
fn a_saved_animation_loads_equal_and_plays() {
    let mut scene = parse_scene_file(&test_scene_json()).unwrap();
    let mut hero = hero_snapshot();
    hero.animation_state_machine_data = Some(machine());
    // The file is made before the machine runs, so its animator still waits on "run".
    scene.entities = vec![hero];
    let loaded = save_and_load(&scene).entities.remove(0);
    assert_eq!(loaded.sprite_sheet_data, Some(sheet()));
    assert_eq!(loaded.sprite_animator_data, Some(animator()));
    assert_eq!(loaded.animation_state_machine_data, Some(machine()));

    let (mut world, mut schedule) = engine_with(loaded);
    let hero = entity(&mut world, HERO);
    // The renderer adds `Sprite` a frame after the load.
    tick(&mut world, &mut schedule);
    world.entity_mut(hero).insert(Sprite::default());
    tick(&mut world, &mut schedule);
    tick(&mut world, &mut schedule);
    let first = shown_frame(&world, hero).expect("the sheet is sliced once the sprite exists");
    tick(&mut world, &mut schedule);
    let second = shown_frame(&world, hero).unwrap();
    assert!([4, 5, 6].contains(&first) && [4, 5, 6].contains(&second), "{first} {second}");
    assert_ne!(first, second, "the clip must advance");
    assert_eq!(world.get::<AnimationStateMachineRuntime>(hero).unwrap().state, "running");

    // Playing must not change what the next save writes.
    assert_eq!(world.get::<SpriteAnimatorData>(hero), Some(&animator()));
    assert_eq!(world.get::<AnimationStateMachineData>(hero), Some(&machine()));
}

#[test]
fn playback_starts_at_the_authored_frame() {
    let (mut world, mut schedule) = engine_with(hero_snapshot());
    let hero = entity(&mut world, HERO);
    world.entity_mut(hero).insert(Sprite::default());
    schedule.run(&mut world);
    assert_eq!(shown_frame(&world, hero), Some(5));
}

#[test]
fn a_texture_that_arrives_late_is_still_sliced() {
    let (mut world, mut schedule) = engine_with(hero_snapshot());
    let hero = entity(&mut world, HERO);
    world.entity_mut(hero).insert(Sprite::default());
    let textures = std::mem::take(&mut world.resource_mut::<TextureHandleMap>().0);
    tick(&mut world, &mut schedule);
    assert_eq!(shown_frame(&world, hero), None);
    world.resource_mut::<TextureHandleMap>().0 = textures;
    tick(&mut world, &mut schedule);
    assert!(shown_frame(&world, hero).is_some());
}

#[test]
fn removing_the_sheet_removes_the_slicing() {
    let (mut world, mut schedule) = engine_with(hero_snapshot());
    let hero = entity(&mut world, HERO);
    world.entity_mut(hero).insert(Sprite::default());
    tick(&mut world, &mut schedule);
    assert!(shown_frame(&world, hero).is_some());
    world.entity_mut(hero).remove::<SpriteSheetData>();
    tick(&mut world, &mut schedule);
    assert_eq!(shown_frame(&world, hero), None);
}

#[test]
fn a_trigger_fires_once_and_is_not_saved_as_set() {
    let mut hero = hero_snapshot();
    let mut armed = machine();
    armed.parameters.insert("speed".into(), AnimParam::Float { value: 0.0 });
    let disarmed = armed.clone();
    armed.parameters.insert("go".into(), AnimParam::Trigger { value: true });
    hero.animation_state_machine_data = Some(armed);

    let (mut world, mut schedule) = engine_with(hero);
    let hero = entity(&mut world, HERO);
    tick(&mut world, &mut schedule);
    assert_eq!(world.get::<AnimationStateMachineRuntime>(hero).unwrap().state, "running");
    assert_eq!(world.get::<AnimationStateMachineData>(hero), Some(&disarmed));
    tick(&mut world, &mut schedule);
    assert_eq!(
        world.get::<AnimationStateMachineRuntime>(hero).unwrap().state,
        "running",
        "clearing the saved trigger must not start the machine again"
    );
}

fn set_param(world: &mut World, entity: Entity, mode: EngineMode, name: &str, value: AnimParam) {
    let mut query =
        world.query::<(&mut AnimationStateMachineData, &mut AnimationStateMachineRuntime)>();
    let (mut machine, mut runtime) = query.get_mut(world, entity).unwrap();
    set_animation_param(mode, &mut machine, &mut runtime, name.into(), value);
}

fn state(world: &World, entity: Entity) -> &str {
    &world.get::<AnimationStateMachineRuntime>(entity).unwrap().state
}

#[test]
fn changing_a_parameter_leaves_the_running_machine_where_it_is() {
    for mode in [EngineMode::Play, EngineMode::Edit] {
        let mut hero = hero_snapshot();
        hero.animation_state_machine_data = Some(machine());
        let (mut world, mut schedule) = engine_with(hero);
        let hero = entity(&mut world, HERO);
        world.entity_mut(hero).insert(Sprite::default());
        tick(&mut world, &mut schedule);
        assert_eq!(state(&world, hero), "running");

        // A script does this every frame.
        let mut frames = std::collections::HashSet::new();
        for step in 0..4 {
            let value = 3.0 + step as f32;
            set_param(&mut world, hero, mode, "speed", AnimParam::Float { value });
            tick(&mut world, &mut schedule);
            assert_eq!(state(&world, hero), "running");
            frames.insert(shown_frame(&world, hero));
        }
        assert_eq!(frames.len(), 3, "the run clip goes on through all of its frames");

        let mut authored = machine();
        if mode.is_edit() {
            authored.parameters.insert("speed".into(), AnimParam::Float { value: 6.0 });
        }
        assert_eq!(world.get::<AnimationStateMachineData>(hero), Some(&authored));
    }
}

#[test]
fn a_fired_trigger_does_not_fire_again_with_the_next_parameter() {
    for mode in [EngineMode::Play, EngineMode::Edit] {
        let mut hero = hero_snapshot();
        let mut calm = machine();
        calm.parameters.insert("speed".into(), AnimParam::Float { value: 0.0 });
        hero.animation_state_machine_data = Some(calm);
        let (mut world, mut schedule) = engine_with(hero);
        let hero = entity(&mut world, HERO);
        tick(&mut world, &mut schedule);
        assert_eq!(state(&world, hero), "standing");

        set_param(&mut world, hero, mode, "go", AnimParam::Trigger { value: true });
        tick(&mut world, &mut schedule);
        assert_eq!(state(&world, hero), "running");
        set_param(&mut world, hero, mode, "tired", AnimParam::Bool { value: true });
        for _ in 0..3 {
            tick(&mut world, &mut schedule);
            assert_eq!(state(&world, hero), "standing");
        }
        let saved = world.get::<AnimationStateMachineData>(hero).unwrap();
        assert_eq!(saved.parameters["go"], AnimParam::Trigger { value: false });
    }
}

#[test]
fn changing_only_the_speed_does_not_restart_the_clip() {
    let (mut world, mut schedule) = engine_with(hero_snapshot());
    let hero = entity(&mut world, HERO);
    world.entity_mut(hero).insert(Sprite::default());
    tick(&mut world, &mut schedule);
    let before = shown_frame(&world, hero);
    assert_ne!(before, Some(5), "the clip has left its first frame");
    world.get_mut::<SpriteAnimatorData>(hero).unwrap().speed = 0.0;
    tick(&mut world, &mut schedule);
    assert_eq!(shown_frame(&world, hero), before);

    // Playing the same clip again does restart it.
    world.get_mut::<SpriteAnimatorData>(hero).unwrap().playing = true;
    tick(&mut world, &mut schedule);
    assert_eq!(shown_frame(&world, hero), Some(5));
}

#[test]
fn a_stopped_animation_shows_its_authored_frame() {
    let mut hero = hero_snapshot();
    hero.sprite_animator_data.as_mut().unwrap().playing = false;
    let (mut world, mut schedule) = engine_with(hero);
    let hero = entity(&mut world, HERO);
    world.entity_mut(hero).insert(Sprite::default());
    for _ in 0..3 {
        tick(&mut world, &mut schedule);
        assert_eq!(shown_frame(&world, hero), Some(5));
    }
}

#[test]
fn a_new_sheet_without_a_texture_does_not_keep_the_old_slicing() {
    let (mut world, mut schedule) = engine_with(hero_snapshot());
    let hero = entity(&mut world, HERO);
    world.entity_mut(hero).insert(Sprite::default());
    tick(&mut world, &mut schedule);
    assert!(shown_frame(&world, hero).is_some());
    world.get_mut::<SpriteSheetData>(hero).unwrap().asset_id = "not loaded".into();
    tick(&mut world, &mut schedule);
    assert_eq!(shown_frame(&world, hero), None);
}

/// A sheet that was just imported has no animator yet.
#[test]
fn a_sheet_that_nothing_plays_shows_its_first_frame() {
    let mut hero = hero_snapshot();
    hero.sprite_animator_data = None;
    let (mut world, mut schedule) = engine_with(hero);
    let hero = entity(&mut world, HERO);
    world.entity_mut(hero).insert(Sprite::default());
    tick(&mut world, &mut schedule);
    assert_eq!(shown_frame(&world, hero), Some(0));
}

/// `slice_sprite_sheet` can name another image than the sprite has. The frames would be cut
/// from that one.
#[test]
fn a_sheet_is_cut_from_its_own_image() {
    let mut hero = hero_snapshot();
    hero.sprite_data.as_mut().unwrap().texture_asset_id = Some("portrait".into());
    let (mut world, mut schedule) = engine_with(hero);
    let portrait = world.resource_mut::<Assets<Image>>().add(Image::default());
    let walk = world.resource::<TextureHandleMap>().0["hero-sheet"].clone();
    world.resource_mut::<TextureHandleMap>().0.insert("portrait".into(), portrait.clone());
    let hero = entity(&mut world, HERO);
    world.entity_mut(hero).insert(Sprite::from_image(portrait.clone()));
    tick(&mut world, &mut schedule);
    assert_eq!(world.get::<Sprite>(hero).unwrap().image, walk);

    // Another change of the sprite, such as its colour, keeps it.
    let data = world.get::<SpriteData>(hero).unwrap();
    let textures = world.resource::<TextureHandleMap>();
    assert_eq!(shown_image(data, world.get(hero), textures), Some(walk));
    let bridge = include_str!("../bridge/sprite.rs");
    let body = crate::core::parity_util::block_of(bridge, "pub(super) fn sync_sprite_rendering(");
    assert!(body.contains("let image_handle = shown_image(sprite_data, sheet, &texture_handles)"));

    world.entity_mut(hero).remove::<SpriteSheetData>();
    tick(&mut world, &mut schedule);
    assert_eq!(world.get::<Sprite>(hero).unwrap().image, portrait);
}

#[test]
fn an_impossible_grid_is_not_built() {
    assert!(atlas_grid_fits(64, 64, 0));
    assert!(!atlas_grid_fits(u32::MAX, u32::MAX, 0));
    let mut hero = hero_snapshot();
    hero.sprite_sheet_data.as_mut().unwrap().slice_mode = SliceMode::Grid {
        columns: u32::MAX,
        rows: u32::MAX,
        tile_size: [1.0; 2],
        padding: [0.0; 2],
        offset: [0.0; 2],
    };
    let (mut world, mut schedule) = engine_with(hero);
    let hero = entity(&mut world, HERO);
    world.entity_mut(hero).insert(Sprite::default());
    tick(&mut world, &mut schedule);
    assert_eq!(std::mem::take(&mut world.resource_mut::<SheetLeftWhole>().0), ["Hero"], "the person is told");
    tick(&mut world, &mut schedule);
    assert!(world.resource::<SheetLeftWhole>().0.is_empty(), "once");
    assert_eq!(shown_frame(&world, hero), None);
}

#[test]
fn many_sheets_at_the_limit_do_not_add_up_without_end() {
    let mut hero = hero_snapshot();
    hero.sprite_sheet_data.as_mut().unwrap().slice_mode = SliceMode::Grid {
        columns: 1024,
        rows: 1024,
        tile_size: [1.0; 2],
        padding: [0.0; 2],
        offset: [0.0; 2],
    };
    let sheet = hero.sprite_sheet_data.clone().unwrap();
    let (mut world, mut schedule) = engine_with(hero);
    for _ in 0..5 {
        world.spawn((sheet.clone(), Sprite::default()));
    }
    tick(&mut world, &mut schedule);
    tick(&mut world, &mut schedule);
    let layouts = world.resource::<Assets<TextureAtlasLayout>>();
    assert_eq!(layouts.len(), 2);
    assert_eq!(super::tiles_in_use(layouts), super::MAX_SCENE_TILES);
}

fn animation_of(world: &World, entity: Entity) -> [bool; 3] {
    [
        world.get::<SpriteSheetData>(entity) == Some(&sheet()),
        world.get::<SpriteAnimatorData>(entity) == Some(&animator()),
        world.get::<AnimationStateMachineData>(entity) == Some(&machine()),
    ]
}

#[test]
fn undoing_a_delete_brings_the_animation_back() {
    let mut hero = hero_snapshot();
    hero.animation_state_machine_data = Some(machine());
    let (mut world, _) = engine_with(hero);
    world
        .resource_mut::<PendingCommands>()
        .delete_requests
        .push(DeleteRequest { entity_ids: vec![HERO.into()] });
    run(&mut world, apply_delete_requests);
    let mut left = world.query::<&EntityId>();
    assert_eq!(left.iter(&world).count(), 0);

    queue_undo_from_bridge();
    run(&mut world, apply_undo_requests);
    let restored = entity(&mut world, HERO);
    assert_eq!(animation_of(&world, restored), [true; 3]);
}

/// Array uses the same collect and insert functions, but lives in the wasm-only bridge.
#[test]
fn a_duplicate_keeps_the_animation() {
    let mut hero = hero_snapshot();
    hero.animation_state_machine_data = Some(machine());
    let (mut world, _) = engine_with(hero);
    world
        .resource_mut::<PendingCommands>()
        .duplicate_requests
        .push(DuplicateRequest { entity_id: HERO.into() });
    run(&mut world, apply_duplicate_requests);
    let mut query = world.query::<(Entity, &EntityId)>();
    let copy = query.iter(&world).find(|(_, id)| id.0 != HERO).expect("a copy").0;
    assert_eq!(animation_of(&world, copy), [true; 3]);
    assert!(world.get::<SpriteAnimationPlayback>(copy).is_some());

    // The browser is told, or the copy could not be inspected or scripted.
    let copy_id = world.get::<EntityId>(copy).unwrap().0.clone();
    let reports = &world.resource::<PendingCommands>().component_resyncs;
    assert_eq!(reports.len(), 1);
    match &reports[0] {
        ComponentResync::SpriteAnimation { entity_id, sheet: s, animator: a, machine: m } => {
            assert_eq!(entity_id, &copy_id);
            assert_eq!((s, a, m), (&Some(sheet()), &Some(animator()), &Some(machine())));
        }
        other => panic!("{other:?}"),
    }
}

fn tileset(asset_id: &str) -> TilesetData {
    TilesetData {
        asset_id: asset_id.into(),
        name: Some("Dungeon".into()),
        tile_size: [16, 24],
        grid_size: [8, 4],
        spacing: 1,
        margin: 2,
        tiles: vec![TileMetadata {
            tile_id: 3,
            name: Some("lava".into()),
            collision: true,
            animation: Some(TileAnimation { frame_ids: vec![3, 4], frame_duration: 0.2 }),
        }],
    }
}

/// Array and scene load are in the wasm-only bridge, so only their source can be read here.
#[test]
fn array_reports_the_animation_of_every_copy() {
    let body = crate::core::parity_util::block_of(
        include_str!("../bridge/mesh_ops.rs"),
        "pub(super) fn apply_array_requests(",
    );
    let copies = body.split("for snapshot in &created_snapshots {").nth(1).expect("a loop over the copies");
    assert!(copies.contains("sprite_animation_resync(snapshot)"));
    assert!(copies.contains("pending.queue_component_resync(resync)"));
}

#[test]
fn tilesets_are_saved_with_the_scene() {
    let tilesets = HashMap::from([("atlas".to_string(), tileset("atlas"))]);
    let scene = build_scene_file(
        "Dungeon",
        Default::default(),
        &Default::default(),
        &Default::default(),
        &Default::default(),
        HashMap::new(),
        tilesets.clone(),
        &Default::default(),
        &Default::default(),
        &Default::default(),
        Vec::new(),
        None,
        None,
    );
    let registry = TilesetRegistry::from_scene(save_and_load(&scene).tilesets);
    assert_eq!(registry.0, tilesets);
}

#[test]
fn numbers_too_large_for_f32_do_not_lock_the_scene() {
    let mut hero = hero_snapshot();
    hero.sprite_data.as_mut().unwrap().custom_size = Some([1.0, 2.0]);
    hero.animation_state_machine_data = Some(machine());
    hero.tilemap_data = Some(TilemapData {
        layers: vec![crate::core::tilemap::TilemapLayer {
            name: "Ground".into(),
            tiles: vec![Some(1)],
            visible: true,
            opacity: 0.5,
            is_collision: false,
            collision_shapes: Vec::new(),
        }],
        ..Default::default()
    });
    let mut boss = hero_snapshot();
    boss.entity_id = "boss".into();
    boss.sprite_sheet_data.as_mut().unwrap().slice_mode = SliceMode::Manual { regions: sheet().frames };
    let mut scene = parse_scene_file(&test_scene_json()).unwrap();
    scene.entities = vec![hero, boss];
    scene.tilesets = HashMap::from([("atlas".to_string(), tileset("atlas"))]);
    let good = serde_json::to_value(&scene).unwrap();

    /// Every place under `value` that holds a fraction, as a JSON pointer.
    fn floats(value: &serde_json::Value, at: String, found: &mut Vec<String>) {
        match value {
            serde_json::Value::Number(n) if n.is_f64() => found.push(at),
            serde_json::Value::Array(items) => {
                items.iter().enumerate().for_each(|(i, v)| floats(v, format!("{at}/{i}"), found))
            }
            serde_json::Value::Object(fields) => {
                fields.iter().for_each(|(k, v)| floats(v, format!("{at}/{k}"), found))
            }
            _ => {}
        }
    }
    let mut places = Vec::new();
    floats(&good["tilesets"], "/tilesets".into(), &mut places);
    for entity in 0..2 {
        for part in
            ["spriteData", "spriteSheetData", "spriteAnimatorData", "animationStateMachineData", "tilemapData"]
        {
            floats(&good["entities"][entity][part], format!("/entities/{entity}/{part}"), &mut places);
        }
    }
    for field in [
        "color_tint", "custom_size", "tile_size", "padding", "offset", "regions", "width", "speed",
        "duration", "durations", "value", "threshold", "opacity", "frameDuration",
    ] {
        assert!(places.iter().any(|p| p.contains(field)), "{field} is not covered: {places:?}");
    }

    for place in places {
        let mut huge = good.clone();
        *huge.pointer_mut(&place).unwrap() = serde_json::json!(1e39);
        let loaded = parse_scene_file(&huge.to_string()).unwrap_or_else(|e| panic!("{place}: {e}"));
        let saved = serde_json::to_string(&loaded).unwrap();
        parse_scene_file(&saved).unwrap_or_else(|e| panic!("{place} after a save: {e}"));
    }
}

#[test]
fn a_tileset_filed_under_another_key_is_found_by_its_own_id() {
    let registry =
        TilesetRegistry::from_scene(HashMap::from([("wrong".to_string(), tileset("atlas"))]));
    assert_eq!(registry.0.keys().collect::<Vec<_>>(), ["atlas"]);
}

#[test]
fn a_scene_from_before_this_loads_without_any_of_it() {
    let mut scene = parse_scene_file(&test_scene_json()).unwrap();
    let mut hero = hero_snapshot();
    hero.sprite_sheet_data = None;
    hero.sprite_animator_data = None;
    scene.entities = vec![hero];
    let mut old = serde_json::to_value(&scene).unwrap();
    old.as_object_mut().unwrap().remove("tilesets").expect("the key is written");
    let hero = old["entities"][0].as_object().unwrap();
    for key in ["spriteSheetData", "spriteAnimatorData", "animationStateMachineData"] {
        assert!(!hero.contains_key(key), "{key} is only written when there is one");
    }

    let loaded = parse_scene_file(&old.to_string()).unwrap();
    assert!(loaded.tilesets.is_empty());
    assert!(loaded.entities[0].sprite_sheet_data.is_none());

    // A tileset saved by a command from before tilesets had names.
    let mut unnamed = serde_json::to_value(tileset("atlas")).unwrap();
    unnamed.as_object_mut().unwrap().remove("name");
    assert_eq!(serde_json::from_value::<TilesetData>(unnamed).unwrap().name, None);
}

#[test]
fn a_restored_tilemap_can_be_drawn() {
    let mut world = World::new();
    let map = world.spawn(TilemapData::default()).id();
    assert!(world.get::<TilemapRenderState>(map).is_some());
}

/// The exact text the browser sends and reads: `web/src/lib/sprite/spriteAnimationWire.ts`.
#[test]
fn the_field_names_are_the_ones_the_browser_uses() {
    let fixture: serde_json::Value = serde_json::from_str(include_str!(
        "../../../web/src/lib/sprite/__tests__/spriteAnimationWire.fixture.json"
    ))
    .unwrap();
    fn round_trip<T: serde::Serialize + serde::de::DeserializeOwned>(value: &serde_json::Value) {
        let read: T = serde_json::from_value(value.clone()).unwrap();
        assert_eq!(&serde_json::to_value(read).unwrap(), value);
    }
    round_trip::<SpriteSheetData>(&fixture["gridSheet"]);
    round_trip::<SpriteSheetData>(&fixture["manualSheet"]);
    round_trip::<SpriteAnimatorData>(&fixture["animator"]);
    round_trip::<AnimationStateMachineData>(&fixture["stateMachine"]);
    round_trip::<TilesetData>(&fixture["tileset"]);

    // The store's own spelling, which the browser used to send.
    let sheet = serde_json::json!({
        "assetId": "hero-sheet", "sliceMode": { "type": "manual", "regions": [] }, "frames": [], "clips": {}
    });
    assert!(serde_json::from_value::<SpriteSheetData>(sheet).is_err());
    let machine = serde_json::json!({
        "states": {}, "transitions": [], "currentState": "standing", "parameters": {}
    });
    assert!(serde_json::from_value::<AnimationStateMachineData>(machine).is_err());
}
