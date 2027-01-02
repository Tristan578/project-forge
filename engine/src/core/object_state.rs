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

    let mut response = json!({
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
    });
    let diagnostic = temporary_gltf_animation_diagnostic(world, entity, entity_id);
    if !diagnostic.is_null() {
        response["temporaryGltfAnimationDiagnostic"] = diagnostic;
    }
    response
}

// TEMPORARY diagnostic on draft #11126 only (#11127). Remove this field
// and helper before any corrective merge; do not ship a debug API.
fn temporary_gltf_animation_diagnostic(world: &World, owner: Entity, owner_id: &str) -> Value {
    use bevy::animation::{AnimatedBy, AnimationTargetId};
    use bevy::gltf::Gltf;
    use super::animation::HasAnimations;
    use super::asset_manager::{AssetKind, AssetRef, GltfSceneSpawned, GltfSourceHandle};

    if !world.get::<AssetRef>(owner).is_some_and(|asset| asset.asset_type == AssetKind::GltfModel)
        && world.get::<GltfSourceHandle>(owner).is_none() {
        return Value::Null;
    }
    let registry = world.get_resource::<AnimationRegistry>();
    let registered = registry.and_then(|r| r.entries.get(owner_id));
    let source = world.get::<GltfSourceHandle>(owner);
    let asset = source.and_then(|h| world.get_resource::<Assets<Gltf>>()?.get(&h.0));
    let mut todo = vec![owner];
    let mut visited = std::collections::HashSet::new();
    let mut players = Vec::new();
    let mut targets = 0usize;
    let mut animated_by = 0usize;
    let mut truncated = false;
    while let Some(entity) = todo.pop() {
        if !visited.insert(entity) {
            continue;
        }
        if visited.len() > 1024 {
            truncated = true;
            break;
        }
        if world.get::<AnimationTargetId>(entity).is_some() { targets += 1; }
        if world.get::<AnimatedBy>(entity).is_some() { animated_by += 1; }
        if world.get::<AnimationPlayer>(entity).is_some() {
            let mut ancestor = entity;
            let mut nearest_owner = None;
            let mut source_found = false;
            for _ in 0..20 {
                if nearest_owner.is_none() {
                    nearest_owner = world.get::<EntityId>(ancestor).map(|id| id.0.clone());
                }
                source_found |= world.get::<GltfSourceHandle>(ancestor).is_some();
                let Some(parent) = world.get::<ChildOf>(ancestor) else { break };
                ancestor = parent.parent();
            }
            let entry = registry.and_then(|r| r.entries.iter().find(|(_, e)| e.player_entity == entity));
            players.push(json!({
                "entity": format!("{entity:?}"),
                "hasAnimationsMarker": world.get::<HasAnimations>(entity).is_some(),
                "nearestOwnerIdWithinRegistrationBound": nearest_owner,
                "sourceHandleWithinRegistrationBound": source_found,
                "registeredForId": entry.map(|(id, _)| id),
            }));
        }
        if let Some(children) = world.get::<Children>(entity) {
            todo.extend(children.iter());
        }
    }
    json!({
        "owner": format!("{owner:?}"),
        "ownerHasSource": source.is_some(),
        "sourceAssetLoaded": asset.is_some(),
        "sourceNamedClips": asset.map(|g| g.named_animations.keys().map(|n| n.to_string()).collect::<Vec<_>>()),
        "worldSceneSpawned": world.get::<GltfSceneSpawned>(owner).is_some(),
        "registeredPlayer": registered.map(|r| format!("{:?}", r.player_entity)),
        "registeredPlayerAlive": registered.is_some_and(|r| world.get::<AnimationPlayer>(r.player_entity).is_some()),
        "visited": visited.len(),
        "truncated": truncated,
        "targets": targets,
        "animatedBy": animated_by,
        "players": players,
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
    fn says_when_there_is_no_such_object() {
        assert_eq!(object_state(&mut world(), "gone")["found"], false);
    }
}
