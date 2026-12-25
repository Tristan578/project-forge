//! What must hold for every component in `object_changes!`, so that a new one cannot forget it.

use bevy::prelude::*;
use serde_json::{json, Value};

use super::{all_samples, apply_object_changes, editor_only, has_object_changes, WAIT_FRAMES};
use crate::core::commands;
use crate::core::component_resync::ComponentResync;
use crate::core::entity_factory::{apply_redo_requests, apply_undo_requests};
use crate::core::entity_id::{EntityId, EntityName, EntityVisible};
use crate::core::history::{queue_redo_from_bridge, queue_undo_from_bridge, HistoryStack};
use crate::core::pending::{register_pending_commands, unregister_pending_commands, PendingCommands};
use crate::core::pending_commands::EntityType;
use crate::core::quality::QualitySettings;

/// A command and what it carries besides the object.
type Sample = (&'static str, Value);

/// Commands that change one component.
pub struct Samples {
    /// The first makes the component on an object without it.
    pub set: Vec<Sample>,
    /// Takes away what the first of `set` made.
    pub remove: Sample,
    /// The component as text, or nothing if it is not there.
    pub state: fn(EntityRef) -> Option<String>,
}

struct Scene(App);

impl Drop for Scene {
    fn drop(&mut self) {
        unregister_pending_commands();
    }
}

impl Scene {
    fn new() -> Self {
        let mut app = App::new();
        app.insert_resource(HistoryStack::default())
            .insert_resource(QualitySettings::default())
            .insert_resource(Assets::<Mesh>::default())
            .insert_resource(Assets::<StandardMaterial>::default())
            .init_resource::<PendingCommands>()
            .add_systems(Update, (apply_object_changes.run_if(has_object_changes), apply_undo_requests, apply_redo_requests).chain());
        register_pending_commands(&mut *app.world_mut().resource_mut::<PendingCommands>() as *mut _);
        let mut scene = Self(app);
        scene.make("box");
        scene
    }

    fn make(&mut self, id: &str) {
        self.0.world_mut().spawn((
            EntityId(id.into()), EntityName(id.into()), EntityVisible(true), EntityType::Cube, Transform::default(),
        ));
    }

    /// Through the same door as the browser.
    fn send(&mut self, sample: &Sample) {
        self.send_to("box", sample);
    }

    fn send_to(&mut self, id: &str, (command, fields): &Sample) {
        let mut payload = fields.clone();
        payload["entityId"] = json!(id);
        let answer = commands::dispatch(command, payload);
        assert!(answer.is_ok(), "{command} was refused: {answer:?}");
    }

    fn frame(&mut self) {
        self.0.update();
    }

    fn state(&mut self, samples: &Samples) -> Option<String> {
        self.state_of("box", samples)
    }

    fn state_of(&mut self, id: &str, samples: &Samples) -> Option<String> {
        let world = self.0.world_mut();
        let entity = world.query::<(Entity, &EntityId)>().iter(world).find(|(_, found)| found.0 == id).expect("the object").0;
        (samples.state)(world.entity(entity))
    }

    fn reports(&mut self) -> Vec<ComponentResync> {
        std::mem::take(&mut self.0.world_mut().resource_mut::<PendingCommands>().component_resyncs)
    }

    /// The state after each undo, and then after each redo.
    fn back_and_forth(&mut self, samples: &Samples) -> Vec<Option<String>> {
        let mut states = Vec::new();
        let mut steps = 0;
        while self.0.world().resource::<HistoryStack>().can_undo() {
            queue_undo_from_bridge();
            self.frame();
            states.push(self.state(samples));
            steps += 1;
        }
        for _ in 0..steps {
            queue_redo_from_bridge();
            self.frame();
            states.push(self.state(samples));
        }
        states
    }
}

/// All orders of up to three commands, also the same one twice.
fn orders(samples: &Samples) -> Vec<Vec<Sample>> {
    let all: Vec<&Sample> = samples.set.iter().chain([&samples.remove]).collect();
    let mut orders: Vec<Vec<Sample>> = vec![vec![]];
    let mut longest = orders.clone();
    for _ in 0..3 {
        longest = longest.iter()
            .flat_map(|order| all.iter().map(move |&sample| [order.clone(), vec![sample.clone()]].concat()))
            .collect();
        orders.extend(longest.clone());
    }
    orders
}

/// The rule itself: it makes no difference whether changes arrive in one frame or in one each.
#[test]
fn changes_in_one_frame_do_what_they_do_one_by_one() {
    for (component, samples) in all_samples() {
        for order in orders(&samples) {
            let play = |in_one_frame: bool| {
                let mut scene = Scene::new();
                for sample in &order {
                    scene.send(sample);
                    if !in_one_frame {
                        scene.frame();
                    }
                }
                scene.frame();
                let end = scene.state(&samples);
                let reports = format!("{:?}", scene.reports());
                (end, reports, scene.back_and_forth(&samples))
            };
            assert_eq!(play(true), play(false), "{component}: {order:?}");
        }
    }
}

/// Without this, samples that do nothing would pass the test above.
#[test]
fn the_samples_of_every_component_do_something() {
    let all = all_samples();
    assert!(all.len() >= 3, "the list of components is not read");
    for (component, samples) in all {
        let after = |order: &[&Sample]| {
            let mut scene = Scene::new();
            order.iter().for_each(|sample| scene.send(sample));
            scene.frame();
            assert_eq!(scene.reports().len(), order.len(), "{component}: each command is reported");
            scene.state(&samples)
        };
        let first = after(&[&samples.set[0]]);
        assert!(first.is_some(), "{component}: the first sample makes it");
        assert_eq!(after(&[&samples.set[0], &samples.remove]), None, "{component}: set, remove");
        assert_eq!(after(&[&samples.set[0], &samples.remove, &samples.set[0]]), first, "{component}: set, remove, set");
        assert!(samples.set.len() > 1, "{component}: one way to set it does not show which one was last");
        for more in &samples.set[1..] {
            assert_ne!(after(&[&samples.set[0], more]), first, "{component}: {more:?} changes nothing");
        }
    }
}

#[test]
fn a_change_waits_a_moment_for_its_object_and_keeps_its_place() {
    for (component, samples) in all_samples() {
        for frames in [1, WAIT_FRAMES, WAIT_FRAMES + 1] {
            let mut scene = Scene::new();
            let world = scene.0.world_mut();
            let entity = world.query::<(Entity, &EntityId)>().single(world).unwrap().0;
            world.despawn(entity);
            scene.send(&samples.set[0]);
            for _ in 0..frames {
                scene.frame();
            }
            scene.make("box");
            if frames <= WAIT_FRAMES {
                // The one that waited is first: the other way round it would still be there.
                scene.send(&samples.remove);
                scene.frame();
                assert_eq!(scene.reports().len(), 2, "{component}, {frames} frames: both were applied");
            } else {
                scene.frame();
                assert!(scene.reports().is_empty(), "{component}: it waited too long");
            }
            assert_eq!(scene.state(&samples), None, "{component}, {frames} frames");
            assert!(scene.0.world().resource::<PendingCommands>().object_changes.is_empty());
        }
    }
}

#[test]
fn two_objects_in_one_frame_keep_what_is_theirs() {
    for (component, samples) in all_samples() {
        let mut scene = Scene::new();
        scene.make("other");
        scene.send(&samples.set[0]);
        scene.send_to("other", &samples.set[0]);
        scene.send(&samples.remove);
        scene.frame();
        assert_eq!(scene.state(&samples), None, "{component}");
        assert!(scene.state_of("other", &samples).is_some(), "{component}");
    }
}

/// They were for the scene that closes. What is sent after the command is for the new one.
#[test]
fn opening_a_scene_forgets_the_changes_before_it_and_keeps_those_after_it() {
    for (component, samples) in all_samples() {
        for open in [("new_scene", json!({})), ("load_scene", json!({ "json": crate::core::scene_file::test_scene_json() }))] {
            let mut scene = Scene::new();
            scene.send(&samples.set[0]);
            scene.send(&samples.remove);
            assert!(commands::dispatch(open.0, open.1.clone()).is_ok(), "{} was refused", open.0);
            scene.send(&samples.set[0]);
            assert_eq!(scene.0.world().resource::<PendingCommands>().object_changes.len(), 1, "{component}, {}", open.0);
        }
    }
}

/// It waits because its object is deleted, and undo can bring that back.
#[test]
fn undo_forgets_a_change_that_waits() {
    for (component, samples) in all_samples() {
        let mut scene = Scene::new();
        scene.send(&samples.set[0]);
        scene.frame();
        scene.send_to("deleted", &samples.set[0]);
        queue_undo_from_bridge();
        scene.frame();
        assert!(scene.0.world().resource::<PendingCommands>().object_changes.is_empty(), "{component}");
    }
}

/// By name, so that the list does not grow unseen.
#[test]
fn published_games_ignore_changes_to_game_components_and_to_nothing_else() {
    let ignored = editor_only();
    assert_eq!(ignored.iter().map(|(component, _)| *component).collect::<Vec<_>>(), ["GameComponents"]);
    for (component, samples) in ignored {
        let mut scene = Scene::new();
        scene.send(&samples.set[0]);
        scene.frame();
        let is_published = cfg!(feature = "runtime");
        assert_eq!(scene.state(&samples).is_none(), is_published, "{component}");
        assert_eq!(scene.reports().is_empty(), is_published, "{component}");
        assert_eq!(scene.0.world().resource::<HistoryStack>().can_undo(), !is_published, "{component}: no step of undo");
        assert!(scene.0.world().resource::<PendingCommands>().object_changes.is_empty(), "{component}: nothing piles up");
    }
}

/// A queue of its own for removing or switching brings the fault back that this module repairs.
#[test]
fn no_component_has_a_queue_of_its_own_for_removing_it() {
    /// Still to be moved, or no component of an object.
    const OTHERS: &[(&str, &str)] = &[
        ("shader_removals", "to be moved (#10832)"),
        ("physics_toggles", "to be moved (#10832)"),
        ("remove_joint_requests", "to be moved (#10832)"),
        ("physics2d_toggles", "to be moved (#10832)"),
        ("remove_joint2d_requests", "to be moved (#10832)"),
        ("animation_clip_remove_keyframes", "to be moved (#10832)"),
        ("animation_clip_removals", "to be moved (#10832)"),
        ("remove_skeleton2d_requests", "to be moved (#10832)"),
        ("remove_bone2d_requests", "to be moved (#10832)"),
        ("remove_game_camera_requests", "to be moved (#10832)"),
        ("sprite_removals", "to be moved (#10832)"),
        ("sprite_sheet_removals", "to be moved (#10832)"),
        ("sprite_animator_removals", "to be moved (#10832)"),
        ("animation_state_machine_removals", "to be moved (#10832)"),
        ("tilemap_data_removals", "to be moved (#10832)"),
        ("remove_texture_requests", "to be moved (#10832)"),
        ("remove_custom_shader_requests", "a list of shaders, no object (#10832)"),
        ("remove_skybox_requests", "the sky, no object (#10832)"),
        ("input_binding_removals", "key bindings, no object (#10832)"),
        ("remove_tileset_requests", "a list of pictures, no object (#10832)"),
        ("grid_toggles", "a view of the editor, nothing to remove"),
        ("debug_physics_toggles", "a view of the editor, nothing to remove"),
        ("debug_physics2d_toggles", "a view of the editor, nothing to remove"),
    ];
    let source = include_str!("../pending/mod.rs");
    let body = source.split("pub struct PendingCommands {").nth(1).and_then(|rest| rest.split("\n}").next()).expect("the struct");
    let fields: Vec<&str> = body.lines()
        .filter_map(|line| line.trim().strip_prefix("pub ")?.split(':').next())
        .collect();
    assert!(fields.len() > 80 && fields.contains(&"object_changes"), "the fields are not read: {fields:?}");
    let own: Vec<&str> = fields.into_iter()
        .filter(|field| ["remove", "removal", "toggle"].iter().any(|word| field.contains(word)))
        .collect();
    let named: Vec<&str> = OTHERS.iter().map(|(field, _)| *field).collect();
    let new: Vec<_> = own.iter().filter(|field| !named.contains(field)).collect();
    assert!(new.is_empty(), "give these a line in `object_changes!` instead: {new:?}");
    let gone: Vec<_> = named.iter().filter(|field| !own.contains(field)).collect();
    assert!(gone.is_empty(), "these are gone, so take them off the list: {gone:?}");
}
