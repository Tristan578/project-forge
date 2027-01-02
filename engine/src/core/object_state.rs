//! What one object has, for whoever asks about it.
//!
//! The browser keeps a copy of the selected object's components only, and an object without
//! a component sends no event that says so. The assistant asks about any object, also about
//! one that it changed in the same turn, so it is answered from the world, after the frame
//! has applied its commands (#10647, #10661).

use bevy::prelude::*;
use serde::Serialize;
use serde_json::{Value, json};

use super::animation::{AnimationRegistry, graph_state, playback_state};
use super::animation_clip::AnimationClipData;
use super::entity_id::{EntityId, EntityName};
use super::lighting::LightData;
use super::lod::LodData;
use super::material::MaterialData;
use super::particles::{ParticleData, ParticleEnabled};
use super::physics::{JointData, PhysicsData, PhysicsEnabled};
use super::physics_2d::{Physics2dData, Physics2dEnabled};
use super::scripting::ScriptData;
use super::shader_effects::ShaderEffectData;

/// The state of an object. A part that it does not have is `null`, so "none" is an answer.
/// `found` is false when there is no such object.
pub fn object_state(world: &mut World, entity_id: &str) -> Value {
    let mut ids = world.query::<(Entity, &EntityId)>();
    let Some(entity) = ids.iter(world).find(|(_, id)| id.0 == entity_id).map(|(entity, _)| entity) else {
        return json!({ "entityId": entity_id, "found": false });
    };
    let transform = world.get::<Transform>(entity).map(|transform| {
        let (x, y, z) = transform.rotation.to_euler(EulerRot::XYZ);
        json!({
            "position": transform.translation.to_array(),
            "rotation": [x, y, z],
            "scale": transform.scale.to_array(),
        })
    });
    let playing = world
        .get_resource::<AnimationRegistry>()
        .and_then(|registry| registry.entries.get(entity_id))
        .and_then(|entry| Some((entry, world.get::<AnimationPlayer>(entry.player_entity)?)));
    let animation = playing.map(|(entry, player)| playback_state(entity_id, entry, player));
    let animation_graph = playing.map(|(entry, player)| graph_state(entity_id, entry, player));

    json!({
        "entityId": entity_id,
        "found": true,
        "name": world.get::<EntityName>(entity).map(|name| name.0.clone()),
        "transform": transform,
        "material": part::<MaterialData>(world, entity),
        "light": part::<LightData>(world, entity),
        "physics": part::<PhysicsData>(world, entity),
        "physicsEnabled": world.get::<PhysicsEnabled>(entity).is_some(),
        "physics2dEnabled": world.get::<Physics2dData>(entity).is_some() && world.get::<Physics2dEnabled>(entity).is_some(),
        "joint": part::<JointData>(world, entity),
        "particle": part::<ParticleData>(world, entity),
        "particleEnabled": world.get::<ParticleEnabled>(entity).is_some(),
        "script": part::<ScriptData>(world, entity),
        "shader": part::<ShaderEffectData>(world, entity),
        "animation": animation,
        "animationGraph": animation_graph,
        "animationClip": part::<AnimationClipData>(world, entity),
        "lod": part::<LodData>(world, entity),
    })
}

fn part<T: Component + Serialize>(world: &World, entity: Entity) -> Value {
    world.get::<T>(entity).and_then(|data| serde_json::to_value(data).ok()).unwrap_or(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn world() -> World {
        let mut world = World::new();
        world.spawn((
            EntityId("a".into()),
            EntityName("Crate".into()),
            Transform::from_xyz(1.0, 2.0, 3.0),
            PhysicsData { restitution: 0.75, ..Default::default() },
            PhysicsEnabled,
            MaterialData::default(),
        ));
        world.spawn((EntityId("b".into()), EntityName("Tree".into()), Transform::default()));
        world
    }

    #[test]
    fn answers_with_the_parts_of_the_object_that_was_asked_about() {
        let state = object_state(&mut world(), "a");
        assert_eq!(state["found"], true);
        assert_eq!(state["name"], "Crate");
        assert_eq!(state["transform"]["position"], json!([1.0, 2.0, 3.0]));
        assert_eq!(state["physics"]["restitution"], 0.75);
        assert_eq!(state["physicsEnabled"], true);
        assert!(state["material"].is_object());
    }

    #[test]
    fn says_none_for_every_part_that_the_object_does_not_have() {
        let state = object_state(&mut world(), "b");
        assert_eq!(state["found"], true);
        for part in ["material", "light", "physics", "joint", "particle", "script", "shader", "animation", "animationGraph", "animationClip"] {
            assert!(state.as_object().unwrap().contains_key(part), "{part} must be in the answer");
            assert!(state[part].is_null(), "{part}: {}", state[part]);
        }
        assert_eq!(state["physicsEnabled"], false);
        assert_eq!(state["particleEnabled"], false);
    }

    #[test]
    fn gives_the_detail_levels_that_the_creator_has_set() {
        let mut world = world();
        world.spawn((EntityId("c".into()), LodData { lod_distances: [8.0, 16.0, 32.0], ..Default::default() }));
        assert_eq!(object_state(&mut world, "c")["lod"]["lod_distances"], json!([8.0, 16.0, 32.0]));
        assert!(object_state(&mut world, "b")["lod"].is_null());
    }

    #[test]
    fn says_when_there_is_no_such_object() {
        assert_eq!(object_state(&mut world(), "gone")["found"], false);
    }
}
