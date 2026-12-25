//! Scene graph tracking and serialization.
//!
//! Tracks all entities with EntityId and serializes them for the React hierarchy panel.
//! Emits SCENE_GRAPH_UPDATE events when the graph changes.

use bevy::ecs::system::SystemParam;
use bevy::prelude::*;
use serde::Serialize;
use std::collections::HashMap;

use super::audio::{AudioData, AudioEnabled};
use super::entity_id::{EntityId, EntityName, EntityVisible};
use super::game_components::GameComponents;
use super::particles::{ParticleData, ParticleEnabled};
use super::pending_commands::PendingCommands;
use super::physics::{PhysicsData, PhysicsEnabled};
use super::root_order::RootOrder;
use super::scripting::ScriptData;
use super::terrain::TerrainEnabled;

/// Data for a single node in the scene graph.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SceneNodeData {
    pub entity_id: String,
    pub name: String,
    pub parent_id: Option<String>,
    pub children: Vec<String>,
    pub components: Vec<String>,
    pub visible: bool,
}

/// Full scene graph data sent to React.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SceneGraphData {
    pub nodes: HashMap<String, SceneNodeData>,
    pub root_ids: Vec<String>,
}

/// Resource that caches the current scene graph.
#[derive(Resource, Default)]
pub struct SceneGraphCache {
    pub data: SceneGraphData,
    /// Whether the browser still has to get `data`.
    pub dirty: bool,
}

/// Event fired when scene graph needs to be sent to React.
#[derive(Event)]
pub struct SceneGraphUpdateEvent {
    pub data: SceneGraphData,
}

/// What the node query yields for one entity.
type NodeHit<'a> = (
    Entity,
    &'a EntityId,
    Option<&'a EntityName>,
    Option<&'a EntityVisible>,
    Option<&'a ChildOf>,
    Option<&'a Children>,
);

/// What `visual_query` yields for one entity.
type VisualHit<'a> = (
    Option<&'a Mesh3d>,
    Option<&'a PointLight>,
    Option<&'a DirectionalLight>,
    Option<&'a SpotLight>,
    Option<&'a TerrainEnabled>,
);

/// What `gameplay_query` yields for one entity.
type GameplayHit<'a> = (
    Option<&'a PhysicsData>,
    Option<&'a PhysicsEnabled>,
    Option<&'a AudioData>,
    Option<&'a AudioEnabled>,
    Option<&'a ScriptData>,
    Option<&'a ParticleData>,
    Option<&'a ParticleEnabled>,
    Option<&'a GameComponents>,
);

/// Everything that can change the graph. Building it costs time that grows with the scene,
/// so an idle frame must not (#10628).
#[derive(SystemParam)]
pub struct SceneGraphChanges<'w, 's> {
    entities: Query<'w, 's, (), Added<EntityId>>,
    nodes: Query<
        'w,
        's,
        (),
        (
            With<EntityId>,
            Or<(
                Or<(
                    Changed<EntityId>,
                    Changed<EntityName>,
                    Changed<EntityVisible>,
                    Changed<ChildOf>,
                    // Also the order of siblings.
                    Changed<Children>,
                )>,
                Or<(
                    Added<Mesh3d>,
                    Added<PointLight>,
                    Added<DirectionalLight>,
                    Added<SpotLight>,
                    Added<TerrainEnabled>,
                )>,
                Or<(
                    Added<PhysicsData>,
                    Added<PhysicsEnabled>,
                    Added<AudioData>,
                    Added<AudioEnabled>,
                    Added<ScriptData>,
                    Added<ParticleData>,
                    Added<ParticleEnabled>,
                    Added<GameComponents>,
                )>,
            )>,
        ),
    >,
    removed_entities: RemovedComponents<'w, 's, EntityId>,
    removed_nodes: (
        RemovedComponents<'w, 's, EntityName>,
        RemovedComponents<'w, 's, EntityVisible>,
        RemovedComponents<'w, 's, ChildOf>,
        RemovedComponents<'w, 's, Children>,
    ),
    removed_visuals: (
        RemovedComponents<'w, 's, Mesh3d>,
        RemovedComponents<'w, 's, PointLight>,
        RemovedComponents<'w, 's, DirectionalLight>,
        RemovedComponents<'w, 's, SpotLight>,
        RemovedComponents<'w, 's, TerrainEnabled>,
    ),
    removed_gameplay: (
        RemovedComponents<'w, 's, PhysicsData>,
        RemovedComponents<'w, 's, PhysicsEnabled>,
        RemovedComponents<'w, 's, AudioData>,
        RemovedComponents<'w, 's, AudioEnabled>,
        RemovedComponents<'w, 's, ScriptData>,
        RemovedComponents<'w, 's, ParticleData>,
        RemovedComponents<'w, 's, ParticleEnabled>,
        RemovedComponents<'w, 's, GameComponents>,
    ),
}

/// Whether anything was removed since the last call.
macro_rules! any_removed {
    ($removed:expr; $($index:tt)+) => {{
        let mut any = false;
        // Each is read to its end: one that is left would count again in the next frame.
        $(any |= $removed.$index.read().count() > 0;)+
        any
    }};
}

impl SceneGraphChanges<'_, '_> {
    /// @returns Whether an object came or went, and whether anything else may have changed.
    fn take(&mut self) -> (bool, bool) {
        let replaced = self.removed_entities.read().count() > 0 || !self.entities.is_empty();
        let removed = any_removed!(self.removed_nodes; 0 1 2 3)
            | any_removed!(self.removed_visuals; 0 1 2 3 4)
            | any_removed!(self.removed_gameplay; 0 1 2 3 4 5 6 7);
        (replaced, removed || !self.nodes.is_empty())
    }
}

/// System that builds the scene graph from entities, in the frames in which it can differ.
///
/// It is sent only when it does differ, or when an object came or went: a scene that is
/// loaded again has the same graph, and the browser waits for it (`watchForSceneApplied`).
///
/// The detection queries are split in two only to stay clear of Bevy's 15-wide
/// query tuple limit; the split carries no meaning. Both are all-`Option<&T>`,
/// so they match every entity and `.get(entity)` always resolves.
pub fn build_scene_graph(
    query: Query<NodeHit<'static>>,
    parent_query: Query<&EntityId>,
    visual_query: Query<VisualHit<'static>>,
    gameplay_query: Query<GameplayHit<'static>>,
    order: Option<Res<RootOrder>>,
    mut changes: SceneGraphChanges,
    mut cache: ResMut<SceneGraphCache>,
) {
    let (replaced, touched) = changes.take();
    // A move at the top level changes nothing else.
    let reordered = order.as_ref().is_some_and(|order| order.is_changed());
    if !replaced && !touched && !reordered && !cache.dirty {
        return;
    }

    let mut nodes = HashMap::new();
    let mut root_ids = Vec::new();

    for (entity, entity_id, name, visible, child_of, children) in query.iter() {
        let id = entity_id.0.clone();

        // Get parent ID if exists
        let parent_id = child_of.and_then(|c| {
            parent_query.get(c.parent()).ok().map(|pid| pid.0.clone())
        });

        // Get children IDs
        let child_ids: Vec<String> = children
            .map(|c| {
                c.iter()
                    .filter_map(|child| parent_query.get(child).ok().map(|cid| cid.0.clone()))
                    .collect()
            })
            .unwrap_or_default();

        // Build component list (for icons in hierarchy)
        let components = detect_components(
            visual_query.get(entity).ok(),
            gameplay_query.get(entity).ok(),
        );

        let node = SceneNodeData {
            entity_id: id.clone(),
            name: name.map(|n| n.0.clone()).unwrap_or_else(|| "Entity".to_string()),
            parent_id: parent_id.clone(),
            children: child_ids,
            components,
            visible: visible.map(|v| v.0).unwrap_or(true),
        };

        // Track root nodes
        if parent_id.is_none() {
            root_ids.push(id.clone());
        }

        nodes.insert(id, node);
    }

    keep_root_order(&cache.data.root_ids, &mut root_ids);
    if let Some(order) = order {
        order.sort(&mut root_ids);
    }
    let data = SceneGraphData { nodes, root_ids };
    if replaced || data != cache.data {
        cache.data = data;
        cache.dirty = true;
    }
}

/// Keep the roots in the order they had, with new ones at the end.
///
/// `RootOrder` decides afterwards. It does not know what a running game makes, and Bevy lists
/// objects by archetype, so adding a component to one would move it in the hierarchy.
fn keep_root_order(before: &[String], root_ids: &mut [String]) {
    let place: HashMap<&str, usize> = before.iter().enumerate().map(|(at, id)| (id.as_str(), at)).collect();
    root_ids.sort_by_key(|id| place.get(id.as_str()).copied().unwrap_or(usize::MAX));
}

/// Has the graph of the next scene sent, also when it is the same as the one before.
///
/// Must run before the systems that take these requests.
pub fn send_graph_of_next_scene(pending: Res<PendingCommands>, mut cache: ResMut<SceneGraphCache>) {
    if !pending.scene_load_requests.is_empty() || !pending.new_scene_requests.is_empty() {
        cache.dirty = true;
    }
}

/// Detect what notable components an entity has.
///
/// The emitted strings are the Rust type names, and they are a WIRE CONTRACT:
/// `SceneNodeData` carries no entity-type field, so the JS side classifies every
/// entity by matching these names as string literals — `'PhysicsData'`,
/// `'PointLight'`, `'Mesh3d'` and the rest appear in a dozen editor surfaces
/// (light counts, the entity picker, LOD gating, the physics-feel panel, the
/// scene statistics). Renaming one here silently returns that consumer to its
/// fallback branch; it is a breaking change, not a refactor.
fn detect_components(visual: Option<VisualHit<'_>>, gameplay: Option<GameplayHit<'_>>) -> Vec<String> {
    let (mesh, point, directional, spot, terrain) = visual.unwrap_or_default();
    let (physics, physics_enabled, audio, audio_enabled, script, particle, particle_enabled, game) =
        gameplay.unwrap_or_default();

    [
        (mesh.is_some(), "Mesh3d"),
        (point.is_some(), "PointLight"),
        (directional.is_some(), "DirectionalLight"),
        (spot.is_some(), "SpotLight"),
        (terrain.is_some(), "TerrainEnabled"),
        (physics.is_some(), "PhysicsData"),
        (physics_enabled.is_some(), "PhysicsEnabled"),
        (audio.is_some(), "AudioData"),
        (audio_enabled.is_some(), "AudioEnabled"),
        (script.is_some(), "ScriptData"),
        (particle.is_some(), "ParticleData"),
        (particle_enabled.is_some(), "ParticleEnabled"),
        (game.is_some(), "GameComponents"),
    ]
    .into_iter()
    .filter(|(present, _)| *present)
    .map(|(_, name)| name.to_string())
    .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Runs `build_scene_graph` once and returns the (sorted) component list the
    /// named node reports. Sorting keeps assertions independent of the order the
    /// detector happens to push names in.
    fn components_for(world: &mut World, id: &str) -> Vec<String> {
        let mut schedule = Schedule::default();
        schedule.add_systems(build_scene_graph);
        schedule.run(world);

        let cache = world.resource::<SceneGraphCache>();
        let node = cache
            .data
            .nodes
            .get(id)
            .unwrap_or_else(|| panic!("scene graph has no node '{id}'"));
        let mut names = node.components.clone();
        names.sort();
        names
    }

    fn world_with_cache() -> World {
        let mut world = World::new();
        world.insert_resource(SceneGraphCache::default());
        world
    }

    fn script() -> ScriptData {
        ScriptData {
            source: "// noop".to_string(),
            enabled: true,
            template: None,
        }
    }

    /// A scene that lives through frames, as the editor's does.
    struct Frames {
        world: World,
        schedule: Schedule,
    }

    impl Frames {
        fn new() -> Self {
            let mut schedule = Schedule::default();
            schedule.add_systems(build_scene_graph);
            Self { world: world_with_cache(), schedule }
        }

        /// Run one frame. Returns whether a graph would be sent, and takes it as sent.
        fn sends(&mut self) -> bool {
            self.schedule.run(&mut self.world);
            self.world.clear_trackers();
            std::mem::take(&mut self.world.resource_mut::<SceneGraphCache>().dirty)
        }

        fn spawn(&mut self, id: &str) -> Entity {
            self.world
                .spawn((EntityId(id.to_string()), EntityName(id.to_string()), EntityVisible(true), Transform::default()))
                .id()
        }

        fn graph(&self) -> &SceneGraphData {
            &self.world.resource::<SceneGraphCache>().data
        }

        /// `change` must reach the browser in its own frame, and only once.
        fn expect_sent(&mut self, what: &str, change: impl FnOnce(&mut World)) {
            assert!(!self.sends(), "sent before: {what}");
            change(&mut self.world);
            assert!(self.sends(), "not sent: {what}");
            assert!(!self.sends(), "sent twice: {what}");
        }
    }

    #[test]
    fn an_idle_scene_sends_nothing() {
        let mut frames = Frames::new();
        let entity = frames.spawn("a");
        assert!(frames.sends());
        for step in 0..5 {
            // Animation and physics move things in every frame.
            frames.world.get_mut::<Transform>(entity).unwrap().translation.x = step as f32;
            assert!(!frames.sends());
        }
    }

    #[test]
    fn each_change_of_a_node_is_sent_in_its_frame() {
        let mut frames = Frames::new();
        let (a, b, c) = (frames.spawn("a"), frames.spawn("b"), frames.spawn("c"));
        assert!(frames.sends());
        frames.expect_sent("rename", |world| world.get_mut::<EntityName>(a).unwrap().0 = "A".into());
        frames.expect_sent("hide", |world| world.get_mut::<EntityVisible>(a).unwrap().0 = false);
        frames.expect_sent("parent", |world| { world.entity_mut(a).add_children(&[b, c]); });
        assert_eq!(frames.graph().nodes["a"].children, ["b", "c"]);
        frames.expect_sent("order", |world| { world.entity_mut(a).insert_children(0, &[c]); });
        assert_eq!(frames.graph().nodes["a"].children, ["c", "b"]);
        frames.expect_sent("other parent", |world| { world.entity_mut(b).insert(ChildOf(c)); });
        frames.expect_sent("no parent", |world| { world.entity_mut(b).remove::<ChildOf>(); });
        assert!(frames.graph().root_ids.contains(&"b".to_string()));
        frames.expect_sent("add", |world| { world.spawn(EntityId("d".into())); });
        frames.expect_sent("remove", |world| { world.despawn(b); });
        assert!(!frames.graph().nodes.contains_key("b"));
    }

    /// Writing the same value again is not a change of the scene.
    #[test]
    fn an_equal_graph_is_not_sent() {
        let mut frames = Frames::new();
        let a = frames.spawn("a");
        assert!(frames.sends());
        frames.world.get_mut::<EntityName>(a).unwrap().set_changed();
        assert!(!frames.sends());
        // A mesh inside a model, which is not a node.
        let part = frames.world.spawn((Mesh3d(Handle::default()), ChildOf(a))).id();
        assert!(!frames.sends());
        frames.world.despawn(part);
        assert!(!frames.sends());
    }

    #[test]
    fn a_component_that_shows_is_sent_when_it_comes_and_goes() {
        fn check<T: Component + Clone>(name: &str, component: T, checked: &mut Vec<String>) {
            let mut frames = Frames::new();
            let entity = frames.spawn("a");
            assert!(frames.sends());
            let shown = component.clone();
            frames.expect_sent(name, move |world| { world.entity_mut(entity).insert(shown); });
            assert!(frames.graph().nodes["a"].components.contains(&name.to_string()), "{name}");
            frames.expect_sent(name, |world| { world.entity_mut(entity).remove::<T>(); });
            assert!(frames.graph().nodes["a"].components.is_empty(), "{name}");
            checked.push(name.to_string());
        }
        let mut checked = Vec::new();
        check("Mesh3d", Mesh3d(Handle::default()), &mut checked);
        check("PointLight", PointLight::default(), &mut checked);
        check("DirectionalLight", DirectionalLight::default(), &mut checked);
        check("SpotLight", SpotLight::default(), &mut checked);
        check("TerrainEnabled", TerrainEnabled, &mut checked);
        check("PhysicsData", PhysicsData::default(), &mut checked);
        check("PhysicsEnabled", PhysicsEnabled, &mut checked);
        check("AudioData", AudioData::default(), &mut checked);
        check("AudioEnabled", AudioEnabled, &mut checked);
        check("ScriptData", script(), &mut checked);
        check("ParticleData", ParticleData::default(), &mut checked);
        check("ParticleEnabled", ParticleEnabled, &mut checked);
        check("GameComponents", GameComponents::default(), &mut checked);

        // The names that `detect_components` can give, so that a new one is tested too.
        let detector = include_str!("scene_graph.rs").split("\nfn detect_components(").nth(1)
            .and_then(|rest| rest.split("\n}").next()).expect("the detector");
        let names: Vec<&str> = detector.lines().filter(|line| line.contains(".is_some(), \""))
            .filter_map(|line| line.split('"').nth(1)).collect();
        assert!(names.len() >= 13);
        assert_eq!(checked, names);
    }

    #[test]
    fn a_scene_with_the_same_graph_is_sent_again() {
        let mut frames = Frames::new();
        let a = frames.spawn("a");
        assert!(frames.sends());
        frames.expect_sent("the same scene loaded again", |world| {
            world.despawn(a);
            world.spawn((EntityId("a".into()), EntityName("a".into()), EntityVisible(true)));
        });

        // Nothing comes or goes when an empty scene follows an empty one.
        let mut world = world_with_cache();
        world.insert_resource(PendingCommands::default());
        world.resource_mut::<PendingCommands>().new_scene_requests.push(crate::core::pending::scene::NewSceneRequest);
        let mut schedule = Schedule::default();
        schedule.add_systems((send_graph_of_next_scene, build_scene_graph).chain());
        schedule.run(&mut world);
        assert!(world.resource::<SceneGraphCache>().dirty);
    }

    /// Nothing else changes when an object moves at the top level (#10709).
    #[test]
    fn a_move_at_the_top_level_is_sent() {
        use crate::core::pending_commands::ReparentRequest;
        use crate::core::reparent::apply_reparent_requests;
        let mut frames = Frames::new();
        frames.world.init_resource::<PendingCommands>();
        frames.world.init_resource::<RootOrder>();
        for id in ["a", "b", "c"] {
            frames.spawn(id);
        }
        assert!(frames.sends());
        assert!(!frames.sends());
        let to = |world: &mut World, index: usize| {
            world.resource_mut::<PendingCommands>().queue_reparent(ReparentRequest {
                entity_id: "c".into(), new_parent_id: None, insert_index: Some(index), request_id: None,
            });
            world.run_system_cached(apply_reparent_requests).unwrap();
        };
        frames.expect_sent("move to the top", |world| to(world, 0));
        assert_eq!(frames.graph().root_ids, ["c", "a", "b"]);
        to(&mut frames.world, 0);
        assert!(!frames.sends(), "it was there already");
    }

    #[test]
    fn roots_keep_their_places() {
        let mut frames = Frames::new();
        let a = frames.spawn("a");
        frames.spawn("b");
        assert!(frames.sends());
        let before = frames.graph().root_ids.clone();
        // It moves to another archetype.
        frames.expect_sent("script", |world| { world.entity_mut(a).insert(script()); });
        assert_eq!(frames.graph().root_ids, before);
        frames.expect_sent("new root", |world| { world.spawn((EntityId("c".into()), script())); });
        assert_eq!(frames.graph().root_ids, [before, vec!["c".to_string()]].concat());
    }

    #[test]
    fn the_top_level_is_sent_in_its_order() {
        let mut world = world_with_cache();
        let mut order = RootOrder::default();
        order.put("b", 0);
        order.put("a", 1);
        world.insert_resource(order);
        world.spawn(EntityId("a".to_string()));
        world.spawn((EntityId("b".to_string()), PhysicsEnabled));
        components_for(&mut world, "a");
        assert_eq!(world.resource::<SceneGraphCache>().data.root_ids, ["b", "a"]);
    }

    #[test]
    fn reports_physics_components() {
        let mut world = world_with_cache();
        world.spawn((
            EntityId("phys".to_string()),
            PhysicsData::default(),
            PhysicsEnabled,
        ));

        assert_eq!(
            components_for(&mut world, "phys"),
            vec!["PhysicsData".to_string(), "PhysicsEnabled".to_string()],
        );
    }

    #[test]
    fn reports_light_type_by_exact_name() {
        let mut world = world_with_cache();
        world.spawn((EntityId("point".to_string()), PointLight::default()));
        world.spawn((EntityId("dir".to_string()), DirectionalLight::default()));
        world.spawn((EntityId("spot".to_string()), SpotLight::default()));

        assert_eq!(
            components_for(&mut world, "point"),
            vec!["PointLight".to_string()],
        );
        assert_eq!(
            components_for(&mut world, "dir"),
            vec!["DirectionalLight".to_string()],
        );
        assert_eq!(
            components_for(&mut world, "spot"),
            vec!["SpotLight".to_string()],
        );
    }

    #[test]
    fn reports_mesh_and_terrain() {
        let mut world = world_with_cache();
        world.spawn((
            EntityId("ground".to_string()),
            Mesh3d(Handle::default()),
            TerrainEnabled,
        ));

        assert_eq!(
            components_for(&mut world, "ground"),
            vec!["Mesh3d".to_string(), "TerrainEnabled".to_string()],
        );
    }

    #[test]
    fn reports_script_audio_particle_and_game_components() {
        let mut world = world_with_cache();
        world.spawn((
            EntityId("player".to_string()),
            script(),
            AudioData::default(),
            AudioEnabled,
            ParticleData::default(),
            ParticleEnabled,
            GameComponents::default(),
        ));

        assert_eq!(
            components_for(&mut world, "player"),
            vec![
                "AudioData".to_string(),
                "AudioEnabled".to_string(),
                "GameComponents".to_string(),
                "ParticleData".to_string(),
                "ParticleEnabled".to_string(),
                "ScriptData".to_string(),
            ],
        );
    }

    #[test]
    fn entity_with_no_notable_components_reports_none() {
        let mut world = world_with_cache();
        world.spawn(EntityId("bare".to_string()));

        assert!(components_for(&mut world, "bare").is_empty());
    }

    #[test]
    fn detection_is_per_entity_not_shared() {
        // A detector built from all-`Option<&T>` queries matches EVERY entity, so
        // a lookup that ignored the entity would hand the same list to all of
        // them. Two entities with disjoint components prove the per-entity path.
        let mut world = world_with_cache();
        world.spawn((EntityId("a".to_string()), PhysicsEnabled));
        world.spawn((EntityId("b".to_string()), AudioEnabled));

        assert_eq!(
            components_for(&mut world, "a"),
            vec!["PhysicsEnabled".to_string()],
        );
        assert_eq!(
            components_for(&mut world, "b"),
            vec!["AudioEnabled".to_string()],
        );
    }
}
