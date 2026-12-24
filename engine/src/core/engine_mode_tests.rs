//! Test module for [`super::engine_mode`].
//!
//! Split out of `engine_mode.rs` purely to keep that file under the
//! repository's 800-line ceiling (`.claude/tools/validate-rust.sh`), the same
//! reason `component_carry_tests.rs` is a sibling of `component_carry.rs`.

#[cfg(test)]
mod restore_scene_removal_tests {
    //! Play → Stop must not leak components that Play created.
    //!
    //! [`snapshot_scene`] captures the scene the instant Play is pressed and
    //! [`restore_scene`] rebuilds it on Stop. A restore that only *inserts* the
    //! snapshot value is half a restore: it puts back what was recorded and
    //! silently keeps whatever Play added. A component created at runtime on an
    //! entity that had none then survives Stop, leaks into the edit scene, and
    //! is written into `projects.sceneData` on the next save — user data the
    //! user never authored.
    //!
    //! Every test here spawns an entity WITHOUT the component under test, plays,
    //! creates the component the way a script or a game system would, stops, and
    //! asserts the component is gone. Each also asserts the component really was
    //! created before Stop, so a fixture that silently stopped exercising the
    //! path fails loudly instead of passing vacuously.
    //!
    //! `MaterialData` / `LightData` / `PhysicsData` are reached through the
    //! restore query rather than `Commands`, so they get the mirror case too:
    //! a component REMOVED during Play must come back on Stop.
    //!
    //! Both functions take `&Query<..>` rather than `SystemParam`s, so the tests
    //! drive them through the two thin wrapper systems below — the same shapes
    //! `bridge::core_systems::apply_mode_change_requests` passes at the real
    //! call site.

    use crate::core::animation_clip::{AnimationClipData, PlayMode};
    use crate::core::asset_manager::AssetRef;
    use crate::core::audio::{AudioBusConfig, AudioData, AudioEnabled};
    use crate::core::csg::CsgMeshData;
    use crate::core::engine_mode::{restore_scene, snapshot_scene, EngineMode, RuntimeEntity, SceneSnapshot};
    use crate::core::entity_factory::Undeletable;
    use crate::core::entity_id::{EntityId, EntityName, EntityVisible};
    use crate::core::game_camera::{ActiveGameCamera, GameCameraData};
    use crate::core::game_components::{GameComponentData, GameComponents, HealthData};
    use crate::core::lighting::{LightData, LightType};
    use crate::core::lod::LodData;
    use crate::core::material::MaterialData;
    use crate::core::particles::{ParticleData, ParticleEnabled};
    use crate::core::pending_commands::EntityType;
    use crate::core::physics::{JointData, JointType, PhysicsData, PhysicsEnabled};
    use crate::core::physics_2d::{Physics2dData, Physics2dEnabled, PhysicsJoint2d};
    use crate::core::procedural_mesh::ProceduralMeshData;
    use crate::core::reverb_zone::{ReverbZoneData, ReverbZoneEnabled};
    use crate::core::scripting::ScriptData;
    use crate::core::selection::Selection;
    use crate::core::shader_effects::ShaderEffectData;
    use crate::core::skeletal_animation2d::SkeletalAnimation2d;
    use crate::core::skeleton2d::{SkeletonData2d, SkeletonEnabled2d};
    use crate::core::sprite::{
        AnimationStateMachineData, AnimationStateMachineRuntime, SpriteAnimationPlayback,
        SpriteAnimatorData, SpriteData, SpriteSheetData,
    };
    use crate::core::terrain::{TerrainData, TerrainMeshData};
    use crate::core::tilemap::{TilemapData, TilemapEnabled};
    use bevy::prelude::*;

    // ---------------------------------------------------------------------
    // Harness
    // ---------------------------------------------------------------------

    /// Writes the Play-time snapshot into the `SceneSnapshot` resource, exactly
    /// as the bridge does on `ModeChangeRequest::Play`.
    #[allow(clippy::type_complexity, clippy::too_many_arguments)]
    fn snapshot_system(
        query: Query<(
            Entity,
            &EntityId,
            &EntityName,
            &Transform,
            &EntityVisible,
            Option<&EntityType>,
            Option<&MaterialData>,
            Option<&LightData>,
            Option<&PhysicsData>,
            Option<&PhysicsEnabled>,
            Option<&Mesh3d>,
            Option<&PointLight>,
            Option<&DirectionalLight>,
            Option<&SpotLight>,
            Option<&AssetRef>,
        )>,
        script_audio_query: Query<(
            &EntityId,
            Option<&ScriptData>,
            Option<&AudioData>,
            Option<&AudioEnabled>,
            Option<&ChildOf>,
            Option<&Children>,
        )>,
        reverb_particle_shader_query: Query<(
            &EntityId,
            Option<&ReverbZoneData>,
            Option<&ReverbZoneEnabled>,
            Option<&ParticleData>,
            Option<&ParticleEnabled>,
            Option<&ShaderEffectData>,
        )>,
        csg_sprite_physics2d_query: Query<(
            &EntityId,
            Option<&CsgMeshData>,
            Option<&SpriteData>,
            Option<&Physics2dData>,
            Option<&Physics2dEnabled>,
            Option<&PhysicsJoint2d>,
            Option<&SpriteSheetData>,
            Option<&SpriteAnimatorData>,
            Option<&AnimationStateMachineData>,
        )>,
        procedural_joint_gc_camera_query: Query<(
            &EntityId,
            Option<&ProceduralMeshData>,
            Option<&JointData>,
            Option<&GameComponents>,
            Option<&GameCameraData>,
            Option<&ActiveGameCamera>,
        )>,
        tilemap_skeleton2d_query: Query<(
            &EntityId,
            Option<&TilemapData>,
            Option<&TilemapEnabled>,
            Option<&SkeletonData2d>,
            Option<&SkeletonEnabled2d>,
            Option<&SkeletalAnimation2d>,
            Option<&LodData>,
            Option<&crate::core::terrain::TerrainData>,
            Option<&crate::core::terrain::TerrainMeshData>,
            Option<&crate::core::animation_clip::AnimationClipData>,
        )>,
        selection: Res<Selection>,
        buses: Res<AudioBusConfig>,
        mut out: ResMut<SceneSnapshot>,
    ) {
        *out = snapshot_scene(
            &query,
            &script_audio_query,
            &reverb_particle_shader_query,
            &csg_sprite_physics2d_query,
            &procedural_joint_gc_camera_query,
            &tilemap_skeleton2d_query,
            &selection,
            &buses,
        );
    }

    /// Rebuilds the scene from the stored snapshot, as the bridge does on
    /// `ModeChangeRequest::Stop`.
    #[allow(clippy::type_complexity)]
    fn restore_system(
        mut commands: Commands,
        snapshot: Res<SceneSnapshot>,
        mut entity_query: Query<
            (
                Entity,
                &EntityId,
                &mut Transform,
                &mut EntityName,
                &mut EntityVisible,
                Option<&mut MaterialData>,
                Option<&mut LightData>,
                Option<&mut PhysicsData>,
            ),
            Without<Undeletable>,
        >,
        runtime_query: Query<Entity, With<RuntimeEntity>>,
        mut meshes: ResMut<Assets<Mesh>>,
        mut materials: ResMut<Assets<StandardMaterial>>,
    ) {
        restore_scene(
            &mut commands,
            &snapshot,
            &mut entity_query,
            &runtime_query,
            &mut meshes,
            &mut materials,
        );
    }

    fn test_world() -> World {
        let mut world = World::new();
        world.insert_resource(Assets::<Mesh>::default());
        world.insert_resource(Assets::<StandardMaterial>::default());
        world.insert_resource(Selection::default());
        world.insert_resource(SceneSnapshot::default());
        world.insert_resource(AudioBusConfig::default());
        world
    }

    /// Press Play: capture the scene.
    fn press_play(world: &mut World) {
        let mut schedule = Schedule::default();
        schedule.add_systems(snapshot_system);
        schedule.run(world);
    }

    /// Press Stop: rebuild the scene from the captured snapshot.
    fn press_stop(world: &mut World) {
        let mut schedule = Schedule::default();
        schedule.add_systems(restore_system);
        schedule.run(world);
        // `restore_scene` queues its inserts and removes through `Commands`;
        // the assertions that follow must see them applied.
        world.flush();
    }

    const ID: &str = "entity-under-test";

    /// A forge entity carrying only the components every snapshot row needs.
    /// `EntityType` is what keeps `snapshot_scene` from `continue`-ing past it.
    fn spawn_bare(world: &mut World) -> Entity {
        world
            .spawn((
                EntityId(ID.to_string()),
                EntityName("Authored Name".to_string()),
                Transform::from_xyz(1.5, -2.25, 3.75),
                EntityVisible(true),
                EntityType::Cube,
            ))
            .id()
    }

    fn has<T: Component>(world: &World, entity: Entity) -> bool {
        world.entity(entity).contains::<T>()
    }

    fn get<T: Component + Clone>(world: &World, entity: Entity) -> Option<T> {
        world.entity(entity).get::<T>().cloned()
    }

    /// Spawn an entity WITHOUT `component`, press Play, create the component at
    /// runtime, press Stop. Returns whether it survived — it must not.
    fn survives_stop<T: Component + Clone>(component: T) -> bool {
        let mut world = test_world();
        let entity = spawn_bare(&mut world);
        press_play(&mut world);
        world.entity_mut(entity).insert(component);
        assert!(
            has::<T>(&world, entity),
            "inert fixture: the component was never created during Play, so Stop had nothing to leak"
        );
        press_stop(&mut world);
        has::<T>(&world, entity)
    }

    /// Spawn an entity WITH `component`, press Play, delete the component at
    /// runtime, press Stop. Returns what Stop put back — it must be the
    /// authored value.
    fn restored_after_loss<T: Component + Clone>(component: T) -> Option<T> {
        let mut world = test_world();
        let entity = spawn_bare(&mut world);
        world.entity_mut(entity).insert(component);
        press_play(&mut world);
        world.entity_mut(entity).remove::<T>();
        assert!(
            !has::<T>(&world, entity),
            "inert fixture: the component was never removed during Play, so Stop had nothing to restore"
        );
        press_stop(&mut world);
        get::<T>(&world, entity)
    }

    // ---------------------------------------------------------------------
    // Fixtures — every value below is off its type's Default on purpose, so a
    // regression that inserts a blank struct cannot satisfy an assertion.
    // ---------------------------------------------------------------------

    fn authored_terrain() -> TerrainData {
        TerrainData {
            octaves: 7,
            seed: 1337,
            height_scale: 33.5,
            resolution: 32,
            ..Default::default()
        }
    }

    fn authored_terrain_mesh() -> TerrainMeshData {
        TerrainMeshData {
            heights: vec![1.5, 2.5, 3.5, 4.5],
            resolution: 2,
            size: 12.5,
        }
    }

    fn authored_animation_clip() -> AnimationClipData {
        AnimationClipData {
            duration: 7.5,
            speed: 2.25,
            play_mode: PlayMode::PingPong,
            ..Default::default()
        }
    }

    fn authored_script() -> ScriptData {
        ScriptData {
            source: "forge.entity.setPosition(0, 10, 0);".to_string(),
            enabled: true,
            template: Some("patrol".to_string()),
        }
    }

    fn authored_audio() -> AudioData {
        AudioData {
            asset_id: Some("asset-theme".to_string()),
            volume: 0.42,
            pitch: 1.75,
            ..Default::default()
        }
    }

    fn authored_particles() -> ParticleData {
        ParticleData {
            max_particles: 321,
            lifetime_max: 9.5,
            world_space: true,
            ..Default::default()
        }
    }

    fn authored_reverb() -> ReverbZoneData {
        ReverbZoneData {
            preset: "cave".to_string(),
            wet_mix: 0.83,
            priority: 7,
            ..Default::default()
        }
    }

    fn authored_shader() -> ShaderEffectData {
        ShaderEffectData {
            shader_type: "hologram".to_string(),
            noise_scale: 12.5,
            emission_strength: 3.25,
            ..Default::default()
        }
    }

    fn authored_joint() -> JointData {
        JointData {
            joint_type: JointType::Revolute,
            connected_entity_id: "anchor-entity".to_string(),
            anchor_self: [0.5, 1.5, -2.5],
            anchor_other: [-1.0, 0.25, 3.0],
            axis: [0.0, 0.0, 1.0],
            limits: None,
            motor: None,
        }
    }

    fn authored_game_components() -> GameComponents {
        GameComponents {
            components: vec![GameComponentData::Health(HealthData {
                max_hp: 250.0,
                current_hp: 175.0,
                invincibility_secs: 1.25,
                respawn_on_death: false,
                respawn_point: [3.0, 9.0, -4.0],
                despawn_on_death: false,
            })],
        }
    }

    fn authored_game_camera() -> GameCameraData {
        GameCameraData {
            target_entity: Some("hero-entity".to_string()),
            ..Default::default()
        }
    }

    fn authored_sprite() -> SpriteData {
        SpriteData {
            texture_asset_id: Some("asset-hero-sheet".to_string()),
            flip_x: true,
            sorting_order: 7,
            ..Default::default()
        }
    }

    fn authored_tilemap() -> TilemapData {
        TilemapData {
            tileset_asset_id: "asset-dungeon-tiles".to_string(),
            tile_size: [24, 24],
            map_size: [4, 3],
            ..Default::default()
        }
    }

    fn authored_skeleton() -> SkeletonData2d {
        SkeletonData2d {
            active_skin: "winter".to_string(),
            ..Default::default()
        }
    }

    fn authored_lod() -> LodData {
        LodData {
            lod_distances: [5.0, 15.0, 40.0],
            auto_generate: false,
            current_lod: 2,
            ..Default::default()
        }
    }

    fn authored_material() -> MaterialData {
        MaterialData {
            base_color: [0.11, 0.22, 0.33, 0.44],
            metallic: 0.77,
            perceptual_roughness: 0.13,
            double_sided: true,
            ..Default::default()
        }
    }

    fn authored_light() -> LightData {
        LightData {
            intensity: 4242.0,
            shadows_enabled: true,
            range: 33.5,
            ..LightData::point()
        }
    }

    fn authored_physics() -> PhysicsData {
        PhysicsData {
            restitution: 0.91,
            friction: 0.07,
            density: 4.25,
            gravity_scale: 2.5,
            is_sensor: true,
            ..Default::default()
        }
    }

    // ---------------------------------------------------------------------
    // Components restored through `Commands` — created during Play, must not
    // survive Stop.
    // ---------------------------------------------------------------------

    #[test]
    fn a_script_created_during_play_does_not_survive_stop() {
        assert!(
            !survives_stop(authored_script()),
            "ScriptData created during Play leaked into the edit scene"
        );
    }

    #[test]
    fn an_audio_source_created_during_play_does_not_survive_stop() {
        assert!(
            !survives_stop(authored_audio()),
            "AudioData created during Play leaked into the edit scene"
        );
    }

    #[test]
    fn a_particle_system_created_during_play_does_not_survive_stop() {
        assert!(
            !survives_stop(authored_particles()),
            "ParticleData created during Play leaked into the edit scene"
        );
    }

    #[test]
    fn a_reverb_zone_created_during_play_does_not_survive_stop() {
        assert!(
            !survives_stop(authored_reverb()),
            "ReverbZoneData created during Play leaked into the edit scene"
        );
    }

    #[test]
    fn a_shader_effect_created_during_play_does_not_survive_stop() {
        assert!(
            !survives_stop(authored_shader()),
            "ShaderEffectData created during Play leaked into the edit scene"
        );
    }

    #[test]
    fn a_joint_created_during_play_does_not_survive_stop() {
        assert!(
            !survives_stop(authored_joint()),
            "JointData created during Play leaked into the edit scene"
        );
    }

    #[test]
    fn game_components_created_during_play_do_not_survive_stop() {
        assert!(
            !survives_stop(authored_game_components()),
            "GameComponents created during Play leaked into the edit scene"
        );
    }

    #[test]
    fn a_game_camera_created_during_play_does_not_survive_stop() {
        assert!(
            !survives_stop(authored_game_camera()),
            "GameCameraData created during Play leaked into the edit scene"
        );
    }

    #[test]
    fn a_sprite_created_during_play_does_not_survive_stop() {
        assert!(
            !survives_stop(authored_sprite()),
            "SpriteData created during Play leaked into the edit scene"
        );
    }

    #[test]
    fn a_tilemap_created_during_play_does_not_survive_stop() {
        assert!(
            !survives_stop(authored_tilemap()),
            "TilemapData created during Play leaked into the edit scene"
        );
    }

    #[test]
    fn a_skeleton_created_during_play_does_not_survive_stop() {
        assert!(
            !survives_stop(authored_skeleton()),
            "SkeletonData2d created during Play leaked into the edit scene"
        );
    }

    #[test]
    fn an_lod_config_created_during_play_does_not_survive_stop() {
        assert!(
            !survives_stop(authored_lod()),
            "LodData created during Play leaked into the edit scene"
        );
    }

    // ---------------------------------------------------------------------
    // Components reached through the restore query — both directions.
    // ---------------------------------------------------------------------

    #[test]
    fn a_material_created_during_play_does_not_survive_stop() {
        assert!(
            !survives_stop(authored_material()),
            "MaterialData created during Play leaked into the edit scene"
        );
    }

    #[test]
    fn a_light_created_during_play_does_not_survive_stop() {
        assert!(
            !survives_stop(authored_light()),
            "LightData created during Play leaked into the edit scene"
        );
    }

    #[test]
    fn physics_created_during_play_does_not_survive_stop() {
        assert!(
            !survives_stop(authored_physics()),
            "PhysicsData created during Play leaked into the edit scene"
        );
    }

    #[test]
    fn a_material_deleted_during_play_comes_back_on_stop() {
        let restored = restored_after_loss(authored_material())
            .expect("MaterialData deleted during Play was never restored on Stop");
        assert_eq!(restored.base_color, authored_material().base_color);
        assert_eq!(restored.metallic, authored_material().metallic);
        assert!(restored.double_sided);
    }

    #[test]
    fn a_light_deleted_during_play_comes_back_on_stop() {
        let restored = restored_after_loss(authored_light())
            .expect("LightData deleted during Play was never restored on Stop");
        assert_eq!(restored.intensity, authored_light().intensity);
        assert_eq!(restored.range, authored_light().range);
        assert!(restored.shadows_enabled);
        assert!(matches!(restored.light_type, LightType::Point));
    }

    #[test]
    fn physics_deleted_during_play_comes_back_on_stop() {
        let restored = restored_after_loss(authored_physics())
            .expect("PhysicsData deleted during Play was never restored on Stop");
        assert_eq!(restored, authored_physics());
    }

    // ---------------------------------------------------------------------
    // The in-place path the four-case `match` replaced: a component the entity
    // kept across Play must be rolled back to its authored value, not left with
    // whatever Play wrote into it.
    // ---------------------------------------------------------------------

    #[test]
    fn a_material_edited_during_play_is_rolled_back_on_stop() {
        let mut world = test_world();
        let entity = spawn_bare(&mut world);
        world.entity_mut(entity).insert(authored_material());
        press_play(&mut world);
        world.entity_mut(entity).insert(MaterialData {
            base_color: [1.0, 0.0, 0.0, 1.0],
            metallic: 0.0,
            ..Default::default()
        });
        press_stop(&mut world);
        let restored = get::<MaterialData>(&world, entity).expect("MaterialData vanished on Stop");
        assert_eq!(restored.base_color, authored_material().base_color);
        assert_eq!(restored.metallic, authored_material().metallic);
    }

    #[test]
    fn a_light_edited_during_play_is_rolled_back_on_stop() {
        let mut world = test_world();
        let entity = spawn_bare(&mut world);
        world.entity_mut(entity).insert(authored_light());
        press_play(&mut world);
        world.entity_mut(entity).insert(LightData {
            intensity: 1.0,
            ..LightData::spot()
        });
        press_stop(&mut world);
        let restored = get::<LightData>(&world, entity).expect("LightData vanished on Stop");
        assert_eq!(restored.intensity, authored_light().intensity);
        assert!(matches!(restored.light_type, LightType::Point));
    }

    #[test]
    fn physics_edited_during_play_is_rolled_back_on_stop() {
        let mut world = test_world();
        let entity = spawn_bare(&mut world);
        world.entity_mut(entity).insert(authored_physics());
        press_play(&mut world);
        world.entity_mut(entity).insert(PhysicsData {
            restitution: 0.0,
            ..Default::default()
        });
        press_stop(&mut world);
        let restored = get::<PhysicsData>(&world, entity).expect("PhysicsData vanished on Stop");
        assert_eq!(restored, authored_physics());
    }

    // ---------------------------------------------------------------------
    // `terrain_data`, `terrain_mesh_data` and `animation_clip_data` are captured
    // by `snapshot_scene` from the same query row as tilemap/skeleton/lod, but
    // `restore_scene` never read them back. Both directions were broken.
    // ---------------------------------------------------------------------

    /// One authored set and one a running script could have written over it.
    fn sprite_animation(speed: f32) -> (SpriteSheetData, SpriteAnimatorData, AnimationStateMachineData) {
        (
            SpriteSheetData {
                asset_id: format!("sheet-{speed}"),
                slice_mode: crate::core::sprite::SliceMode::Manual { regions: Vec::new() },
                frames: Vec::new(),
                clips: Default::default(),
            },
            SpriteAnimatorData { speed, playing: true, ..Default::default() },
            AnimationStateMachineData { current_state: format!("state-{speed}"), ..Default::default() },
        )
    }

    #[test]
    fn sprite_animation_goes_back_to_what_was_authored_on_stop() {
        let mut world = test_world();
        let entity = spawn_bare(&mut world);
        let authored = sprite_animation(2.5);
        world.entity_mut(entity).insert(authored.clone());
        press_play(&mut world);
        world.entity_mut(entity).insert(sprite_animation(9.0));
        press_stop(&mut world);
        assert_eq!(get(&world, entity), Some(authored.0));
        assert_eq!(get(&world, entity), Some(authored.1));
        assert_eq!(get(&world, entity), Some(authored.2));
    }

    #[test]
    fn sprite_animation_created_during_play_does_not_survive_stop() {
        let mut world = test_world();
        let entity = spawn_bare(&mut world);
        press_play(&mut world);
        world.entity_mut(entity).insert(sprite_animation(9.0));
        press_stop(&mut world);
        assert!(!has::<SpriteSheetData>(&world, entity));
        assert!(!has::<SpriteAnimatorData>(&world, entity));
        assert!(!has::<SpriteAnimationPlayback>(&world, entity));
        assert!(!has::<AnimationStateMachineData>(&world, entity));
        assert!(!has::<AnimationStateMachineRuntime>(&world, entity));
    }

    #[test]
    fn terrain_created_during_play_does_not_survive_stop() {
        assert!(
            !survives_stop(authored_terrain()),
            "TerrainData created during Play leaked into the edit scene"
        );
    }

    #[test]
    fn a_terrain_mesh_created_during_play_does_not_survive_stop() {
        assert!(
            !survives_stop(authored_terrain_mesh()),
            "TerrainMeshData created during Play leaked into the edit scene"
        );
    }

    #[test]
    fn an_animation_clip_created_during_play_does_not_survive_stop() {
        assert!(
            !survives_stop(authored_animation_clip()),
            "AnimationClipData created during Play leaked into the edit scene"
        );
    }

    #[test]
    fn terrain_deleted_during_play_is_restored_on_stop() {
        let restored = restored_after_loss(authored_terrain())
            .expect("TerrainData was not restored on Stop");
        assert_eq!(restored, authored_terrain());
    }

    #[test]
    fn a_terrain_mesh_deleted_during_play_is_restored_on_stop() {
        let restored = restored_after_loss(authored_terrain_mesh())
            .expect("TerrainMeshData was not restored on Stop");
        assert_eq!(restored, authored_terrain_mesh());
    }

    #[test]
    fn an_animation_clip_deleted_during_play_is_restored_on_stop() {
        // AnimationClipData derives no PartialEq, so assert the three fields the
        // fixture deliberately holds off their defaults.
        let restored = restored_after_loss(authored_animation_clip())
            .expect("AnimationClipData was not restored on Stop");
        assert_eq!(restored.duration, authored_animation_clip().duration);
        assert_eq!(restored.speed, authored_animation_clip().speed);
        assert!(matches!(restored.play_mode, PlayMode::PingPong));
    }

    #[test]
    fn terrain_edited_during_play_is_rolled_back_on_stop() {
        let mut world = test_world();
        let entity = spawn_bare(&mut world);
        world.entity_mut(entity).insert(authored_terrain());
        press_play(&mut world);
        world.entity_mut(entity).insert(TerrainData {
            seed: 9,
            ..Default::default()
        });
        press_stop(&mut world);
        let restored = get::<TerrainData>(&world, entity).expect("TerrainData vanished on Stop");
        assert_eq!(restored, authored_terrain());
    }

    // ---------------------------------------------------------------------
    // Hierarchy (#10608)
    // ---------------------------------------------------------------------

    fn named(world: &mut World, id: &str, x: f32, parent: Option<Entity>) -> Entity {
        let entity = world
            .spawn((
                EntityId(id.into()),
                EntityType::Cube,
                EntityName(id.into()),
                EntityVisible(true),
                Transform::from_xyz(x, 0.0, 0.0),
                // Every cube has one, and a restored cube gets one.
                MaterialData::default(),
            ))
            .id();
        if let Some(parent) = parent {
            world.entity_mut(entity).insert(ChildOf(parent));
        }
        entity
    }

    fn entity(world: &mut World, id: &str) -> Entity {
        let mut query = world.query::<(Entity, &EntityId)>();
        query.iter(world).find(|(_, eid)| eid.0 == id).unwrap_or_else(|| panic!("no '{id}'")).0
    }

    /// Every object as `id: x [children]`, below its parent.
    fn tree(world: &mut World) -> Vec<String> {
        fn describe(world: &World, entity: Entity, depth: usize, out: &mut Vec<String>) {
            // Parts of an object, such as the tiles of a tilemap, have no id.
            let id = world.get::<EntityId>(entity).map_or("part", |id| id.0.as_str());
            let x = world.get::<Transform>(entity).map_or(0.0, |t| t.translation.x);
            out.push(format!("{}{id} {x}", "  ".repeat(depth)));
            for child in world.get::<Children>(entity).into_iter().flat_map(|c| c.iter()) {
                describe(world, child, depth + 1, out);
            }
        }
        let mut roots = world.query_filtered::<(Entity, &EntityId), Without<ChildOf>>();
        let mut roots: Vec<(String, Entity)> = roots.iter(world).map(|(e, id)| (id.0.clone(), e)).collect();
        roots.sort();
        let mut out = Vec::new();
        for (_, root) in roots {
            describe(world, root, 0, &mut out);
        }
        out
    }

    /// house > (door, wall > (part, window, picture), roof), and a tree.
    fn village() -> World {
        let mut world = test_world();
        let house = named(&mut world, "house", 1.0, None);
        named(&mut world, "door", 2.0, Some(house));
        let wall = named(&mut world, "wall", 3.0, Some(house));
        world.spawn((Transform::from_xyz(9.0, 0.0, 0.0), ChildOf(wall)));
        named(&mut world, "window", 4.0, Some(wall));
        named(&mut world, "picture", 5.0, Some(wall));
        named(&mut world, "roof", 6.0, Some(house));
        named(&mut world, "tree", 7.0, None);
        world
    }

    #[test]
    fn stop_puts_what_a_game_deleted_back_in_its_place() {
        for deleted in [&["door"][..], &["window"], &["picture", "door"], &["wall"], &["house"], &["roof", "tree", "window"]] {
            let mut world = village();
            let mut before = tree(&mut world);
            press_play(&mut world);
            for id in deleted {
                let entity = entity(&mut world, id);
                world.entity_mut(entity).despawn();
            }
            press_stop(&mut world);
            if deleted.iter().any(|id| ["wall", "house"].contains(id)) {
                // A part belongs to its object, which makes it again.
                before.retain(|line| !line.contains("part"));
            }
            assert_eq!(tree(&mut world), before, "a game deleted {deleted:?}");
        }
    }

    /// The editor camera has an id but is not part of the scene, and it survives
    /// the delete of its parent at the top level.
    #[test]
    fn the_editor_camera_does_not_upset_the_order_of_the_others() {
        let mut world = test_world();
        let house = named(&mut world, "house", 1.0, None);
        let camera = world
            .spawn((
                EntityId("camera".into()), EntityName("camera".into()), EntityVisible(true),
                Transform::default(), Undeletable, ChildOf(house),
            ))
            .id();
        for id in ["door", "wall", "roof"] {
            named(&mut world, id, 2.0, Some(house));
        }
        press_play(&mut world);
        world.entity_mut(camera).remove::<ChildOf>();
        world.entity_mut(house).despawn();
        press_stop(&mut world);
        assert_eq!(tree(&mut world), ["camera 0", "house 1", "  door 2", "  wall 2", "  roof 2"]);
    }

    #[test]
    fn stop_undoes_a_move_in_the_hierarchy() {
        let mut world = village();
        let before = tree(&mut world);
        press_play(&mut world);
        let (window, tree_, roof, house, door) = (
            entity(&mut world, "window"), entity(&mut world, "tree"), entity(&mut world, "roof"),
            entity(&mut world, "house"), entity(&mut world, "door"),
        );
        world.entity_mut(window).remove::<ChildOf>();
        world.entity_mut(tree_).insert(ChildOf(roof));
        world.entity_mut(house).insert_children(0, &[roof]);
        world.entity_mut(door).insert(Transform::from_xyz(50.0, 0.0, 0.0));
        press_stop(&mut world);
        assert_eq!(tree(&mut world), before);
    }

    #[test]
    fn stop_removes_what_the_game_put_under_an_authored_object() {
        let mut world = village();
        let before = tree(&mut world);
        press_play(&mut world);
        let wall = entity(&mut world, "wall");
        let made = named(&mut world, "made by the game", 8.0, Some(wall));
        // Nothing would bring the tree back if it went with that object.
        let tree_ = entity(&mut world, "tree");
        world.entity_mut(tree_).insert(ChildOf(made));
        press_stop(&mut world);
        assert_eq!(tree(&mut world), before);
    }

    fn editor_camera(world: &mut World) -> Entity {
        world
            .spawn((
                EntityId("camera".into()), EntityName("camera".into()), EntityVisible(true),
                Transform::from_xyz(5.0, 0.0, 0.0), Undeletable,
            ))
            .id()
    }

    #[test]
    fn stop_keeps_the_editor_camera_that_a_game_put_under_its_own_object() {
        for marked in [true, false] {
            let mut world = village();
            let camera = editor_camera(&mut world);
            let before = tree(&mut world);
            press_play(&mut world);
            let made = named(&mut world, "made by the game", 0.0, None);
            if marked {
                world.entity_mut(made).insert(RuntimeEntity);
            }
            world.entity_mut(camera).insert(ChildOf(made));
            press_stop(&mut world);
            assert_eq!(tree(&mut world), before, "marked: {marked}");
        }
    }

    /// The hierarchy may not become a loop: the scene could not be opened again.
    #[test]
    fn stop_makes_no_loop_when_a_game_put_the_editor_camera_under_its_own_child() {
        let mut world = village();
        let (camera, house) = (editor_camera(&mut world), entity(&mut world, "house"));
        let door = entity(&mut world, "door");
        world.entity_mut(house).insert(ChildOf(camera));
        press_play(&mut world);
        world.entity_mut(house).remove::<ChildOf>();
        world.entity_mut(camera).insert(ChildOf(door));
        press_stop(&mut world);
        assert!(world.get::<ChildOf>(camera).is_none());
        assert_eq!(world.get::<ChildOf>(house).map(ChildOf::parent), Some(camera));
    }

    #[test]
    fn the_editor_camera_stays_under_the_object_it_was_under() {
        let mut world = village();
        let (camera, house, tree_) = (editor_camera(&mut world), entity(&mut world, "house"), entity(&mut world, "tree"));
        world.entity_mut(camera).insert(ChildOf(house));
        world.entity_mut(tree_).insert(ChildOf(camera));
        let before = tree(&mut world);
        press_play(&mut world);
        press_stop(&mut world);
        assert_eq!(tree(&mut world), before);
    }

    // ---------------------------------------------------------------------
    // Saving during Play (#10615)
    // ---------------------------------------------------------------------

    /// What a save stores of the objects, sorted by id.
    fn stored(snapshot: &SceneSnapshot, mode: EngineMode) -> Vec<serde_json::Value> {
        let authored = snapshot.authored(mode, false).expect("a running game has an authored scene");
        let mut entities = authored.entities.clone();
        entities.sort_by(|a, b| a.entity_id.cmp(&b.entity_id));
        entities.iter().map(|e| serde_json::to_value(e).unwrap()).collect()
    }

    #[test]
    fn what_a_save_stores_is_not_changed_by_the_game() {
        let mut world = village();
        let window = entity(&mut world, "window");
        world.entity_mut(window).insert((authored_script(), authored_material(), authored_game_camera()));
        press_play(&mut world);
        let before = stored(world.resource::<SceneSnapshot>(), EngineMode::Play);
        assert_eq!(before.len(), 7);
        assert_eq!((&before[6]["entityId"], &before[6]["parentId"]), (&"window".into(), &"wall".into()));
        assert_eq!(before[6]["scriptData"]["source"], authored_script().source);

        // The game moves, changes, deletes and makes objects.
        world.entity_mut(window).insert((Transform::from_xyz(99.0, 0.0, 0.0), MaterialData::default()));
        let (door, tree_) = (entity(&mut world, "door"), entity(&mut world, "tree"));
        world.entity_mut(door).despawn();
        named(&mut world, "bullet", 8.0, Some(tree_));

        for mode in [EngineMode::Play, EngineMode::Paused] {
            assert_eq!(stored(world.resource::<SceneSnapshot>(), mode), before);
        }
        // After Stop the live scene is stored, and it is the same.
        press_stop(&mut world);
        assert!(world.resource::<SceneSnapshot>().authored(EngineMode::Edit, false).is_none());
        press_play(&mut world);
        assert_eq!(stored(world.resource::<SceneSnapshot>(), EngineMode::Play), before);
    }

    #[test]
    fn a_scene_opened_during_play_is_what_stop_goes_back_to_and_what_a_save_stores() {
        let mut world = village();
        press_play(&mut world);
        let opened = world.resource::<SceneSnapshot>().entities.clone();
        let mut buses = AudioBusConfig::default();
        buses.buses[0].volume = 0.25;

        // Another scene is open when Play starts, and `opened` is loaded over it.
        let mut world = test_world();
        named(&mut world, "old", 1.0, None);
        press_play(&mut world);
        let old = entity(&mut world, "old");
        world.entity_mut(old).despawn();
        world.insert_resource(SceneSnapshot::of_opened_scene(&opened, &buses));

        let snapshot = world.resource::<SceneSnapshot>();
        assert_eq!(snapshot.authored(EngineMode::Play, false).unwrap().audio_buses.buses[0].volume, 0.25);
        assert_eq!(stored(snapshot, EngineMode::Play).len(), opened.len());
        // Children are attached in the order of the file, so that is their order.
        for (parent, children) in &snapshot.children {
            let in_file: Vec<_> =
                opened.iter().filter(|e| e.parent_id.as_ref() == Some(parent)).map(|e| e.entity_id.clone()).collect();
            assert_eq!(children, &in_file);
        }
        assert_eq!(snapshot.children.len(), 2, "house and wall have children");
        press_stop(&mut world);
        let mut expected = tree(&mut village());
        expected.retain(|line| !line.contains("part"));
        expected.sort();
        // A scene file does not hold the order of siblings, only their parent.
        let mut found = tree(&mut world);
        found.sort();
        assert_eq!(found, expected);
    }

    #[test]
    fn a_save_from_an_editor_in_edit_mode_never_stores_the_scene_from_before_play() {
        let snapshot = SceneSnapshot::default();
        for mode in [EngineMode::Edit, EngineMode::Play, EngineMode::Paused] {
            assert!(snapshot.authored(mode, true).is_none(), "{mode:?}");
            assert_eq!(snapshot.authored(mode, false).is_some(), !mode.is_edit(), "{mode:?}");
        }
    }

    #[test]
    fn the_mixer_of_the_author_is_in_the_snapshot() {
        let mut world = village();
        world.resource_mut::<AudioBusConfig>().buses[2].volume = 0.6;
        press_play(&mut world);
        world.resource_mut::<AudioBusConfig>().buses[2].volume = 0.05;
        let authored = world.resource::<SceneSnapshot>().authored(EngineMode::Play, false).unwrap();
        assert_eq!(authored.audio_buses.buses[2].volume, 0.6);
    }
}
