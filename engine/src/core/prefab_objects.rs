//! Objects that follow a prefab: placed with everything they have, or changed to follow it.
//!
//! All objects of one request are written in one frame and are one step of Undo (#10049).
//! What a prefab is, and which parts of an object follow it, the browser knows.

use bevy::prelude::*;
use serde::Deserialize;

use super::audio::{AudioData, AudioEnabled};
use super::component_resync::ComponentResync;
use super::entity_factory::{is_valid_override_id, queue_resync, redo_step};
use super::entity_id::{EntityId, EntityName};
use super::history::{EntitySnapshot, HistoryStack, TransformSnapshot, UndoableAction};
use super::lighting::LightData;
use super::material::MaterialData;
use super::particles::{ParticleData, ParticleEnabled};
use super::pending_commands::{EntityType, PendingCommands};
use super::physics::{PhysicsData, PhysicsEnabled};
use super::scripting::ScriptData;

#[derive(Debug, Clone, Deserialize)]
pub struct PrefabObjectsRequest {
    /// What the undo button names.
    pub label: String,
    /// A parent comes before what is in it.
    pub objects: Vec<PrefabObject>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PrefabObject {
    pub entity_id: String,
    /// For a new object. Without it, the object is in the scene.
    pub entity_type: Option<EntityType>,
    /// For a new object that is in another one.
    pub parent_id: Option<String>,
    pub parts: Vec<PrefabPart>,
}

/// One part of an object, whole. `null` is an object without it.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", from = "PartWire")]
pub enum PrefabPart {
    Name(String),
    Transform(Transform),
    Material(Option<MaterialData>),
    Light(Option<LightData>),
    Physics(Option<PhysicsData>, bool),
    Script(Option<ScriptData>),
    Audio(Option<AudioData>, bool),
    Particle(Option<ParticleData>, bool),
}

/// A part as the browser sends it: angles in radians, and what is there is on.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum PartWire {
    Name(String),
    Transform { position: Vec3, rotation: Vec3, scale: Vec3 },
    Material(Option<MaterialData>),
    Light(Option<LightData>),
    Physics(Option<PhysicsData>),
    Script(Option<ScriptData>),
    Audio(Option<AudioData>),
    Particle(Option<ParticleData>),
}

impl From<PartWire> for PrefabPart {
    fn from(part: PartWire) -> Self {
        match part {
            PartWire::Name(name) => Self::Name(name),
            PartWire::Transform { position, rotation, scale } => Self::Transform(Transform {
                translation: position,
                rotation: Quat::from_euler(EulerRot::XYZ, rotation.x, rotation.y, rotation.z),
                scale,
            }),
            PartWire::Material(data) => Self::Material(data),
            PartWire::Light(data) => Self::Light(data),
            PartWire::Physics(data) => { let on = data.is_some(); Self::Physics(data, on) }
            PartWire::Script(data) => Self::Script(data),
            PartWire::Audio(data) => { let on = data.is_some(); Self::Audio(data, on) }
            PartWire::Particle(data) => { let on = data.is_some(); Self::Particle(data, on) }
        }
    }
}

impl PrefabObjectsRequest {
    /// Refuse all of it when a part of it cannot be done: half a prefab is worse than none.
    pub fn check(&self) -> Result<(), String> {
        for PrefabObject { entity_id, entity_type, parts, .. } in &self.objects {
            if !is_valid_override_id(entity_id) {
                return Err("an object has no valid id".to_string());
            }
            // The others need a mesh, a picture or a grid that a prefab does not hold.
            let is_shape = |kind: &EntityType| {
                use EntityType::*;
                matches!(kind, Cube | Sphere | Plane | Cylinder | Cone | Torus | Capsule | PointLight | DirectionalLight | SpotLight)
            };
            if let Some(kind) = entity_type.as_ref().filter(|kind| !is_shape(kind)) {
                return Err(format!("a prefab cannot make a {}", kind.default_name()));
            }
            for part in parts {
                if let PrefabPart::Transform(to) = part {
                    let is_flat = to.scale.abs().min_element() < f32::EPSILON;
                    if !to.is_finite() || is_flat {
                        return Err(format!("the position, angle or size of {entity_id} is not a usable number"));
                    }
                }
            }
        }
        Ok(())
    }
}

/// Write the objects that were asked for.
pub fn apply_prefab_objects(world: &mut World) {
    let mut pending = world.resource_mut::<PendingCommands>();
    let requests = std::mem::take(&mut pending.prefab_objects_requests);
    for PrefabObjectsRequest { label, objects } in requests {
        let mut actions = Vec::new();
        for PrefabObject { entity_id, entity_type, parent_id, parts } in objects {
            let is_there = find(world, &entity_id).is_some();
            if let Some(kind) = entity_type.filter(|_| !is_there) {
                let place = TransformSnapshot::from(&Transform::IDENTITY);
                let mut snapshot = EntitySnapshot::new(entity_id.clone(), kind, String::new(), place);
                snapshot.parent_id = parent_id;
                let spawn = UndoableAction::Spawn { snapshot };
                if let Err(error) = world.run_system_cached_with(redo_step, &spawn) {
                    tracing::error!("A prefab object was not made: {error}");
                    continue;
                }
                actions.push(spawn);
            }
            if let Some(old) = write_parts(world, &entity_id, &parts) {
                actions.push(UndoableAction::PrefabParts { entity_id, old, new: parts });
            }
        }
        if !actions.is_empty() {
            world.resource_mut::<HistoryStack>().push(UndoableAction::Group { label, actions });
        }
    }
}

fn find(world: &mut World, id: &str) -> Option<Entity> {
    world.query::<(Entity, &EntityId)>().iter(world).find(|(_, own)| own.0 == id).map(|(entity, _)| entity)
}

/// Give an object these parts, and tell the browser.
/// Returns what it had in their place, or `None` when there is no such object.
pub fn write_parts(world: &mut World, id: &str, parts: &[PrefabPart]) -> Option<Vec<PrefabPart>> {
    let entity = find(world, id)?;
    let mut object = world.entity_mut(entity);
    Some(parts.iter().map(|part| write(&mut object, id.to_string(), part.clone())).collect())
}

fn write(object: &mut EntityWorldMut, entity_id: String, part: PrefabPart) -> PrefabPart {
    use PrefabPart::*;
    let report = |resync| queue_resync(resync, "prefab");
    match part {
        // The scene graph sees a new name by itself.
        Name(name) => Name(swap(object, Some(EntityName(name))).map(|old| old.0).unwrap_or_default()),
        Transform(to) => {
            report(ComponentResync::Transform { entity_id, transform: TransformSnapshot::from(&to) });
            Transform(swap(object, Some(to)).unwrap_or_default())
        }
        Material(new) => {
            if let Some(data) = new.clone() {
                report(ComponentResync::Material { entity_id, data });
            }
            Material(swap(object, new))
        }
        Light(new) => {
            if let Some(data) = new.clone() {
                report(ComponentResync::Light { entity_id, data });
            }
            Light(swap(object, new))
        }
        Physics(new, enabled) => {
            // The event has no way to say "none". Switched off, the box is empty.
            report(ComponentResync::Physics { entity_id, data: new.clone().unwrap_or_default(), enabled });
            Physics(swap(object, new), switch(object, PhysicsEnabled, enabled))
        }
        Script(new) => {
            report(ComponentResync::Script { entity_id, data: new.clone() });
            Script(swap(object, new))
        }
        Audio(new, enabled) => {
            report(ComponentResync::Audio { entity_id, data: new.clone() });
            Audio(swap(object, new), switch(object, AudioEnabled, enabled))
        }
        Particle(new, enabled) => {
            report(ComponentResync::Particle { entity_id, data: new.clone(), enabled });
            Particle(swap(object, new), switch(object, ParticleEnabled, enabled))
        }
    }
}

fn swap<T: Component + Clone>(object: &mut EntityWorldMut, new: Option<T>) -> Option<T> {
    let old = object.get::<T>().cloned();
    match new {
        Some(new) => object.insert(new),
        None => object.remove::<T>(),
    };
    old
}

/// Returns whether it was on.
fn switch<T: Component>(object: &mut EntityWorldMut, marker: T, on: bool) -> bool {
    let was_on = object.contains::<T>();
    if on {
        object.insert(marker);
    } else {
        object.remove::<T>();
    }
    was_on
}
