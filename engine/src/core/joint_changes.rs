//! What the commands change on joints, in 3D and in 2D.

use bevy::prelude::*;

use super::entity_id::find_entity;
use super::history::{HistoryStack, UndoableAction};
use super::pending::*;
use super::physics::JointData;
use super::physics_2d::PhysicsJoint2d;

/// Make, change and remove joints in the order in which the changes were sent, so that the
/// last one counts (#10832). Returns what to tell the browser, in the same order.
pub fn apply_joint_changes(world: &mut World) -> Vec<(String, Option<JointData>)> {
    let pending = &mut *world.resource_mut::<PendingCommands>();
    let changes = std::mem::take(&mut pending.joint_changes);
    changes.into_iter().filter_map(|change| {
        let (JointChange::Create(CreateJointRequest { entity_id, .. })
        | JointChange::Update(UpdateJointRequest { entity_id, .. })
        | JointChange::Remove(RemoveJointRequest { entity_id })) = &change;
        let entity_id = entity_id.clone();
        let (old_joint, new_joint) = change_component(world, &entity_id, |old| match change {
            JointChange::Create(request) => Some(request.joint_data),
            JointChange::Update(update) => old.map(|mut joint| {
                if let Some(v) = update.joint_type { joint.joint_type = v; }
                if let Some(v) = update.connected_entity_id { joint.connected_entity_id = v; }
                if let Some(v) = update.anchor_self { joint.anchor_self = v; }
                if let Some(v) = update.anchor_other { joint.anchor_other = v; }
                if let Some(v) = update.axis { joint.axis = v; }
                if let Some(v) = update.limits { joint.limits = v; }
                if let Some(v) = update.motor { joint.motor = v; }
                joint
            }),
            JointChange::Remove(_) => None,
        })?;
        world.resource_mut::<HistoryStack>().push(UndoableAction::JointChange {
            entity_id: entity_id.clone(),
            old_joint,
            new_joint: new_joint.clone(),
        });
        Some((entity_id, new_joint))
    }).collect()
}

/// [`apply_joint_changes`] for joints in 2D.
pub fn apply_joint2d_changes(world: &mut World) -> Vec<(String, Option<PhysicsJoint2d>)> {
    let pending = &mut *world.resource_mut::<PendingCommands>();
    let changes = std::mem::take(&mut pending.joint2d_changes);
    changes.into_iter().filter_map(|change| {
        let (Joint2dChange::Create(CreateJoint2dRequest { entity_id, .. })
        | Joint2dChange::Update(UpdateJoint2dRequest { entity_id, .. })
        | Joint2dChange::Remove(RemoveJoint2dRequest { entity_id })) = &change;
        let entity_id = entity_id.clone();
        let (old_joint, new_joint) = change_component(world, &entity_id, |old| match change {
            Joint2dChange::Create(request) => Some(request.joint_data),
            Joint2dChange::Update(update) => old.and(Some(update.joint_data)),
            Joint2dChange::Remove(_) => None,
        })?;
        world.resource_mut::<HistoryStack>().push(UndoableAction::Joint2dChange {
            entity_id: entity_id.clone(),
            old_joint,
            new_joint: new_joint.clone(),
        });
        Some((entity_id, new_joint))
    }).collect()
}

/// Replace a component by what `change` makes of it. Returns the old and the new one, or
/// `None` when the object is not there or had and has none.
fn change_component<T: Component + Clone>(
    world: &mut World,
    entity_id: &str,
    change: impl FnOnce(Option<T>) -> Option<T>,
) -> Option<(Option<T>, Option<T>)> {
    let entity = find_entity(world, entity_id)?;
    let mut object = world.entity_mut(entity);
    let old = object.get::<T>().cloned();
    let new = change(old.clone());
    match &new {
        Some(new) => { object.insert(new.clone()); }
        None if old.is_none() => return None,
        None => { object.remove::<T>(); }
    }
    Some((old, new))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::pending::world_with_object;
    use crate::core::physics::JointType;
    use crate::core::physics_2d::JointType2d;

    /// Send `changes` for one object in one frame: "+x" makes a joint with x, "x" changes it,
    /// "-" removes it. Returns what the object is connected to then, what the browser is
    /// told, and the old one of each step of undo.
    #[allow(clippy::type_complexity)]
    fn send(flat: bool, changes: &[&str]) -> (Option<String>, Vec<Option<String>>, Vec<Option<String>>) {
        let (mut world, object) = world_with_object("a");
        for change in changes {
            let mut pending = world.resource_mut::<PendingCommands>();
            let entity_id = "a".to_string();
            let to = change.trim_start_matches('+').to_string();
            let joint2d = PhysicsJoint2d {
                target_entity_id: to.clone(), joint_type: JointType2d::Rope { max_distance: 1.0 }, local_anchor1: [0.0; 2], local_anchor2: [0.0; 2],
            };
            match (flat, change.as_bytes()[0]) {
                (false, b'+') => pending.queue_create_joint(CreateJointRequest { entity_id, joint_data: JointData {
                    joint_type: JointType::Fixed, connected_entity_id: to, anchor_self: [0.0; 3], anchor_other: [0.0; 3],
                    axis: [0.0; 3], limits: None, motor: None,
                } }),
                (false, b'-') => pending.queue_remove_joint(RemoveJointRequest { entity_id }),
                (false, _) => pending.queue_update_joint(UpdateJointRequest {
                    entity_id, connected_entity_id: Some(to), joint_type: None, anchor_self: None, anchor_other: None,
                    axis: None, limits: None, motor: None,
                }),
                (true, b'+') => pending.queue_create_joint2d(CreateJoint2dRequest { entity_id, joint_data: joint2d }),
                (true, b'-') => pending.queue_remove_joint2d(RemoveJoint2dRequest { entity_id }),
                (true, _) => pending.queue_update_joint2d(UpdateJoint2dRequest { entity_id, joint_data: joint2d }),
            }
        }
        let to = |joint: Option<JointData>| joint.map(|joint| joint.connected_entity_id);
        let to2d = |joint: Option<PhysicsJoint2d>| joint.map(|joint| joint.target_entity_id);
        let told = if flat {
            apply_joint2d_changes(&mut world).into_iter().map(|(_, joint)| to2d(joint)).collect()
        } else {
            apply_joint_changes(&mut world).into_iter().map(|(_, joint)| to(joint)).collect()
        };
        let mut steps = Vec::new();
        while let Some(action) = world.resource_mut::<HistoryStack>().pop_undo() {
            steps.insert(0, match action {
                UndoableAction::JointChange { old_joint, .. } => to(old_joint),
                UndoableAction::Joint2dChange { old_joint, .. } => to2d(old_joint),
                other => panic!("not a joint: {}", other.description()),
            });
        }
        let has = if flat { to2d(world.get(object).cloned()) } else { to(world.get(object).cloned()) };
        (has, told, steps)
    }

    #[test]
    fn the_last_of_making_changing_and_removing_a_joint_in_a_frame_counts() {
        let some = |to: &str| Some(to.to_string());
        for flat in [false, true] {
            assert_eq!(send(flat, &["+x", "-"]), (None, vec![some("x"), None], vec![None, some("x")]), "2D: {flat}");
            assert_eq!(
                send(flat, &["+x", "-", "+y"]),
                (some("y"), vec![some("x"), None, some("y")], vec![None, some("x"), None]),
                "2D: {flat}",
            );
            assert_eq!(send(flat, &["+x", "y"]).0, some("y"), "2D: {flat}");
            assert_eq!(send(flat, &["+x", "y", "+z"]).0, some("z"), "2D: {flat}");
            assert_eq!(send(flat, &["+x", "y", "-"]).0, None, "2D: {flat}");
            // A change makes no joint, and without one there is nothing to undo or to tell.
            assert_eq!(send(flat, &["y", "-"]), (None, vec![], vec![]), "2D: {flat}");
        }
    }
}
