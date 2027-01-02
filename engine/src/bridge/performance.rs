//! Performance and LOD bridge systems.

use bevy::prelude::*;
use bevy::mesh::Mesh;
use crate::core::{
    camera::EditorCamera,
    entity_id::EntityId,
    lod::{LodData, LodMeshes, PerformanceMetrics, SimplificationBackend},
    pending::PendingCommands,
};
// Split out of the `lod::{..}` group above rather than gating it whole: its
// other members feed the always-active LOD systems. `PerformanceBudget`'s only consumer is
// `apply_performance_budget_commands`, which is already runtime-gated.
#[cfg(not(feature = "runtime"))]
use crate::core::lod::{PerformanceBudget, current_scene_sample_available, scene_replacement_pending};
use crate::bridge::events;

/// System that processes pending LOD commands including mesh generation.
#[cfg(not(feature = "runtime"))]
pub fn apply_lod_commands(
    mut commands: Commands,
    mut pending: ResMut<PendingCommands>,
    mut backend: ResMut<SimplificationBackend>,
    mut query: Query<(Entity, &EntityId, Option<&mut LodData>)>,
    mesh_query: Query<&Mesh3d>,
    mut meshes: ResMut<Assets<Mesh>>,
) {
    // Process set_simplification_backend requests
    for request in pending.set_simplification_backend_requests.drain(..) {
        backend.set_by_name(&request.backend_name);
        tracing::info!("Simplification backend set to '{}'", backend.backend_name);
    }

    // Process set_lod requests
    for request in pending.set_lod_requests.drain(..) {
        if let Some((entity, _eid, lod_data)) = query.iter_mut().find(|(_e, eid, _)| eid.0 == request.entity_id) {
            if let Some(mut lod) = lod_data {
                lod.lod_distances = request.lod_distances;
                lod.auto_generate = request.auto_generate;
                lod.lod_ratios = request.lod_ratios;
            } else {
                commands.entity(entity).insert(LodData {
                    lod_distances: request.lod_distances,
                    auto_generate: request.auto_generate,
                    lod_ratios: request.lod_ratios,
                    current_lod: 0,
                });
            }
        }
    }

    // Collect generate_lods requests first to avoid borrow conflicts
    let generate_requests: Vec<_> = pending.generate_lods_requests.drain(..).collect();

    for request in generate_requests {
        // Find entity
        let found = query.iter_mut()
            .find(|(_e, eid, _)| eid.0 == request.entity_id)
            .map(|(entity, _eid, lod_data)| {
                let ratios = if let Some(ref lod) = lod_data {
                    lod.lod_ratios
                } else {
                    [0.5, 0.25, 0.1]
                };
                (entity, ratios)
            });

        if let Some((entity, ratios)) = found {
            // Get mesh handle from entity
            if let Ok(mesh3d) = mesh_query.get(entity) {
                let mesh_handle = mesh3d.0.clone();
                // Clone the original mesh to avoid borrow conflicts when adding new meshes
                let original_mesh_clone = meshes.get(&mesh_handle).cloned();
                if let Some(original_mesh) = original_mesh_clone {
                    // Generate simplified meshes using QEM
                    let mut lod_meshes = LodMeshes::default();
                    lod_meshes.levels[0] = Some(mesh_handle.clone());

                    for (i, &ratio) in ratios.iter().enumerate() {
                        let simplified = backend.backend.simplify(&original_mesh, ratio);
                        let handle = meshes.add(simplified);
                        lod_meshes.levels[i + 1] = Some(handle);
                    }

                    commands.entity(entity).insert(lod_meshes);

                    // Also ensure LodData is set
                    if query.get(entity).map(|(_, _, lod)| lod.is_none()).unwrap_or(false) {
                        commands.entity(entity).insert(LodData {
                            lod_distances: [10.0, 25.0, 50.0],
                            auto_generate: true,
                            lod_ratios: ratios,
                            current_lod: 0,
                        });
                    }

                    tracing::info!("Generated LOD meshes for entity: {}", request.entity_id);
                }
            }
        }
    }

    // Process optimize_scene requests — apply LOD config to all entities with meshes
    for _request in pending.optimize_scene_requests.drain(..) {
        let mut count = 0u32;
        for (entity, _eid, lod_data) in query.iter_mut() {
            if lod_data.is_none() {
                commands.entity(entity).insert(LodData {
                    lod_distances: [15.0, 30.0, 60.0],
                    auto_generate: true,
                    lod_ratios: [1.0, 0.5, 0.25],
                    current_lod: 0,
                });
                count += 1;
            }
        }
        tracing::info!("Scene optimization: added LOD config to {} entities", count);
    }

    // Process set_lod_distances requests — update all entities with LodData
    for request in pending.set_lod_distances_requests.drain(..) {
        for (_entity, _eid, lod_data) in query.iter_mut() {
            if let Some(mut lod) = lod_data {
                lod.lod_distances = request.distances;
            }
        }
    }
}

/// System that processes performance budget commands.
#[cfg(not(feature = "runtime"))]
pub fn apply_performance_budget_commands(
    mut commands: Commands,
    mut pending: ResMut<PendingCommands>,
    mut budget_query: Query<&mut PerformanceBudget>,
    metrics: Option<Res<PerformanceMetrics>>,
) {
    // Process set_performance_budget requests
    for request in pending.set_performance_budget_requests.drain(..) {
        if let Ok(mut budget) = budget_query.single_mut() {
            budget.max_triangles = request.max_triangles;
            budget.max_draw_calls = request.max_draw_calls;
            budget.target_fps = request.target_fps;
            budget.warning_threshold = request.warning_threshold;
        } else {
            // Spawn a singleton PerformanceBudget entity
            commands.spawn(PerformanceBudget {
                max_triangles: request.max_triangles,
                max_draw_calls: request.max_draw_calls,
                target_fps: request.target_fps,
                warning_threshold: request.warning_threshold,
            });
        }
    }

    // A replacement queued in this frame may not have reached its drain yet.
    // Do not associate the outgoing sample with a query for the new scene.
    let replacement_pending = scene_replacement_pending(&pending);
    // Process get_performance_stats requests — emit only current-scene metrics.
    for request in pending.get_performance_stats_requests.drain(..) {
        if let Some(m) = metrics.as_ref().filter(|m| current_scene_sample_available(m, replacement_pending)) {
            events::emit_performance_stats(
                request.request_id,
                true,
                m.fps,
                m.frame_time_ms,
                m.entity_count,
                m.triangle_count,
                m.draw_call_estimate,
                m.wasm_heap_bytes,
                m.mesh_memory_bytes,
            );
        } else {
            events::emit_performance_stats(request.request_id, false, 0.0, 0.0, 0, 0, 0, 0, 0);
        }
    }
}

/// System that detects entities with `LodData` (auto_generate=true) but missing
/// `LodMeshes` and regenerates simplified meshes. This handles scene load where
/// only `LodData` is serialized — `LodMeshes` (containing GPU mesh handles) cannot
/// be serialized and must be regenerated from the source mesh.
pub(super) fn regenerate_missing_lod_meshes(
    mut commands: Commands,
    query: Query<(Entity, &EntityId, &LodData, &Mesh3d), Without<LodMeshes>>,
    pending: Res<PendingCommands>,
    backend: Res<SimplificationBackend>,
    mut meshes: ResMut<Assets<Mesh>>,
) {
    for (entity, eid, lod, mesh3d) in query.iter() {
        if !lod.auto_generate {
            continue;
        }

        // Skip if a generate_lods request is already pending for this entity
        // to avoid duplicate LOD generation (race with apply_lod_commands)
        if pending.generate_lods_requests.iter().any(|r| r.entity_id == eid.0) {
            continue;
        }

        let mesh_handle = mesh3d.0.clone();
        let original_mesh_clone = meshes.get(&mesh_handle).cloned();
        if let Some(original_mesh) = original_mesh_clone {
            let mut lod_meshes = LodMeshes::default();
            lod_meshes.levels[0] = Some(mesh_handle);

            for (i, &ratio) in lod.lod_ratios.iter().enumerate() {
                let simplified = backend.backend.simplify(&original_mesh, ratio);
                let handle = meshes.add(simplified);
                lod_meshes.levels[i + 1] = Some(handle);
            }

            commands.entity(entity).try_insert(lod_meshes);
            tracing::info!("Regenerated LOD meshes for entity after scene load");
        }
    }
}

/// Runtime system: update LOD levels based on camera distance and swap meshes.
/// Uses the editor camera specifically to avoid ambiguity when multiple cameras
/// exist during play mode.
pub(super) fn update_lod_levels(
    camera_query: Query<&Transform, With<EditorCamera>>,
    mut lod_query: Query<(&EntityId, &Transform, &mut LodData, Option<&LodMeshes>, Option<&mut Mesh3d>)>,
) {
    // Use the editor camera for LOD distance calculations
    let Ok(camera_transform) = camera_query.single() else {
        return;
    };
    let camera_pos = camera_transform.translation;

    for (entity_id, transform, mut lod, lod_meshes, mesh3d) in lod_query.iter_mut() {
        let distance = camera_pos.distance(transform.translation);

        let new_lod = if distance < lod.lod_distances[0] {
            0 // Full detail
        } else if distance < lod.lod_distances[1] {
            1 // Medium detail
        } else if distance < lod.lod_distances[2] {
            2 // Low detail
        } else {
            3 // Lowest detail
        };

        if new_lod != lod.current_lod {
            lod.current_lod = new_lod;

            // Swap mesh if LodMeshes is available
            if let (Some(lm), Some(mut m3d)) = (lod_meshes, mesh3d) {
                if let Some(ref handle) = lm.levels[new_lod as usize] {
                    m3d.0 = handle.clone();
                }
            }

            events::emit_lod_changed(&entity_id.0, new_lod, &lod.lod_distances);
        }
    }
}


// Read platform heap size at exactly the same cadence as the shared core
// collector. Keep all JavaScript interop in the bridge, and leave the measured
// field unavailable (zero) if memory inspection fails.
pub(super) fn collect_platform_heap(mut metrics: ResMut<PerformanceMetrics>) {
    if !metrics.platform_sample_due() {
        return;
    }
    let memory = wasm_bindgen::memory();
    metrics.wasm_heap_bytes = js_sys::Reflect::get(&memory, &wasm_bindgen::JsValue::from_str("buffer"))
        .ok()
        .and_then(|buffer| js_sys::Reflect::get(&buffer, &wasm_bindgen::JsValue::from_str("byteLength")).ok())
        .and_then(|byte_length| byte_length.as_f64())
        .map_or(0, |len| len as u64);
}
