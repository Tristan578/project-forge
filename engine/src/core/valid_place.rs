//! An object never keeps a place that is not a number (#10810).
//!
//! A force or a speed beyond the range of the engine's numbers gives such a place. One of
//! them is enough to stop the physics of the others: they fall through the ground.

use bevy::ecs::entity::{EntityHashMap, EntityHashSet};
use bevy::prelude::*;
use bevy::transform::TransformSystems;
use bevy_rapier2d::prelude as dim2;
use bevy_rapier3d::prelude as dim3;

use super::entity_id::EntityId;

/// Before the place is shown, and before the next step of the physics takes it over.
pub(crate) fn add_systems(app: &mut App) {
    app.add_systems(
        PostUpdate,
        go_back_to_the_last_valid_place
            .after(dim3::PhysicsSet::Writeback)
            .after(dim2::PhysicsSet::Writeback)
            .before(TransformSystems::Propagate),
    );
}

/// The object is then at rest: the speed of its body is no number either.
#[allow(clippy::type_complexity)]
fn go_back_to_the_last_valid_place(
    mut moved: Query<(Entity, &EntityId, &mut Transform), Changed<Transform>>,
    mut removed: RemovedComponents<EntityId>,
    mut bodies_3d: Query<&mut dim3::RapierRigidBodySet>,
    mut bodies_2d: Query<&mut dim2::RapierRigidBodySet>,
    mut velocities: Query<(Option<&mut dim3::Velocity>, Option<&mut dim2::Velocity>)>,
    mut last: Local<EntityHashMap<Transform>>,
    mut reported: Local<EntityHashSet>,
) {
    for entity in removed.read() {
        last.remove(&entity);
        reported.remove(&entity);
    }
    for (entity, id, mut transform) in &mut moved {
        if transform.is_finite() {
            last.insert(entity, *transform);
            continue;
        }
        *transform = last.get(&entity).copied().unwrap_or_default();
        if reported.insert(entity) {
            tracing::warn!(
                "'{}' got a place that is not a number, and went back to its last one",
                id.0
            );
        }
        for mut set in &mut bodies_3d {
            let Some(body) = set.entity2body().get(&entity).copied() else {
                continue;
            };
            if let Some(body) = set.bodies.get_mut(body) {
                body.set_linvel(Vec3::ZERO, true);
                body.set_angvel(Vec3::ZERO, true);
                body.reset_forces(true);
                body.reset_torques(true);
            }
        }
        for mut set in &mut bodies_2d {
            let Some(body) = set.entity2body().get(&entity).copied() else {
                continue;
            };
            if let Some(body) = set.bodies.get_mut(body) {
                body.set_linvel(Vec2::ZERO, true);
                body.set_angvel(0.0, true);
                body.reset_forces(true);
                body.reset_torques(true);
            }
        }
        if let Ok((in_3d, in_2d)) = velocities.get_mut(entity) {
            in_3d
                .into_iter()
                .for_each(|mut velocity| *velocity = default());
            in_2d
                .into_iter()
                .for_each(|mut velocity| *velocity = default());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use dim2::{Collider, NoUserData, RapierPhysicsPlugin, RigidBody, Velocity};

    #[test]
    fn a_2d_body_without_a_number_goes_back_and_falls_on() {
        let mut app = App::new();
        app.add_plugins((
            MinimalPlugins,
            TransformPlugin,
            RapierPhysicsPlugin::<NoUserData>::default(),
        ))
        .insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
            std::time::Duration::from_millis(16),
        ));
        add_systems(&mut app);
        let mut body = |x: f32| {
            let place = Transform::from_xyz(x, 0.0, 0.0);
            app.world_mut()
                .spawn((
                    EntityId(x.to_string()),
                    place,
                    RigidBody::Dynamic,
                    Collider::ball(0.5),
                    Velocity::zero(),
                ))
                .id()
        };
        let [broken, other] = [0.0, 5.0].map(&mut body);
        app.finish();
        app.cleanup();
        for _ in 0..10 {
            app.update();
        }
        let place =
            |app: &App, body: Entity| app.world().get::<Transform>(body).unwrap().translation;
        let before = place(&app, broken);
        app.world_mut().get_mut::<Velocity>(broken).unwrap().linear = Vec2::splat(f32::NAN);
        app.update();
        assert_eq!(place(&app, broken), before);
        for _ in 0..30 {
            app.update();
        }
        let (broken, other) = (place(&app, broken), place(&app, other));
        assert!(broken.y < before.y - 0.5 && broken.x == 0.0, "{broken}");
        assert!(
            other.y < broken.y && other.is_finite(),
            "the other one never stopped: {other}"
        );
    }
}
