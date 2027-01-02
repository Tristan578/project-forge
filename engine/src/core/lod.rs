//! Level-of-detail system — distance-based mesh decimation for performance.
//!
//! `LodData` stores per-entity distance thresholds and triangle reduction ratios.
//! The `update_lod_levels` system computes camera distance each frame and emits
//! `LOD_CHANGED` events when the active level changes. Mesh simplification uses
//! QEM (Quadric Error Metric) or Fast (position-only) backends from `mesh_simplify`.

use bevy::prelude::*;
use bevy::mesh::Mesh;
use crate::core::entity_id::EntityId;
#[cfg(not(feature = "runtime"))]
use crate::core::pending::PendingCommands;
use serde::{Deserialize, Serialize};
use crate::core::mesh_simplify::{MeshSimplifier, QemSimplifier, FastSimplifier};

#[derive(Component, Debug, Clone, Serialize, Deserialize)]
pub struct LodData {
    pub lod_distances: [f32; 3],  // Distance thresholds for LOD1, LOD2, LOD3
    pub auto_generate: bool,
    pub lod_ratios: [f32; 3],    // Triangle reduction ratios (0.5, 0.25, 0.1)
    pub current_lod: u8,          // Current active LOD level (0-3)
}

impl Default for LodData {
    fn default() -> Self {
        Self {
            lod_distances: [20.0, 50.0, 100.0],
            auto_generate: false,
            lod_ratios: [0.5, 0.25, 0.1],
            current_lod: 0,
        }
    }
}

#[derive(Component, Debug, Clone, Serialize, Deserialize)]
pub struct PerformanceBudget {
    pub max_triangles: u32,       // Max total triangles
    pub max_draw_calls: u32,      // Max draw calls
    pub target_fps: f32,          // Target frame rate
    pub warning_threshold: f32,   // Warn when budget usage exceeds this (0.0-1.0)
}

impl Default for PerformanceBudget {
    fn default() -> Self {
        Self {
            max_triangles: 500_000,
            max_draw_calls: 200,
            target_fps: 60.0,
            warning_threshold: 0.8,
        }
    }
}

/// Stores pre-generated LOD mesh handles for an entity.
/// Index 0 = original mesh, indices 1-3 = simplified LODs.
#[derive(Component, Debug, Clone)]
pub struct LodMeshes {
    pub levels: [Option<Handle<Mesh>>; 4],
}

impl Default for LodMeshes {
    fn default() -> Self {
        Self {
            levels: [None, None, None, None],
        }
    }
}

/// Bevy resource that holds the active mesh simplification backend.
///
/// Defaults to `QemSimplifier` (attribute-preserving QEM). Can be switched to
/// `FastSimplifier` (position-only, lower quality but faster) via the
/// `set_simplification_backend` command.
#[derive(Resource)]
pub struct SimplificationBackend {
    pub backend: Box<dyn MeshSimplifier>,
    pub backend_name: String,
}

impl Default for SimplificationBackend {
    fn default() -> Self {
        Self {
            backend: Box::new(QemSimplifier),
            backend_name: "qem".to_string(),
        }
    }
}

impl SimplificationBackend {
    /// Switch the active backend by name. Accepts `"qem"` or `"fast"`.
    /// Unknown names fall back to `"qem"`.
    pub fn set_by_name(&mut self, name: &str) {
        match name {
            "fast" => {
                self.backend = Box::new(FastSimplifier);
                self.backend_name = "fast".to_string();
            }
            _ => {
                self.backend = Box::new(QemSimplifier);
                self.backend_name = "qem".to_string();
            }
        }
    }
}

/// Resource tracking real-time performance metrics.
#[derive(Resource, Debug, Clone, Default)]
pub struct PerformanceMetrics {
    pub fps: f32,
    pub frame_time_ms: f32,
    pub entity_count: u32,
    pub triangle_count: u32,
    pub draw_call_estimate: u32,
    pub wasm_heap_bytes: u64,
    pub mesh_memory_bytes: u64,
    /// Frame counter for throttling metrics collection.
    pub frame_counter: u32,
    /// True only after expensive metrics were collected for the current scene.
    pub scene_sample_valid: bool,
}

impl PerformanceMetrics {
    /// A newly opened scene must not inherit the previous scene's cached measurements.
    pub fn invalidate_scene_sample(&mut self) {
        self.scene_sample_valid = false;
        self.frame_counter = 0;
        self.wasm_heap_bytes = 0;
    }

    /// The shared cadence used by core measurements and the platform bridge.
    pub(crate) fn collection_frame(&self) -> bool {
        self.frame_counter != 0 && self.frame_counter % METRICS_COLLECTION_INTERVAL == 0
    }

    /// The bridge may sample platform memory only after a fresh core collection.
    pub(crate) fn platform_sample_due(&self) -> bool {
        self.scene_sample_valid && self.collection_frame()
    }
}

/// Number of frames between expensive metrics collection passes.
const METRICS_COLLECTION_INTERVAL: u32 = 10;

#[cfg(not(feature = "runtime"))]
pub(crate) fn current_scene_sample_available(metrics: &PerformanceMetrics, replacement_pending: bool) -> bool {
    metrics.scene_sample_valid && !replacement_pending
}

#[cfg(not(feature = "runtime"))]
pub(crate) fn scene_replacement_pending(pending: &PendingCommands) -> bool {
    !pending.scene_load_requests.is_empty() || !pending.new_scene_requests.is_empty()
}

/// System that collects real performance metrics every N frames.
/// Runs every frame but only collects expensive stats every 10 frames.
pub(crate) fn collect_performance_metrics(
    time: Res<Time>,
    mut metrics: ResMut<PerformanceMetrics>,
    entity_query: Query<&EntityId>,
    visible_mesh_query: Query<(&Mesh3d, &ViewVisibility)>,
    mesh_assets: Res<Assets<Mesh>>,
) {
    // Always update FPS (cheap)
    let dt = time.delta_secs();
    metrics.fps = if dt > 0.0 { 1.0 / dt } else { 0.0 };
    metrics.frame_time_ms = dt * 1000.0;

    metrics.frame_counter += 1;

    // Expensive stats every N frames
    if !metrics.collection_frame() {
        return;
    }

    metrics.entity_count = entity_query.iter().count() as u32;

    // Count triangles and draw calls from visible mesh entities
    let mut total_triangles: u32 = 0;
    let mut draw_calls: u32 = 0;

    for (mesh3d, view_visibility) in visible_mesh_query.iter() {
        if !view_visibility.get() {
            continue;
        }
        draw_calls += 1;
        if let Some(mesh) = mesh_assets.get(&mesh3d.0) {
            let tri_count = match mesh.indices() {
                Some(indices) => indices.len() as u32 / 3,
                None => {
                    let vert_count = mesh.count_vertices() as u32;
                    vert_count / 3
                }
            };
            total_triangles += tri_count;
        }
    }

    metrics.triangle_count = total_triangles;
    metrics.draw_call_estimate = draw_calls;

    // Estimate mesh memory from all mesh assets
    let mut mesh_mem: u64 = 0;
    for (_id, mesh) in mesh_assets.iter() {
        let vert_count = mesh.count_vertices() as u64;
        // Approximate: position (12) + normal (12) + uv (8) + indices (4 per tri vertex)
        mesh_mem += vert_count * 32;
        if let Some(indices) = mesh.indices() {
            mesh_mem += indices.len() as u64 * 4;
        }
    }
    metrics.mesh_memory_bytes = mesh_mem;
    metrics.scene_sample_valid = true;
}

#[cfg(all(test, not(feature = "runtime")))]
mod scene_sample_tests {
    use super::*;

    #[test]
    fn replacement_retires_the_old_sample_until_the_tenth_fresh_frame() {
        let mut app = App::new();
        app.init_resource::<Time>()
            .init_resource::<Assets<Mesh>>()
            .init_resource::<PerformanceMetrics>()
            .add_systems(Update, collect_performance_metrics);
        let a = app.world_mut().spawn(EntityId("outgoing-a".into())).id();
        let b = app.world_mut().spawn(EntityId("outgoing-b".into())).id();
        assert!(!app.world().resource::<PerformanceMetrics>().platform_sample_due());
        for _ in 1..METRICS_COLLECTION_INTERVAL {
            app.update();
            assert!(!app.world().resource::<PerformanceMetrics>().platform_sample_due());
        }
        app.update();
        let measured = app.world().resource::<PerformanceMetrics>();
        assert!(current_scene_sample_available(measured, false));
        assert_eq!(measured.entity_count, 2);
        assert!(measured.platform_sample_due());

        let mut pending_new = PendingCommands::default();
        pending_new.queue_new_scene();
        assert!(!current_scene_sample_available(measured, scene_replacement_pending(&pending_new)));
        let mut pending_load = PendingCommands::default();
        pending_load.queue_scene_load(crate::core::pending::SceneLoadRequest { json: "{}".into() });
        assert!(!current_scene_sample_available(measured, scene_replacement_pending(&pending_load)));
        assert!(!scene_replacement_pending(&PendingCommands::default()));

        app.update();
        assert!(!app.world().resource::<PerformanceMetrics>().platform_sample_due());
        {
            let mut metrics = app.world_mut().resource_mut::<PerformanceMetrics>();
            metrics.wasm_heap_bytes = 65536;
            metrics.invalidate_scene_sample();
            assert_eq!(metrics.wasm_heap_bytes, 0, "a reset must not retain the previous platform sample");
            assert!(!metrics.platform_sample_due());
        }
        app.world_mut().despawn(a);
        app.world_mut().despawn(b);
        for _ in 1..METRICS_COLLECTION_INTERVAL {
            app.update();
            let metrics = app.world().resource::<PerformanceMetrics>();
            assert!(!current_scene_sample_available(metrics, false));
            assert!(!metrics.platform_sample_due());
        }
        app.update();
        let measured = app.world().resource::<PerformanceMetrics>();
        assert!(current_scene_sample_available(measured, false));
        assert_eq!(measured.entity_count, 0, "a measured empty scene is not unavailable");
        assert!(measured.platform_sample_due());
    }
}
