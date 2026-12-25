#![cfg(test)]
//! Several changes that the person made as one are undone and redone as one (#10680).

use bevy::prelude::*;

use crate::core::entity_factory::{apply_redo_requests, apply_spawn_requests, apply_undo_requests};
use crate::core::entity_id::EntityId;
use crate::core::history::{
    close_history_group, open_history_group, queue_group_request_from_bridge, queue_redo_from_bridge,
    queue_undo_from_bridge, GroupRequest, HistoryStack,
};
use crate::core::pending_commands::{EntityType, PendingCommands, PhysicsToggle, PhysicsUpdate, SpawnRequest};
use crate::core::physics::{
    apply_physics_toggles, apply_physics_updates, PhysicsData, PhysicsEnabled, PhysicsPatch, RigidBodyKind,
};
use crate::core::quality::QualitySettings;

/// The engine's order: begin, edits, undo and redo, end.
fn app() -> App {
    let mut app = App::new();
    app.insert_resource(PendingCommands::default())
        .init_resource::<HistoryStack>()
        .insert_resource(Assets::<Mesh>::default())
        .insert_resource(Assets::<StandardMaterial>::default())
        .insert_resource(QualitySettings::default())
        .add_systems(First, open_history_group)
        .add_systems(
            Update,
            (
                apply_spawn_requests,
                apply_physics_toggles,
                apply_physics_updates,
                apply_undo_requests,
                apply_redo_requests,
            )
                .chain(),
        )
        .add_systems(Last, close_history_group);
    app
}

fn begin(label: &str) {
    queue_group_request_from_bridge(GroupRequest::Begin(label.into()));
}

fn end() {
    queue_group_request_from_bridge(GroupRequest::End);
}

fn undo(app: &mut App) {
    queue_undo_from_bridge();
    app.update();
}

fn redo(app: &mut App) {
    queue_redo_from_bridge();
    app.update();
}

fn pending(app: &mut App) -> Mut<'_, PendingCommands> {
    app.world_mut().resource_mut::<PendingCommands>()
}

fn spawn(app: &mut App, id: &str) {
    pending(app).spawn_requests.push(SpawnRequest {
        entity_type: EntityType::Cube,
        name: Some(id.into()),
        position: Some(Vec3::Y),
        id: Some(id.into()),
    });
}

fn toggle(app: &mut App, id: &str, enabled: bool) {
    pending(app).physics_toggles.push(PhysicsToggle { entity_id: id.into(), enabled });
}

fn set_friction(app: &mut App, id: &str, friction: f32) {
    pending(app).physics_updates.push(PhysicsUpdate {
        entity_id: id.into(),
        patch: PhysicsPatch { friction: Some(friction), body_type: Some(RigidBodyKind::Fixed), ..default() },
    });
}

/// Friction, and whether physics is on. `None`: there is no such object, or it has no data.
fn physics(app: &mut App, id: &str) -> Option<(f32, bool)> {
    let world = app.world_mut();
    let mut query = world.query::<(&EntityId, &PhysicsData, Has<PhysicsEnabled>)>();
    query.iter(world).find(|(eid, ..)| eid.0 == id).map(|(_, data, on)| (data.friction, on))
}

fn exists(app: &mut App, id: &str) -> bool {
    let world = app.world_mut();
    world.query::<&EntityId>().iter(world).any(|eid| eid.0 == id)
}

fn next_undo(app: &App) -> Option<String> {
    app.world().resource::<HistoryStack>().undo_description()
}

#[test]
fn an_object_made_in_several_steps_goes_and_comes_back_as_one() {
    let mut app = app();
    begin("Add a player");
    spawn(&mut app, "player");
    app.update();
    toggle(&mut app, "player", true);
    set_friction(&mut app, "player", 0.125);
    end();
    app.update();
    assert_eq!(physics(&mut app, "player"), Some((0.125, true)));
    assert_eq!(next_undo(&app).as_deref(), Some("Add a player"));

    for _ in 0..2 {
        undo(&mut app);
        assert!(!exists(&mut app, "player"));
        assert_eq!(next_undo(&app), None, "one step, not several");
        redo(&mut app);
        assert_eq!(physics(&mut app, "player"), Some((0.125, true)), "each part finds what the one before made");
    }
}

#[test]
fn switching_physics_is_a_step() {
    let mut app = app();
    spawn(&mut app, "box");
    app.update();
    toggle(&mut app, "box", true);
    app.update();
    let on = physics(&mut app, "box");
    assert_eq!(next_undo(&app).as_deref(), Some("Turn Physics On"));
    undo(&mut app);
    assert_eq!(physics(&mut app, "box"), None);
    redo(&mut app);
    assert_eq!(physics(&mut app, "box"), on);

    toggle(&mut app, "box", false);
    app.update();
    undo(&mut app);
    assert_eq!(physics(&mut app, "box"), on);

    // What changes nothing is no step, and leaves the redo steps alone.
    toggle(&mut app, "box", true);
    app.update();
    assert!(app.world().resource::<HistoryStack>().can_redo());
}

#[test]
fn a_floor_in_a_stretched_parent_is_a_ground() {
    let mut app = app();
    let group = app.world_mut().spawn(Transform::from_scale(Vec3::new(10.0, 1.0, 10.0))).id();
    app.world_mut().spawn((EntityId("floor".into()), EntityType::Cube, ChildOf(group), Transform::default()));
    toggle(&mut app, "floor", true);
    app.update();
    let world = app.world_mut();
    let body = world.query::<&PhysicsData>().single(world).unwrap().body_type.clone();
    assert_eq!(body, RigidBodyKind::Fixed);
}

#[test]
fn an_update_in_the_frame_of_the_first_toggle_is_kept() {
    let mut app = app();
    spawn(&mut app, "box");
    app.update();
    // Sent the wrong way round, too: the toggle runs first.
    set_friction(&mut app, "box", 0.75);
    toggle(&mut app, "box", true);
    app.update();
    assert_eq!(physics(&mut app, "box"), Some((0.75, true)));
}

#[test]
fn on_and_off_in_one_frame_ends_off() {
    let mut app = app();
    spawn(&mut app, "box");
    app.update();
    toggle(&mut app, "box", true);
    toggle(&mut app, "box", false);
    app.update();
    assert!(!physics(&mut app, "box").unwrap().1);
    undo(&mut app);
    assert!(physics(&mut app, "box").unwrap().1);
    undo(&mut app);
    assert_eq!(physics(&mut app, "box"), None);
}

#[test]
fn a_group_sent_in_one_frame_holds_what_was_sent_with_it_and_an_empty_one_is_no_step() {
    let mut app = app();
    spawn(&mut app, "a");
    app.update();
    begin("Nothing");
    end();
    app.update();
    assert_eq!(next_undo(&app).as_deref(), Some("Create 'a'"));

    begin("Two");
    spawn(&mut app, "b");
    spawn(&mut app, "c");
    end();
    app.update();
    spawn(&mut app, "d");
    app.update();
    undo(&mut app);
    assert!(exists(&mut app, "c") && !exists(&mut app, "d"), "what comes after the end is a step of its own");
    undo(&mut app);
    assert!(exists(&mut app, "a") && !exists(&mut app, "b") && !exists(&mut app, "c"));
}

#[test]
fn undo_in_an_open_group_takes_back_the_group_so_far() {
    let mut app = app();
    begin("Open");
    spawn(&mut app, "a");
    app.update();
    assert!(app.world().resource::<HistoryStack>().can_undo());
    undo(&mut app);
    assert!(!exists(&mut app, "a"));
    end();
    app.update();
    spawn(&mut app, "b");
    app.update();
    assert_eq!(next_undo(&app).as_deref(), Some("Create 'b'"));
}

#[test]
fn a_group_that_nobody_ends_is_ended_after_ten_seconds_at_any_frame_rate() {
    for frame in [1.0 / 144.0, 1.0 / 60.0, 1.0] {
        let mut app = app();
        app.init_resource::<Time<Real>>();
        begin("Broken");
        spawn(&mut app, "a");
        let mut seconds = 0.0;
        while seconds < 9.0 {
            app.world_mut().resource_mut::<Time<Real>>().advance_by(std::time::Duration::from_secs_f64(frame));
            app.update();
            seconds += frame;
        }
        spawn(&mut app, "b");
        app.update();
        while seconds < 12.0 {
            app.world_mut().resource_mut::<Time<Real>>().advance_by(std::time::Duration::from_secs_f64(frame));
            app.update();
            seconds += frame;
        }
        // No longer a part of it.
        spawn(&mut app, "c");
        app.update();
        let history = app.world().resource::<HistoryStack>();
        assert_eq!(history.undo_description().as_deref(), Some("Create 'c'"), "frames of {frame} s");
        undo(&mut app);
        assert_eq!(app.world().resource::<HistoryStack>().undo_description().as_deref(), Some("Broken"));
    }
}

#[test]
fn a_scene_that_is_cleared_inside_a_group_leaves_one_step_for_the_new_one() {
    let mut app = app();
    // As `apply_new_scene`, before the commands of the frame.
    #[derive(Resource)]
    struct NewScene(bool);
    app.insert_resource(NewScene(false)).add_systems(
        Update,
        (|mut asked: ResMut<NewScene>, mut history: ResMut<HistoryStack>| {
            if std::mem::take(&mut asked.0) {
                history.clear();
            }
        })
        .before(apply_spawn_requests),
    );
    spawn(&mut app, "old");
    app.update();

    begin("Create scene");
    app.world_mut().resource_mut::<NewScene>().0 = true;
    spawn(&mut app, "a");
    spawn(&mut app, "b");
    end();
    app.update();
    assert_eq!(next_undo(&app).as_deref(), Some("Create scene"));
    undo(&mut app);
    assert_eq!(next_undo(&app), None, "the old scene is not in the history");
    assert!(app.world_mut().query::<&EntityId>().iter(app.world()).all(|id| id.0 == "old"));
    // A clear without a group ends nothing.
    redo(&mut app);
    app.world_mut().resource_mut::<NewScene>().0 = true;
    app.update();
    assert_eq!(next_undo(&app), None);
    spawn(&mut app, "c");
    app.update();
    assert_eq!(next_undo(&app).as_deref(), Some("Create 'c'"));
}
