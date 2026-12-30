//! Procedural mesh generation and CSG operations.

use bevy::prelude::*;
use bevy::mesh::Mesh;
use crate::core::{
    self,
    animation_clip::AnimationClipData,
    entity_id::{EntityId, EntityName, EntityVisible},
    game_camera::{ActiveGameCamera, GameCameraData},
    game_components::GameComponents,
    history::{EntitySnapshot as HistEntitySnapshot, HistoryStack, TransformSnapshot},
    lighting::LightData,
    lod::LodData,
    material::MaterialData,
    audio::{AudioData, AudioEnabled},
    particles::{ParticleData, ParticleEnabled},
    pending_commands::{EntityType, PendingCommands},
    physics::{JointData, PhysicsData, PhysicsEnabled},
    physics_2d::{Physics2dData, Physics2dEnabled, PhysicsJoint2d},
    procedural_mesh::ProceduralMeshData,
    reverb_zone::{ReverbZoneData, ReverbZoneEnabled},
    scripting::ScriptData,
    selection::{Selection, SelectionChangedEvent},
    shader_effects::ShaderEffectData,
    skeletal_animation2d::SkeletalAnimation2d,
    skeleton2d::{SkeletonData2d, SkeletonEnabled2d},
    sprite::SpriteData,
    terrain::{TerrainData, TerrainMeshData},
    tilemap::{TilemapData, TilemapEnabled},
    asset_manager::AssetRef,
};
use wasm_bindgen::prelude::wasm_bindgen;

use super::events;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = console)]
    fn log(s: &str);
}

/// Refuse the cuts that did not start before the game did. The refusal also takes the
/// message about their work away (#10760).
#[cfg(not(feature = "runtime"))]
pub(super) fn refuse_cuts_of_a_running_game(mut pending: ResMut<PendingCommands>, mode: Res<core::engine_mode::EngineMode>) {
    for request in pending.take_cuts_of_a_running_game(*mode) {
        events::emit_csg_error(core::mesh_refusals::GAME_STARTED, request.request_id.as_deref());
    }
}

/// System that processes pending CSG boolean operation requests (editor-only).
#[cfg(not(feature = "runtime"))]
pub(super) fn apply_csg_requests(
    // One parameter, because this system has the sixteen that Bevy allows.
    (mut pending, time): (ResMut<PendingCommands>, Res<Time<Real>>),
    mut commands: Commands,
    mut meshes: ResMut<Assets<Mesh>>,
    mut materials: ResMut<Assets<StandardMaterial>>,
    mesh_query: Query<(
        Entity,
        &EntityId,
        &EntityName,
        &Transform,
        &EntityVisible,
        Option<&EntityType>,
        Option<&MaterialData>,
        Option<&Mesh3d>,
        Option<&AssetRef>,
    )>,
    // Separate queries for components beyond the 15-tuple limit.
    //
    // A source entity is DESPAWNED by a boolean with `delete_sources`, so its
    // snapshot is the only record undo has. Anything absent from these tuples
    // is gone for good once the operation runs, which is why they carry every
    // component `spawn_from_snapshot` can put back rather than only the ones a
    // mesh "usually" has.
    light_query: Query<(
        &EntityId,
        Option<&LightData>,
        Option<&ReverbZoneData>,
        Option<&ReverbZoneEnabled>,
        Option<&AnimationClipData>,
        Option<&GameComponents>,
        Option<&GameCameraData>,
        Option<&ActiveGameCamera>,
        Option<&JointData>,
        Option<&LodData>,
        Option<&ProceduralMeshData>,
        Option<&TerrainData>,
        Option<&TerrainMeshData>,
    )>,
    physics_query: Query<(&EntityId, Option<&PhysicsData>, Option<&PhysicsEnabled>)>,
    script_query: Query<(&EntityId, Option<&ScriptData>)>,
    audio_query: Query<(&EntityId, Option<&AudioData>, Option<&AudioEnabled>)>,
    particle_query: Query<(&EntityId, Option<&ParticleData>, Option<&ParticleEnabled>)>,
    shader_query: Query<(
        &EntityId,
        Option<&ShaderEffectData>,
        Option<&SpriteData>,
        Option<&Physics2dData>,
        Option<&Physics2dEnabled>,
        Option<&PhysicsJoint2d>,
        Option<&TilemapData>,
        Option<&TilemapEnabled>,
        Option<&SkeletonData2d>,
        Option<&SkeletonEnabled2d>,
        Option<&SkeletalAnimation2d>,
    )>,
    csg_data_query: Query<(&EntityId, Option<&core::csg::CsgMeshData>)>,
    hierarchy: core::entity_tree::SourceHierarchy,
    mut history: ResMut<HistoryStack>,
    mut selection: ResMut<Selection>,
    mut selection_events: MessageWriter<SelectionChangedEvent>,
) {
    let now = time.elapsed_secs_f64();
    let mut requests = std::collections::VecDeque::from(std::mem::take(&mut pending.csg_requests));
    while let Some(mut request) = requests.pop_front() {
        // The ones behind it wait too, so that all happen in the order the author chose.
        if request.announcement.must_wait(now) {
            requests.push_front(request);
            break;
        }
        let operation_name = request.operation;

        // 1. Find both entities
        let entity_a = mesh_query.iter()
            .find(|(_, eid, ..)| eid.0 == request.entity_id_a);
        let entity_b = mesh_query.iter()
            .find(|(_, eid, ..)| eid.0 == request.entity_id_b);

        let refuse = |reason: &str| {
            tracing::warn!("CSG refused: {}", reason);
            events::emit_csg_error(reason, request.request_id.as_deref());
        };

        let (Some(a_data), Some(b_data)) = (entity_a, entity_b) else {
            refuse("One of the two objects is not in the scene any more.");
            continue;
        };
        let (a_entity, a_id, a_name, _, _, _, a_mat, a_mesh3d, _) = a_data;
        let (b_entity, b_id, b_name, _, _, _, _, b_mesh3d, _) = b_data;
        if a_id.0 == b_id.0 {
            refuse("Choose two different objects.");
            continue;
        }

        // 2. Get the meshes. Lights and imported models have none of their own.
        let shape = |mesh: Option<&Mesh3d>| {
            mesh.and_then(|handle| meshes.get(&handle.0))
                .filter(|mesh| core::procedural_mesh::mesh_geometry(mesh).is_some())
        };
        let (a_shape, b_shape) = (shape(a_mesh3d), shape(b_mesh3d));
        let without_shape: Vec<String> = [(a_shape, a_name), (b_shape, b_name)]
            .into_iter()
            .filter(|(shape, _)| shape.is_none())
            .map(|(_, name)| name.0.clone())
            .collect();
        if let Some(reason) = core::mesh_refusals::refuse_cut(&without_shape) {
            refuse(&reason);
            continue;
        }
        let (Some(a_mesh), Some(b_mesh)) = (a_shape, b_shape) else { continue };

        // 3. Convert to csgrs format (world space), and start. A slow one starts when the author
        // can read that it does.
        let place = |entity| hierarchy.world_transform(entity);
        let mesh_of = |mesh: Option<&Mesh3d>| mesh.map_or_else(AssetId::default, |handle| handle.0.id());
        let originals = [(mesh_of(a_mesh3d), place(a_entity)), (mesh_of(b_mesh3d), place(b_entity))];
        let mut running = if let Some(running) = request.running.take() {
            running
        } else {
            let convert = |mesh, entity, name: &EntityName| {
                core::csg::bevy_mesh_to_csg(mesh, &place(entity))
                    .map_err(|e| {
                        tracing::warn!("CSG: {e}");
                        core::mesh_refusals::unusable_shape(&name.0)
                    })
            };
            let (csg_a, csg_b) = match (convert(a_mesh, a_entity, a_name), convert(b_mesh, b_entity, b_name)) {
                (Ok(a), Ok(b)) => (a, b),
                (Err(reason), _) | (_, Err(reason)) => {
                    refuse(&reason);
                    continue;
                }
            };
            if request.announcement.is_needed(now, || core::csg::takes_long(&csg_a, &csg_b, operation_name)) {
                let message = core::mesh_refusals::working(operation_name, &a_name.0, &b_name.0);
                events::emit_csg_started(&message, request.request_id.as_deref());
                requests.push_front(request);
                break;
            }
            match core::csg::start_csg(&csg_a, &csg_b, operation_name) {
                Ok(cut) => core::slow_cut::RunningCut::new(cut, originals),
                Err(reason) => {
                    refuse(&core::mesh_refusals::too_detailed(&a_name.0, &b_name.0, &reason));
                    continue;
                }
            }
        };
        if running.is_outdated(originals) {
            refuse(core::mesh_refusals::CHANGED);
            continue;
        }

        // 4. Perform CSG operation, a part of it in each frame.
        if !running.work() {
            request.running = Some(running);
            requests.push_front(request);
            break;
        }

        // 5. Convert result back to Bevy Mesh. It fails only when nothing is left.
        let Ok((result_mesh, mesh_data)) = core::csg::csg_to_bevy_mesh(&core::csg::from_faces(&running.result())) else {
            refuse(&core::mesh_refusals::empty_result(operation_name, &a_name.0, &b_name.0));
            continue;
        };

        // 6. Create result entity
        let result_material = a_mat.cloned().unwrap_or_default();
        let result_entity_id = EntityId::default();
        let result_entity_id_str = result_entity_id.0.clone();
        let result_name = request.result_name.unwrap_or_else(|| {
            let op_name = match operation_name {
                core::csg::CsgOperation::Union => "Union",
                core::csg::CsgOperation::Subtract => "Subtract",
                core::csg::CsgOperation::Intersect => "Intersect",
            };
            format!("{} Result", op_name)
        });

        // Position at identity transform (mesh is already in world space)
        let result_transform = Transform::IDENTITY;

        let result_entity = commands.spawn((
            EntityType::CsgResult,
            result_entity_id.clone(),
            EntityName::new(&result_name),
            EntityVisible::default(),
            result_material.clone(),
            Mesh3d(meshes.add(result_mesh)),
            MeshMaterial3d(materials.add(StandardMaterial::default())),
            result_transform,
            mesh_data.clone(),  // CsgMeshData component
        )).id();

        // 7. Build helper function for snapshots
        let build_snapshot = |eid: &EntityId, ename: &EntityName, etransform: &Transform,
                              evisible: &EntityVisible, etype: Option<&EntityType>,
                              emat: Option<&MaterialData>, easset: Option<&AssetRef>| -> core::history::EntitySnapshot {
            let (
                light_data,
                reverb_zone_data,
                reverb_zone_enabled,
                animation_clip_data,
                game_components,
                game_camera_data,
                active_game_camera,
                joint_data,
                lod_data,
                procedural_mesh_data,
                terrain_data,
                terrain_mesh_data,
            ) = light_query.iter()
                .find(|(lid, ..)| lid.0 == eid.0)
                .map(|(_, ld, rzd, rze, acd, gc, gcd, agc, jd, lodd, pmd, td, tmd)| (
                    ld.cloned(),
                    rzd.cloned(),
                    rze.is_some(),
                    acd.cloned(),
                    gc.cloned(),
                    gcd.cloned(),
                    agc.is_some(),
                    jd.cloned(),
                    lodd.cloned(),
                    pmd.cloned(),
                    td.cloned(),
                    tmd.cloned(),
                ))
                .unwrap_or((None, None, false, None, None, None, false, None, None, None, None, None));

            let (physics_data, physics_enabled) = physics_query.iter()
                .find(|(pid, _, _)| pid.0 == eid.0)
                .map(|(_, pd, pe)| (pd.cloned(), pe.is_some()))
                .unwrap_or((None, false));

            let script_data = script_query.iter()
                .find(|(sid, _)| sid.0 == eid.0)
                .and_then(|(_, sd)| sd.cloned());

            let (audio_data, audio_enabled) = audio_query.iter()
                .find(|(aid, _, _)| aid.0 == eid.0)
                .map(|(_, ad, ae)| (ad.cloned(), ae.is_some()))
                .unwrap_or((None, false));

            let (particle_data, particle_enabled) = particle_query.iter()
                .find(|(pid, _, _)| pid.0 == eid.0)
                .map(|(_, pd, pe)| (pd.cloned(), pe.is_some()))
                .unwrap_or((None, false));

            let (
                shader_effect_data,
                sprite_data,
                physics2d_data,
                physics2d_enabled,
                joint2d_data,
                tilemap_data,
                tilemap_enabled,
                skeleton2d_data,
                skeleton2d_enabled,
                skeletal_animations,
            ) = shader_query.iter()
                .find(|(sid, ..)| sid.0 == eid.0)
                .map(|(_, sed, spd, p2d, p2e, j2d, tmd, tme, skd, ske, sa)| (
                    sed.cloned(),
                    spd.cloned(),
                    p2d.cloned(),
                    p2e.is_some(),
                    j2d.cloned(),
                    tmd.cloned(),
                    tme.is_some(),
                    skd.cloned(),
                    ske.is_some(),
                    // One clip per entity, widened to the snapshot's Vec field —
                    // same shape as `core::engine_mode::snapshot_scene`.
                    sa.cloned().map(|a| vec![a]),
                ))
                .unwrap_or((None, None, None, false, None, None, false, None, false, None));

            let csg_mesh_data = csg_data_query.iter()
                .find(|(cid, _)| cid.0 == eid.0)
                .and_then(|(_, cmd)| cmd.cloned());

            let asset_ref = easset.cloned();

            let mut snap = core::history::EntitySnapshot::new(
                eid.0.clone(),
                etype.copied().unwrap_or(EntityType::Cube),
                ename.0.clone(),
                core::history::TransformSnapshot::from(etransform),
            );
            snap.visible = evisible.0;
            snap.material_data = emat.cloned();
            snap.light_data = light_data;
            snap.physics_data = physics_data;
            snap.physics_enabled = physics_enabled;
            snap.asset_ref = asset_ref;
            snap.script_data = script_data;
            snap.audio_data = audio_data;
            snap.audio_enabled = audio_enabled;
            snap.reverb_zone_data = reverb_zone_data;
            snap.reverb_zone_enabled = reverb_zone_enabled;
            snap.particle_data = particle_data;
            snap.particle_enabled = particle_enabled;
            snap.shader_effect_data = shader_effect_data;
            snap.csg_mesh_data = csg_mesh_data;
            snap.terrain_data = terrain_data;
            snap.terrain_mesh_data = terrain_mesh_data;
            snap.procedural_mesh_data = procedural_mesh_data;
            snap.joint_data = joint_data;
            snap.game_components = game_components;
            snap.animation_clip_data = animation_clip_data;
            snap.game_camera_data = game_camera_data;
            snap.active_game_camera = active_game_camera;
            snap.sprite_data = sprite_data;
            snap.physics2d_data = physics2d_data;
            snap.physics2d_enabled = physics2d_enabled;
            snap.joint2d_data = joint2d_data;
            snap.tilemap_data = tilemap_data;
            snap.tilemap_enabled = tilemap_enabled;
            snap.skeleton2d_data = skeleton2d_data;
            snap.skeleton2d_enabled = skeleton2d_enabled;
            snap.skeletal_animations = skeletal_animations;
            snap.lod_data = lod_data;
            snap
        };

        // Record the sources, and what is under them, if they are to be deleted
        let sources = if request.delete_sources {
            [a_data, b_data]
                .into_iter()
                .map(|(entity, eid, name, transform, visible, etype, mat, _, asset)| {
                    (entity, build_snapshot(eid, name, transform, visible, etype, mat, asset))
                })
                .collect()
        } else {
            Vec::new()
        };
        let replaced = hierarchy.record(sources);

        // Build result snapshot
        let result_snapshot = {
            let mut snap = core::history::EntitySnapshot::new(
                result_entity_id_str.clone(),
                EntityType::CsgResult,
                result_name.clone(),
                core::history::TransformSnapshot::from(&result_transform),
            );
            snap.material_data = Some(result_material);
            snap.csg_mesh_data = Some(mesh_data);
            snap
        };

        // 8. Delete the sources, if requested. Their children move to the result.
        core::entity_tree::replace_sources(&mut commands, &replaced, result_entity);

        // 9. Push history action
        history.push(core::history::UndoableAction::CsgOperation { replaced, result_snapshot });

        // 10. Select the result entity (entity not yet spawned, clear and add ID only)
        selection.clear();
        selection.entity_ids.insert(result_entity_id_str.clone());
        selection_events.write(SelectionChangedEvent {
            selected_ids: vec![result_entity_id_str.clone()],
            primary_id: Some(result_entity_id_str.clone()),
            primary_name: Some(result_name.clone()),
        });

        // 11. Emit completion event
        events::emit_csg_completed(&result_entity_id_str, &result_name, operation_name, request.request_id.as_deref());

        tracing::info!("CSG operation completed: {}", result_name);
    }
    pending.csg_requests = requests.into();
}

/// System that processes pending extrude requests.
pub(super) fn apply_extrude_requests(
    mut pending: ResMut<PendingCommands>,
    mut commands: Commands,
    mut meshes: ResMut<Assets<Mesh>>,
    mut materials: ResMut<Assets<StandardMaterial>>,
    mut selection: ResMut<Selection>,
    mut selection_events: MessageWriter<SelectionChangedEvent>,
    mut history: ResMut<HistoryStack>,
) {
    use crate::core::history::UndoableAction;
    use events::{emit_procedural_mesh_created, emit_procedural_mesh_error};

    for request in pending.extrude_requests.drain(..) {
        // Parse shape
        let shape = match request.shape.as_str() {
            "circle" => crate::core::procedural_mesh::ExtrudeShape::Circle {
                radius: request.radius,
                segments: request.segments,
            },
            "square" => crate::core::procedural_mesh::ExtrudeShape::Square {
                size: request.size,
            },
            "hexagon" => crate::core::procedural_mesh::ExtrudeShape::Hexagon {
                radius: request.radius,
            },
            "star" => crate::core::procedural_mesh::ExtrudeShape::Star {
                outer_radius: request.radius,
                inner_radius: request.inner_radius,
                points: request.star_points,
            },
            _ => {
                emit_procedural_mesh_error(&format!("Unknown extrude shape: {}", request.shape));
                continue;
            }
        };

        // Generate mesh
        let mesh = crate::core::procedural_mesh::generate_extrude_mesh(&shape, request.length, request.segments);

        // Extract mesh data for snapshot
        let (positions, normals, uvs, indices) = {
            use bevy::mesh::VertexAttributeValues;
            let Some(pos_attr) = mesh.attribute(Mesh::ATTRIBUTE_POSITION) else {
                tracing::warn!("Extrude mesh missing POSITION attribute");
                continue;
            };
            let Some(norm_attr) = mesh.attribute(Mesh::ATTRIBUTE_NORMAL) else {
                tracing::warn!("Extrude mesh missing NORMAL attribute");
                continue;
            };
            let Some(uv_attr) = mesh.attribute(Mesh::ATTRIBUTE_UV_0) else {
                tracing::warn!("Extrude mesh missing UV_0 attribute");
                continue;
            };
            let Some(indices) = mesh.indices() else {
                tracing::warn!("Extrude mesh missing indices");
                continue;
            };

            let positions: Vec<[f32; 3]> = match pos_attr {
                VertexAttributeValues::Float32x3(v) => v.clone(),
                _ => vec![],
            };
            let normals: Vec<[f32; 3]> = match norm_attr {
                VertexAttributeValues::Float32x3(v) => v.clone(),
                _ => vec![],
            };
            let uvs: Vec<[f32; 2]> = match uv_attr {
                VertexAttributeValues::Float32x2(v) => v.clone(),
                _ => vec![],
            };
            let indices: Vec<u32> = match indices {
                bevy::mesh::Indices::U32(v) => v.clone(),
                bevy::mesh::Indices::U16(v) => v.iter().map(|i| *i as u32).collect(),
            };
            (positions, normals, uvs, indices)
        };

        let mesh_data = crate::core::procedural_mesh::ProceduralMeshData {
            positions,
            normals,
            uvs,
            indices,
            operation: crate::core::procedural_mesh::ProceduralOp::Extrude {
                shape: shape.clone(),
                length: request.length,
                segments: request.segments,
            },
        };

        // Create entity
        let name = request.name.unwrap_or_else(|| "Extruded Mesh".to_string());
        let position = request.position.unwrap_or(Vec3::ZERO);
        let entity_id = EntityId::default();
        let entity_id_str = entity_id.0.clone();

        let entity = commands.spawn((
            EntityType::ProceduralMesh,
            entity_id,
            EntityName::new(&name),
            EntityVisible::default(),
            MaterialData::default(),
            mesh_data.clone(),
            Mesh3d(meshes.add(mesh)),
            MeshMaterial3d(materials.add(StandardMaterial {
                base_color: Color::srgb(0.5, 0.5, 0.5),
                ..default()
            })),
            Transform::from_translation(position),
        )).id();

        // Record in history
        history.push(UndoableAction::ExtrudeShape {
            snapshot: {
                let mut snap = HistEntitySnapshot::new(
                    entity_id_str.clone(),
                    EntityType::ProceduralMesh,
                    name.clone(),
                    TransformSnapshot {
                        position: [position.x, position.y, position.z],
                        rotation: [0.0, 0.0, 0.0, 1.0],
                        scale: [1.0, 1.0, 1.0],
                    },
                );
                snap.material_data = Some(MaterialData::default());
                snap.procedural_mesh_data = Some(mesh_data);
                snap
            },
        });

        // Select the new entity
        selection.entities.clear();
        selection.entity_ids.clear();
        selection.entities.insert(entity);
        selection.entity_ids.insert(entity_id_str.clone());
        selection.primary = Some(entity);
        selection.primary_id = Some(entity_id_str.clone());
        selection_events.write(SelectionChangedEvent {
            selected_ids: vec![entity_id_str.clone()],
            primary_id: Some(entity_id_str.clone()),
            primary_name: Some(name.clone()),
        });

        emit_procedural_mesh_created(&entity_id_str, &name, "extrude");
    }
}

/// System that processes pending lathe requests.
pub(super) fn apply_lathe_requests(
    mut pending: ResMut<PendingCommands>,
    mut commands: Commands,
    mut meshes: ResMut<Assets<Mesh>>,
    mut materials: ResMut<Assets<StandardMaterial>>,
    mut selection: ResMut<Selection>,
    mut selection_events: MessageWriter<SelectionChangedEvent>,
    mut history: ResMut<HistoryStack>,
) {
    use crate::core::history::UndoableAction;
    use events::emit_procedural_mesh_created;

    for request in pending.lathe_requests.drain(..) {
        // Generate mesh
        let mesh = crate::core::procedural_mesh::generate_lathe_mesh(&request.profile, request.segments);

        // Extract mesh data for snapshot
        let (positions, normals, uvs, indices) = {
            use bevy::mesh::VertexAttributeValues;
            let Some(pos_attr) = mesh.attribute(Mesh::ATTRIBUTE_POSITION) else {
                tracing::warn!("Lathe mesh missing POSITION attribute");
                continue;
            };
            let Some(norm_attr) = mesh.attribute(Mesh::ATTRIBUTE_NORMAL) else {
                tracing::warn!("Lathe mesh missing NORMAL attribute");
                continue;
            };
            let Some(uv_attr) = mesh.attribute(Mesh::ATTRIBUTE_UV_0) else {
                tracing::warn!("Lathe mesh missing UV_0 attribute");
                continue;
            };
            let Some(indices) = mesh.indices() else {
                tracing::warn!("Lathe mesh missing indices");
                continue;
            };

            let positions: Vec<[f32; 3]> = match pos_attr {
                VertexAttributeValues::Float32x3(v) => v.clone(),
                _ => vec![],
            };
            let normals: Vec<[f32; 3]> = match norm_attr {
                VertexAttributeValues::Float32x3(v) => v.clone(),
                _ => vec![],
            };
            let uvs: Vec<[f32; 2]> = match uv_attr {
                VertexAttributeValues::Float32x2(v) => v.clone(),
                _ => vec![],
            };
            let indices: Vec<u32> = match indices {
                bevy::mesh::Indices::U32(v) => v.clone(),
                bevy::mesh::Indices::U16(v) => v.iter().map(|i| *i as u32).collect(),
            };
            (positions, normals, uvs, indices)
        };

        let mesh_data = crate::core::procedural_mesh::ProceduralMeshData {
            positions,
            normals,
            uvs,
            indices,
            operation: crate::core::procedural_mesh::ProceduralOp::Lathe {
                profile: request.profile,
                segments: request.segments,
            },
        };

        // Create entity
        let name = request.name.unwrap_or_else(|| "Lathed Mesh".to_string());
        let position = request.position.unwrap_or(Vec3::ZERO);
        let entity_id = EntityId::default();
        let entity_id_str = entity_id.0.clone();

        let entity = commands.spawn((
            EntityType::ProceduralMesh,
            entity_id,
            EntityName::new(&name),
            EntityVisible::default(),
            MaterialData::default(),
            mesh_data.clone(),
            Mesh3d(meshes.add(mesh)),
            MeshMaterial3d(materials.add(StandardMaterial {
                base_color: Color::srgb(0.5, 0.5, 0.5),
                ..default()
            })),
            Transform::from_translation(position),
        )).id();

        // Record in history
        history.push(UndoableAction::LatheShape {
            snapshot: {
                let mut snap = HistEntitySnapshot::new(
                    entity_id_str.clone(),
                    EntityType::ProceduralMesh,
                    name.clone(),
                    TransformSnapshot {
                        position: [position.x, position.y, position.z],
                        rotation: [0.0, 0.0, 0.0, 1.0],
                        scale: [1.0, 1.0, 1.0],
                    },
                );
                snap.material_data = Some(MaterialData::default());
                snap.procedural_mesh_data = Some(mesh_data);
                snap
            },
        });

        // Select the new entity
        selection.entities.clear();
        selection.entity_ids.clear();
        selection.entities.insert(entity);
        selection.entity_ids.insert(entity_id_str.clone());
        selection.primary = Some(entity);
        selection.primary_id = Some(entity_id_str.clone());
        selection_events.write(SelectionChangedEvent {
            selected_ids: vec![entity_id_str.clone()],
            primary_id: Some(entity_id_str.clone()),
            primary_name: Some(name.clone()),
        });

        emit_procedural_mesh_created(&entity_id_str, &name, "lathe");
    }
}

/// Forward queued terrain config changes to the JS shell.
///
/// `core::terrain::collect_terrain_changes` does the ECS half (it owns the
/// `Changed<TerrainData>` filter and is natively testable); this is the thin
/// wasm-only half that actually calls out to JS. Without it `TERRAIN_CHANGED`
/// only ever fired in response to an explicit `get_terrain` query — which
/// nothing in the web app sends — so `editorStore.terrainData` stayed `{}`
/// forever and the Terrain inspector was blank after every spawn, update and
/// sculpt.
pub(super) fn emit_terrain_changes(mut changes: ResMut<core::terrain::TerrainChangeEvents>) {
    for (entity_id, data) in changes.take() {
        events::emit_terrain_changed(&entity_id, &data);
    }
}
