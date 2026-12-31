//! Bridge systems for edit mode (polygon modeling).

use bevy::prelude::*;
use bevy::mesh::{Indices, VertexAttributeValues};
use crate::core::entity_id::EntityId;
use crate::core::edit_mode::{EditModeData, SelectionMode};
use crate::core::mesh_selection::{self, MeshElements};
use crate::core::pending_commands::PendingCommands;
use super::events::emit_event;

/// System to open objects for editing.
#[cfg(not(feature = "runtime"))]
pub fn enter_edit_mode(
    mut commands: Commands,
    mut pending: ResMut<PendingCommands>,
    mut edit_mode_query: Query<(Entity, &EntityId, Option<&mut EditModeData>)>,
    mesh_query: Query<&Mesh3d>,
    meshes: Res<Assets<Mesh>>,
) {
    for request in pending.enter_edit_mode_requests.drain(..) {
        // One object at a time: the editor shows one, and would take the selection of another
        // for that of the one it shows.
        for (_, id, other) in edit_mode_query.iter_mut() {
            if let Some(mut other) = other.filter(|other| other.active && id.0 != request.entity_id) {
                other.active = false;
                other.selected_indices.clear();
            }
        }
        if let Some((entity, _eid, edit_mode_opt)) = edit_mode_query.iter_mut().find(|(_e, id, _)| id.0 == request.entity_id) {
            let mesh = mesh_query.get(entity).ok().and_then(|handle| meshes.get(&handle.0));
            let elements = match mesh_selection::editable(mesh) {
                Ok(elements) => elements,
                Err(message) => {
                    emit_refused(&request.entity_id, &message);
                    emit_event("edit_mode_exited", &serde_json::json!({ "entityId": request.entity_id }));
                    continue;
                }
            };
            if let Some(mut edit_mode) = edit_mode_opt {
                edit_mode.active = true;
                edit_mode.selected_indices.clear();
            } else {
                commands.entity(entity).try_insert(EditModeData {
                    active: true,
                    ..Default::default()
                });
            }

            // Emit event
            emit_event("edit_mode_entered", &serde_json::json!({ "entityId": request.entity_id }));

            emit_mesh_stats(&request.entity_id, &elements);
        }
    }
}

/// System to apply the other edit mode requests. It runs after `enter_edit_mode`, so that an
/// object can be opened and something in it selected in the same frame.
#[cfg(not(feature = "runtime"))]
pub fn apply_edit_mode_requests(
    mut pending: ResMut<PendingCommands>,
    mut edit_mode_query: Query<(Entity, &EntityId, Option<&mut EditModeData>)>,
    mesh_query: Query<&Mesh3d>,
    mut meshes: ResMut<Assets<Mesh>>,
) {
    // Exit edit mode
    for request in pending.exit_edit_mode_requests.drain(..) {
        if let Some((_entity, _eid, Some(mut edit_mode))) = edit_mode_query.iter_mut().find(|(_e, id, _)| id.0 == request.entity_id) {
            edit_mode.active = false;
            edit_mode.selected_indices.clear();
            emit_event("edit_mode_exited", &serde_json::json!({ "entityId": request.entity_id }));
        }
    }

    // Set selection mode
    for request in pending.set_selection_mode_requests.drain(..) {
        if let Some((_entity, _eid, Some(mut edit_mode))) = edit_mode_query.iter_mut().find(|(_e, id, _)| id.0 == request.entity_id) {
            let mode = match request.mode.as_str() {
                "vertex" => SelectionMode::Vertex,
                "edge" => SelectionMode::Edge,
                "face" => SelectionMode::Face,
                _ => continue,
            };
            edit_mode.selection_mode = mode;
            edit_mode.selected_indices.clear();
        }
    }

    // Select elements
    for request in pending.select_elements_requests.drain(..) {
        let (entity, edit_mode) = edit_mode_query.iter_mut()
            .find(|(_e, id, _)| id.0 == request.entity_id)
            .map_or((None, None), |(entity, _, edit_mode)| (Some(entity), edit_mode));
        let mesh = entity.and_then(|entity| mesh_query.get(entity).ok()).and_then(|handle| meshes.get(&handle.0));
        let is_open = edit_mode.as_ref().is_some_and(|edit_mode| edit_mode.active);
        // `into_inner` counts as a change, so a refusal also sends the selection as it still is.
        if let Err(message) = mesh_selection::select(edit_mode.map(Mut::into_inner), mesh, &request.indices) {
            emit_refused(&request.entity_id, &message);
            if !is_open {
                emit_event("edit_mode_exited", &serde_json::json!({ "entityId": request.entity_id }));
            }
        }
    }

    // Mesh operations
    for request in pending.mesh_operation_requests.drain(..) {
        let entity_data = edit_mode_query.iter_mut().find(|(_e, id, _)| id.0 == request.entity_id);
        if let Some((entity, _eid, mut edit_mode)) = entity_data {
            if let Ok(mesh_handle) = mesh_query.get(entity) {
                if let Some(mut mesh) = meshes.get_mut(&mesh_handle.0) {
                    let params: serde_json::Value = serde_json::from_str(&request.params).unwrap_or_default();

                    let corners = MeshElements::of(&mesh).map(|elements| elements.count(SelectionMode::Vertex));
                    match request.operation.as_str() {
                        "extrude" => {
                            let indices: Vec<u32> = params.get("indices")
                                .and_then(|v| v.as_array())
                                .map(|arr| arr.iter().filter_map(|v| v.as_u64().map(|n| n as u32)).collect())
                                .unwrap_or_default();
                            let distance = params.get("distance").and_then(|v| v.as_f64()).unwrap_or(1.0) as f32;
                            let direction = params.get("direction")
                                .and_then(|v| v.as_array())
                                .and_then(|arr| {
                                    if arr.len() == 3 {
                                        Some([
                                            arr[0].as_f64().unwrap_or(0.0) as f32,
                                            arr[1].as_f64().unwrap_or(1.0) as f32,
                                            arr[2].as_f64().unwrap_or(0.0) as f32,
                                        ])
                                    } else {
                                        None
                                    }
                                })
                                .unwrap_or([0.0, 1.0, 0.0]);

                            match mesh_selection::mesh_vertices(edit_mode.as_deref(), Some(&*mesh), &indices) {
                                Ok(vertices) => perform_extrude(&mut mesh, &vertices, distance, direction),
                                Err(message) => emit_refused(&request.entity_id, &message),
                            }
                        }
                        "subdivide" => {
                            let level = params.get("level").and_then(|v| v.as_u64()).unwrap_or(1) as u32;
                            perform_subdivide(&mut mesh, level);
                        }
                        _ => {
                            tracing::warn!("Unknown mesh operation: {}", request.operation);
                        }
                    }
                    // The lines around the selection have to follow the mesh.
                    if let Some(edit_mode) = &mut edit_mode {
                        edit_mode.set_changed();
                    }
                    // With other corners, a number means another part of the mesh.
                    if let Some(elements) = MeshElements::of(&mesh).filter(|elements| Some(elements.count(SelectionMode::Vertex)) != corners) {
                        if let Some(mut edit_mode) = edit_mode {
                            edit_mode.selected_indices.clear();
                        }
                        emit_mesh_stats(&request.entity_id, &elements);
                    }
                }
            }
        }
    }

    // Recalculate normals
    for request in pending.recalc_normals_requests.drain(..) {
        let entity_data = edit_mode_query.iter().find(|(_e, id, _)| id.0 == request.entity_id);
        if let Some((entity, _eid, _)) = entity_data {
            if let Ok(mesh_handle) = mesh_query.get(entity) {
                if let Some(mut mesh) = meshes.get_mut(&mesh_handle.0) {
                    if request.smooth {
                        recalculate_smooth_normals(&mut mesh);
                    } else {
                        recalculate_flat_normals(&mut mesh);
                    }
                }
            }
        }
    }
}

/// System to emit edit mode selection changes.
#[cfg(not(feature = "runtime"))]
pub fn emit_edit_mode_selection(
    query: Query<(&EntityId, &EditModeData), Changed<EditModeData>>,
) {
    for (entity_id, edit_mode) in query.iter() {
        if edit_mode.active {
            emit_event("edit_mode_selection_changed", &serde_json::json!({
                "entityId": entity_id.0,
                "indices": edit_mode.selected_indices,
                "mode": match edit_mode.selection_mode {
                    SelectionMode::Vertex => "vertex",
                    SelectionMode::Edge => "edge",
                    SelectionMode::Face => "face",
                },
            }));
        }
    }
}

// === Helper Functions ===

/// The numbers of the elements go up to these counts.
fn emit_mesh_stats(entity_id: &str, elements: &MeshElements) {
    emit_event("edit_mode_mesh_stats", &serde_json::json!({
        "entityId": entity_id,
        "vertexCount": elements.count(SelectionMode::Vertex),
        "edgeCount": elements.count(SelectionMode::Edge),
        "faceCount": elements.count(SelectionMode::Face),
    }));
}

/// Tell the author why nothing was selected or changed.
fn emit_refused(entity_id: &str, message: &str) {
    emit_event("edit_mode_refused", &serde_json::json!({ "entityId": entity_id, "message": message }));
}

fn perform_extrude(mesh: &mut Mesh, indices: &[u32], distance: f32, direction: [f32; 3]) {
    let positions = if let Some(VertexAttributeValues::Float32x3(ref mut pos)) = mesh.attribute_mut(Mesh::ATTRIBUTE_POSITION) {
        pos
    } else {
        return;
    };

    let dir = Vec3::from(direction).normalize_or_zero();
    for &idx in indices {
        if let Some(pos) = positions.get_mut(idx as usize) {
            let v = Vec3::from(*pos);
            let new_v = v + dir * distance;
            *pos = new_v.to_array();
        }
    }
}

fn perform_subdivide(mesh: &mut Mesh, level: u32) {
    use std::collections::HashMap;

    // Cap subdivision level: level 6 already produces ~65k triangles from a basic quad.
    // Level 20 would create ~1 trillion triangles — a guaranteed browser hang/OOM.
    if level > 5 {
        tracing::warn!("Subdivision level {} clamped to 5", level);
    }
    let level = level.min(5);

    for _ in 0..level {
        let positions = match mesh.attribute(Mesh::ATTRIBUTE_POSITION) {
            Some(VertexAttributeValues::Float32x3(pos)) => pos.clone(),
            _ => return,
        };

        let uvs = match mesh.attribute(Mesh::ATTRIBUTE_UV_0) {
            Some(VertexAttributeValues::Float32x2(uv)) => Some(uv.clone()),
            _ => None,
        };

        let indices: Vec<usize> = match mesh.indices() {
            Some(Indices::U32(idx)) => idx.iter().map(|&i| i as usize).collect(),
            Some(Indices::U16(idx)) => idx.iter().map(|&i| i as usize).collect(),
            None => return,
        };

        let mut new_positions = positions.clone();
        let mut new_uvs = uvs.clone();
        let mut new_indices: Vec<u32> = Vec::new();
        // Map from sorted edge (min_idx, max_idx) -> midpoint vertex index
        let mut edge_midpoints: HashMap<(usize, usize), usize> = HashMap::new();

        let mut get_or_create_midpoint =
            |a: usize, b: usize, positions: &mut Vec<[f32; 3]>, uvs: &mut Option<Vec<[f32; 2]>>| -> usize {
                let key = if a < b { (a, b) } else { (b, a) };
                if let Some(&idx) = edge_midpoints.get(&key) {
                    return idx;
                }
                let pa = positions[a];
                let pb = positions[b];
                let mid = [
                    (pa[0] + pb[0]) * 0.5,
                    (pa[1] + pb[1]) * 0.5,
                    (pa[2] + pb[2]) * 0.5,
                ];
                let idx = positions.len();
                positions.push(mid);
                if let Some(ref mut uv_vec) = uvs {
                    let ua = uv_vec[a];
                    let ub = uv_vec[b];
                    uv_vec.push([(ua[0] + ub[0]) * 0.5, (ua[1] + ub[1]) * 0.5]);
                }
                edge_midpoints.insert(key, idx);
                idx
            };

        // Split each triangle into 4 sub-triangles
        for face in indices.chunks(3) {
            if face.len() != 3 {
                continue;
            }
            let (i0, i1, i2) = (face[0], face[1], face[2]);

            let m01 = get_or_create_midpoint(i0, i1, &mut new_positions, &mut new_uvs);
            let m12 = get_or_create_midpoint(i1, i2, &mut new_positions, &mut new_uvs);
            let m20 = get_or_create_midpoint(i2, i0, &mut new_positions, &mut new_uvs);

            // 4 sub-triangles
            new_indices.extend_from_slice(&[i0 as u32, m01 as u32, m20 as u32]);
            new_indices.extend_from_slice(&[i1 as u32, m12 as u32, m01 as u32]);
            new_indices.extend_from_slice(&[i2 as u32, m20 as u32, m12 as u32]);
            new_indices.extend_from_slice(&[m01 as u32, m12 as u32, m20 as u32]);
        }

        mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, new_positions);
        if let Some(uv_vec) = new_uvs {
            mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uv_vec);
        }
        mesh.insert_indices(Indices::U32(new_indices));
    }

    recalculate_smooth_normals(mesh);
}

fn recalculate_smooth_normals(mesh: &mut Mesh) {
    let positions = if let Some(VertexAttributeValues::Float32x3(ref pos)) = mesh.attribute(Mesh::ATTRIBUTE_POSITION) {
        pos.clone()
    } else {
        return;
    };

    let mut normals = vec![[0.0f32; 3]; positions.len()];

    let indices = match mesh.indices() {
        Some(Indices::U32(idx)) => idx.iter().map(|&i| i as usize).collect::<Vec<_>>(),
        Some(Indices::U16(idx)) => idx.iter().map(|&i| i as usize).collect::<Vec<_>>(),
        None => return,
    };

    for face in indices.chunks(3) {
        if face.len() != 3 { continue; }
        let (i0, i1, i2) = (face[0], face[1], face[2]);

        let v0 = Vec3::from(positions[i0]);
        let v1 = Vec3::from(positions[i1]);
        let v2 = Vec3::from(positions[i2]);

        let normal = (v1 - v0).cross(v2 - v0).normalize_or_zero();

        for &i in &[i0, i1, i2] {
            let n = Vec3::from(normals[i]);
            normals[i] = (n + normal).to_array();
        }
    }

    for normal in &mut normals {
        let n = Vec3::from(*normal).normalize_or_zero();
        *normal = n.to_array();
    }

    mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
}

fn recalculate_flat_normals(mesh: &mut Mesh) {
    let positions = if let Some(VertexAttributeValues::Float32x3(ref pos)) = mesh.attribute(Mesh::ATTRIBUTE_POSITION) {
        pos.clone()
    } else {
        return;
    };

    let mut normals = vec![[0.0f32; 3]; positions.len()];

    let indices = match mesh.indices() {
        Some(Indices::U32(idx)) => idx.iter().map(|&i| i as usize).collect::<Vec<_>>(),
        Some(Indices::U16(idx)) => idx.iter().map(|&i| i as usize).collect::<Vec<_>>(),
        None => return,
    };

    for face in indices.chunks(3) {
        if face.len() != 3 { continue; }
        let (i0, i1, i2) = (face[0], face[1], face[2]);

        let v0 = Vec3::from(positions[i0]);
        let v1 = Vec3::from(positions[i1]);
        let v2 = Vec3::from(positions[i2]);

        let normal = (v1 - v0).cross(v2 - v0).normalize_or_zero().to_array();

        normals[i0] = normal;
        normals[i1] = normal;
        normals[i2] = normal;
    }

    mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
}
