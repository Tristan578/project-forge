//! CSG, terrain, and procedural mesh pending commands.

use super::PendingCommands;
use crate::core::terrain::{TerrainData, TerrainDataPatch};

// === Request Structs ===

#[derive(Debug, Clone)]
pub struct CsgRequest {
    pub entity_id_a: String,
    pub entity_id_b: String,
    pub operation: crate::core::csg::CsgOperation,
    pub delete_sources: bool,
    pub result_name: Option<String>,
    /// Echoed on the event that answers this request.
    pub request_id: Option<String>,
    pub announcement: crate::core::slow_cut::Announcement,
    /// The work, once it has started. It goes on in the next frames.
    pub running: Option<crate::core::slow_cut::RunningCut>,
}

#[derive(Debug, Clone)]
pub struct TerrainSpawnRequest {
    pub name: Option<String>,
    pub position: Option<bevy::math::Vec3>,
    pub terrain_data: TerrainData,
    /// Caller-supplied `EntityId` override, validated by
    /// `entity_factory::is_valid_override_id` before it is honored. Spawn-only:
    /// `TerrainUpdate`/`TerrainSculpt` address an entity that already exists, so
    /// they carry `entity_id` instead.
    pub id: Option<String>,
}

#[derive(Debug, Clone)]
pub struct TerrainUpdate {
    pub entity_id: String,
    /// Only the fields the caller actually sent. Merged onto the entity's LIVE
    /// `TerrainData` by the drain, so an omitted field keeps its current value.
    /// Carrying a full `TerrainData` here made every update a wholesale replace:
    /// the request could not distinguish "omitted" from "explicitly the default",
    /// so changing one field silently reset the other seven.
    pub patch: TerrainDataPatch,
}

#[derive(Debug, Clone)]
pub struct TerrainSculpt {
    pub entity_id: String,
    pub position: [f32; 2],
    pub radius: f32,
    pub strength: f32,
}

#[derive(Debug, Clone)]
pub struct ExtrudeRequest {
    pub shape: String,
    pub radius: f32,
    pub length: f32,
    pub segments: u32,
    pub inner_radius: f32,
    pub star_points: u32,
    pub size: f32,
    pub name: Option<String>,
    pub position: Option<bevy::math::Vec3>,
}

#[derive(Debug, Clone)]
pub struct LatheRequest {
    pub profile: Vec<[f32; 2]>,
    pub segments: u32,
    pub name: Option<String>,
    pub position: Option<bevy::math::Vec3>,
}

#[derive(Debug, Clone)]
pub struct ArrayRequest {
    pub entity_id: String,
    pub pattern: String,
    pub count_x: u32,
    pub count_y: u32,
    pub count_z: u32,
    pub spacing_x: f32,
    pub spacing_y: f32,
    pub spacing_z: f32,
    pub circle_count: u32,
    pub circle_radius: f32,
}

#[derive(Debug, Clone)]
pub struct CombineRequest {
    pub entity_ids: Vec<String>,
    pub delete_sources: bool,
    pub name: Option<String>,
    /// Echoed on the event that answers this request.
    pub request_id: Option<String>,
}

// === Queue Methods ===

impl PendingCommands {
    pub fn queue_csg(&mut self, request: CsgRequest) {
        self.csg_requests.push(request);
    }

    /// The cuts that a running game keeps from starting. One that waits for its message
    /// (`core::slow_cut`) would else wait until Stop, with the message on the screen.
    pub fn take_cuts_of_a_running_game(&mut self, mode: crate::core::engine_mode::EngineMode) -> Vec<CsgRequest> {
        if mode.is_edit() { Vec::new() } else { std::mem::take(&mut self.csg_requests) }
    }

    pub fn queue_terrain_spawn(&mut self, request: TerrainSpawnRequest) {
        self.terrain_spawn_requests.push(request);
    }

    pub fn queue_terrain_update(&mut self, update: TerrainUpdate) {
        self.terrain_updates.push(update);
    }

    pub fn queue_terrain_sculpt(&mut self, sculpt: TerrainSculpt) {
        self.terrain_sculpts.push(sculpt);
    }

    pub fn queue_extrude(&mut self, request: ExtrudeRequest) {
        self.extrude_requests.push(request);
    }

    pub fn queue_lathe(&mut self, request: LatheRequest) {
        self.lathe_requests.push(request);
    }

    pub fn queue_array(&mut self, request: ArrayRequest) {
        self.array_requests.push(request);
    }

    pub fn queue_combine(&mut self, request: CombineRequest) {
        self.combine_requests.push(request);
    }
}

// === Bridge Functions ===

pub fn queue_csg_from_bridge(request: CsgRequest) -> bool {
    super::with_pending(|pc| pc.queue_csg(request)).is_some()
}

pub fn queue_terrain_spawn_from_bridge(request: TerrainSpawnRequest) -> bool {
    super::with_pending(|pc| pc.queue_terrain_spawn(request)).is_some()
}

pub fn queue_terrain_update_from_bridge(update: TerrainUpdate) -> bool {
    super::with_pending(|pc| pc.queue_terrain_update(update)).is_some()
}

pub fn queue_terrain_sculpt_from_bridge(sculpt: TerrainSculpt) -> bool {
    super::with_pending(|pc| pc.queue_terrain_sculpt(sculpt)).is_some()
}

pub fn queue_extrude_from_bridge(request: ExtrudeRequest) -> bool {
    super::with_pending(|pc| pc.queue_extrude(request)).is_some()
}

pub fn queue_lathe_from_bridge(request: LatheRequest) -> bool {
    super::with_pending(|pc| pc.queue_lathe(request)).is_some()
}

pub fn queue_array_from_bridge(request: ArrayRequest) -> bool {
    super::with_pending(|pc| pc.queue_array(request)).is_some()
}

pub fn queue_combine_from_bridge(request: CombineRequest) -> bool {
    super::with_pending(|pc| pc.queue_combine(request)).is_some()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::engine_mode::EngineMode;

    #[test]
    fn a_cut_that_waits_as_the_game_starts_is_taken_out() {
        let cut = |id: &str| CsgRequest {
            entity_id_a: "a".into(),
            entity_id_b: "b".into(),
            operation: crate::core::csg::CsgOperation::Union,
            delete_sources: true,
            result_name: None,
            request_id: Some(id.into()),
            announcement: Default::default(),
            running: None,
        };
        for mode in [EngineMode::Play, EngineMode::Paused] {
            let mut pending = PendingCommands::default();
            pending.queue_csg(cut("1"));
            pending.queue_csg(cut("2"));
            assert!(pending.take_cuts_of_a_running_game(EngineMode::Edit).is_empty());
            assert_eq!(pending.csg_requests.len(), 2, "a cut goes on waiting while the author edits");
            let taken = pending.take_cuts_of_a_running_game(mode);
            assert_eq!(taken.iter().filter_map(|cut| cut.request_id.as_deref()).collect::<Vec<_>>(), ["1", "2"]);
            assert!(pending.csg_requests.is_empty());
        }
    }
}
