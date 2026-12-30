//! Sprite and 2D camera pending commands.

use super::PendingCommands;
use crate::core::project_type::ProjectType;

// === Request Structs ===

/// Switch the engine's `ProjectType` resource (and with it the 2D camera), or
/// only re-report it.
///
/// Typed, not a string: the `set_project_type` command parses its payload
/// with `ProjectType::from_wire` and refuses anything else, so it always
/// queues `Some`. `load_scene` queues the scene file's own
/// `metadata.projectType` as it stands (#10227): `Some` for a file that
/// states its dimension, `None` for one saved before the field existed. The
/// drain resolves either through `ProjectType::apply_request` — `None` leaves
/// the resource alone — and emits `PROJECT_TYPE_CHANGED` with the resulting
/// type for every request, so a key-less scene inherits the session's
/// dimension while a store that drifted still converges on the engine.
/// Nothing unrecognised can reach `apply_project_type_changes`, so the system
/// has no branch that drops a request on the floor.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SetProjectTypeRequest {
    /// The type to apply, or `None` to re-report the current one unchanged.
    pub project_type: Option<ProjectType>,
}

#[derive(Debug, Clone)]
pub struct SpriteDataUpdate {
    pub entity_id: String,
    pub texture_asset_id: Option<Option<String>>,
    pub color_tint: Option<[f32; 4]>,
    pub flip_x: Option<bool>,
    pub flip_y: Option<bool>,
    pub custom_size: Option<Option<[f32; 2]>>,
    pub sorting_layer: Option<String>,
    pub sorting_order: Option<i32>,
    pub anchor: Option<String>,
}

#[derive(Debug, Clone)]
pub struct SpriteRemoval {
    pub entity_id: String,
}

#[derive(Debug, Clone)]
pub struct Camera2dDataUpdate {
    pub zoom: Option<f32>,
    pub pixel_perfect: Option<bool>,
    pub bounds: Option<Option<Camera2dBounds>>,
}

#[derive(Debug, Clone)]
pub struct Camera2dBounds {
    pub min_x: f32,
    pub max_x: f32,
    pub min_y: f32,
    pub max_y: f32,
}

// === Sprite Animation Request Structs ===

#[derive(Debug, Clone)]
pub struct SpriteSheetUpdate {
    pub entity_id: String,
    pub sprite_sheet_data: crate::core::sprite::SpriteSheetData,
}

#[derive(Debug, Clone)]
pub struct SpriteSheetRemoval {
    pub entity_id: String,
}

#[derive(Debug, Clone)]
pub struct SpriteAnimatorUpdate {
    pub entity_id: String,
    pub animator_data: crate::core::sprite::SpriteAnimatorData,
}

#[derive(Debug, Clone)]
pub struct SpriteAnimatorRemoval {
    pub entity_id: String,
}

#[derive(Debug, Clone)]
pub struct AnimationStateMachineUpdate {
    pub entity_id: String,
    pub state_machine_data: crate::core::sprite::AnimationStateMachineData,
}

#[derive(Debug, Clone)]
pub struct AnimationStateMachineRemoval {
    pub entity_id: String,
}

// === Spawn Sprite Request ===

#[derive(Debug, Clone)]
pub struct SpawnSpriteRequest {
    pub name: Option<String>,
    pub texture_asset_id: Option<String>,
    pub position: Option<[f32; 3]>,
    pub sorting_layer: Option<String>,
    pub sorting_order: Option<i32>,
}

// === Sorting Layers Request ===

#[derive(Debug, Clone)]
pub struct SetSortingLayersRequest {
    pub layers: Vec<String>,
}

// === Tileset CRUD Request Structs ===

#[derive(Debug, Clone)]
pub struct SetTilesetRequest {
    pub tileset_data: crate::core::tileset::TilesetData,
}

#[derive(Debug, Clone)]
pub struct RemoveTilesetRequest {
    pub asset_id: String,
}

// === Tilemap Request Structs ===

#[derive(Debug, Clone)]
pub struct TilemapDataUpdate {
    pub entity_id: String,
    pub tilemap_data: crate::core::tilemap::TilemapData,
}

#[derive(Debug, Clone)]
pub struct TilemapDataRemoval {
    pub entity_id: String,
}

#[derive(Debug, Clone)]
pub struct PaintTileRequest {
    pub entity_id: String,
    pub layer: usize,
    pub x: usize,
    pub y: usize,
    pub tile_index: u32,
}

#[derive(Debug, Clone)]
pub struct EraseTileRequest {
    pub entity_id: String,
    pub layer: usize,
    pub x: usize,
    pub y: usize,
}

#[derive(Debug, Clone)]
pub struct TilePlacement {
    pub x: usize,
    pub y: usize,
    /// `None` erases the cell. `fill_tiles` carries both directions so a
    /// rectangular erase is one command rather than one `erase_tile` per cell
    /// (PF-1181): a 256x256 clear used to be 65,536 separate commands, which the
    /// script worker's `MAX_COMMANDS_PER_FRAME` cap then silently truncated.
    pub tile_index: Option<u32>,
}

#[derive(Debug, Clone)]
pub struct FillTilesRequest {
    pub entity_id: String,
    pub layer: usize,
    pub tiles: Vec<TilePlacement>,
}

/// Deferred edit to a tile cell's authored metadata; does not create runtime colliders.
#[derive(Debug, Clone)]
pub struct SetTileCollisionShapeRequest {
    /// Scene entity ID carrying the existing tilemap.
    pub entity_id: String,
    /// Zero-based index of an existing layer.
    pub layer: usize,
    /// Zero-based column within the tilemap's stored cells.
    pub x: usize,
    /// Zero-based row within the tilemap's stored cells.
    pub y: usize,
    /// Supported silhouette to store on the cell.
    pub shape: crate::core::tilemap::CollisionShape,
}

// === Grid 2D Request Structs ===

#[derive(Debug, Clone)]
pub struct SetGrid2dRequest {
    pub visible: bool,
    pub cell_size: f32,
    pub color: [f32; 4],
}


// === Skeleton 2D Mesh Attachment Request Structs ===

#[derive(Debug, Clone)]
pub struct AddMeshAttachment2dRequest {
    pub entity_id: String,
    pub skin_name: String,
    pub attachment_name: String,
    pub vertices: Vec<[f32; 2]>,
    pub uvs: Vec<[f32; 2]>,
    pub triangles: Vec<u16>,
    pub weights: Vec<crate::core::skeleton2d::VertexWeights>,
}

/// One queue for all kinds, so that the last one sent counts (#10832).
#[derive(Debug, Clone)]
pub enum SpriteChange {
    Set(SpriteDataUpdate),
    Remove(SpriteRemoval),
    SetSheet(SpriteSheetUpdate),
    RemoveSheet(SpriteSheetRemoval),
    SetAnimator(SpriteAnimatorUpdate),
    RemoveAnimator(SpriteAnimatorRemoval),
    SetStateMachine(AnimationStateMachineUpdate),
    RemoveStateMachine(AnimationStateMachineRemoval),
    SetTilemap(TilemapDataUpdate),
    RemoveTilemap(TilemapDataRemoval),
}

/// One queue for both kinds, as above.
#[derive(Debug, Clone)]
pub enum TilesetChange {
    Set(SetTilesetRequest),
    Remove(RemoveTilesetRequest),
}

// === Queue Methods ===

impl PendingCommands {
    pub fn queue_add_mesh_attachment2d(&mut self, request: AddMeshAttachment2dRequest) {
        self.add_mesh_attachment2d_requests.push(request);
    }

    pub fn queue_set_project_type(&mut self, request: SetProjectTypeRequest) {
        self.set_project_type_requests.push(request);
    }

    pub fn queue_sprite_data_update(&mut self, update: SpriteDataUpdate) {
        self.sprite_changes.push(SpriteChange::Set(update));
    }

    pub fn queue_sprite_removal(&mut self, removal: SpriteRemoval) {
        self.sprite_changes.push(SpriteChange::Remove(removal));
    }

    pub fn queue_camera_2d_data_update(&mut self, update: Camera2dDataUpdate) {
        self.camera_2d_data_updates.push(update);
    }

    pub fn queue_sprite_sheet_update(&mut self, update: SpriteSheetUpdate) {
        self.sprite_changes.push(SpriteChange::SetSheet(update));
    }

    pub fn queue_sprite_sheet_removal(&mut self, removal: SpriteSheetRemoval) {
        self.sprite_changes.push(SpriteChange::RemoveSheet(removal));
    }

    pub fn queue_sprite_animator_update(&mut self, update: SpriteAnimatorUpdate) {
        self.sprite_changes.push(SpriteChange::SetAnimator(update));
    }

    pub fn queue_sprite_animator_removal(&mut self, removal: SpriteAnimatorRemoval) {
        self.sprite_changes.push(SpriteChange::RemoveAnimator(removal));
    }

    pub fn queue_animation_state_machine_update(&mut self, update: AnimationStateMachineUpdate) {
        self.sprite_changes.push(SpriteChange::SetStateMachine(update));
    }

    pub fn queue_animation_state_machine_removal(&mut self, removal: AnimationStateMachineRemoval) {
        self.sprite_changes.push(SpriteChange::RemoveStateMachine(removal));
    }

    pub fn queue_spawn_sprite(&mut self, request: SpawnSpriteRequest) {
        self.spawn_sprite_requests.push(request);
    }

    pub fn queue_set_sorting_layers(&mut self, request: SetSortingLayersRequest) {
        self.set_sorting_layers_requests.push(request);
    }

    pub fn queue_set_tileset(&mut self, request: SetTilesetRequest) {
        self.tileset_changes.push(TilesetChange::Set(request));
    }

    pub fn queue_remove_tileset(&mut self, request: RemoveTilesetRequest) {
        self.tileset_changes.push(TilesetChange::Remove(request));
    }

    pub fn queue_tilemap_data_update(&mut self, update: TilemapDataUpdate) {
        self.sprite_changes.push(SpriteChange::SetTilemap(update));
    }

    pub fn queue_tilemap_data_removal(&mut self, removal: TilemapDataRemoval) {
        self.sprite_changes.push(SpriteChange::RemoveTilemap(removal));
    }

    pub fn queue_paint_tile(&mut self, request: PaintTileRequest) {
        self.paint_tile_requests.push(request);
    }

    pub fn queue_erase_tile(&mut self, request: EraseTileRequest) {
        self.erase_tile_requests.push(request);
    }

    pub fn queue_fill_tiles(&mut self, request: FillTilesRequest) {
        self.fill_tiles_requests.push(request);
    }

    /// Enqueue a metadata edit for later validation and application by the bridge system.
    /// Returning from this method does not confirm that a cell changed.
    pub fn queue_set_tile_collision_shape(&mut self, request: SetTileCollisionShapeRequest) {
        self.set_tile_collision_shape_requests.push(request);
    }

    pub fn queue_set_grid_2d(&mut self, request: SetGrid2dRequest) {
        self.set_grid_2d_requests.push(request);
    }
}

// === Bridge Functions ===

pub fn queue_set_project_type_from_bridge(request: SetProjectTypeRequest) -> bool {
    super::with_pending(|pc| pc.queue_set_project_type(request)).is_some()
}

pub fn queue_sprite_data_update_from_bridge(update: SpriteDataUpdate) -> bool {
    super::with_pending(|pc| pc.queue_sprite_data_update(update)).is_some()
}

pub fn queue_sprite_removal_from_bridge(removal: SpriteRemoval) -> bool {
    super::with_pending(|pc| pc.queue_sprite_removal(removal)).is_some()
}

pub fn queue_camera_2d_data_update_from_bridge(update: Camera2dDataUpdate) -> bool {
    super::with_pending(|pc| pc.queue_camera_2d_data_update(update)).is_some()
}

pub fn queue_sprite_sheet_update_from_bridge(update: SpriteSheetUpdate) -> bool {
    super::with_pending(|pc| pc.queue_sprite_sheet_update(update)).is_some()
}

pub fn queue_sprite_sheet_removal_from_bridge(removal: SpriteSheetRemoval) -> bool {
    super::with_pending(|pc| pc.queue_sprite_sheet_removal(removal)).is_some()
}

pub fn queue_sprite_animator_update_from_bridge(update: SpriteAnimatorUpdate) -> bool {
    super::with_pending(|pc| pc.queue_sprite_animator_update(update)).is_some()
}

pub fn queue_sprite_animator_removal_from_bridge(removal: SpriteAnimatorRemoval) -> bool {
    super::with_pending(|pc| pc.queue_sprite_animator_removal(removal)).is_some()
}

pub fn queue_animation_state_machine_update_from_bridge(update: AnimationStateMachineUpdate) -> bool {
    super::with_pending(|pc| pc.queue_animation_state_machine_update(update)).is_some()
}

pub fn queue_animation_state_machine_removal_from_bridge(removal: AnimationStateMachineRemoval) -> bool {
    super::with_pending(|pc| pc.queue_animation_state_machine_removal(removal)).is_some()
}

pub fn queue_spawn_sprite_from_bridge(request: SpawnSpriteRequest) -> bool {
    super::with_pending(|pc| pc.queue_spawn_sprite(request)).is_some()
}

pub fn queue_set_sorting_layers_from_bridge(request: SetSortingLayersRequest) -> bool {
    super::with_pending(|pc| pc.queue_set_sorting_layers(request)).is_some()
}

pub fn queue_set_tileset_from_bridge(request: SetTilesetRequest) -> bool {
    super::with_pending(|pc| pc.queue_set_tileset(request)).is_some()
}

pub fn queue_remove_tileset_from_bridge(request: RemoveTilesetRequest) -> bool {
    super::with_pending(|pc| pc.queue_remove_tileset(request)).is_some()
}

pub fn queue_tilemap_data_update_from_bridge(update: TilemapDataUpdate) -> bool {
    super::with_pending(|pc| pc.queue_tilemap_data_update(update)).is_some()
}

pub fn queue_tilemap_data_removal_from_bridge(removal: TilemapDataRemoval) -> bool {
    super::with_pending(|pc| pc.queue_tilemap_data_removal(removal)).is_some()
}

pub fn queue_add_mesh_attachment2d_from_bridge(request: AddMeshAttachment2dRequest) -> bool {
    super::with_pending(|pc| pc.queue_add_mesh_attachment2d(request)).is_some()
}

pub fn queue_paint_tile_from_bridge(request: PaintTileRequest) -> bool {
    super::with_pending(|pc| pc.queue_paint_tile(request)).is_some()
}

pub fn queue_erase_tile_from_bridge(request: EraseTileRequest) -> bool {
    super::with_pending(|pc| pc.queue_erase_tile(request)).is_some()
}

pub fn queue_fill_tiles_from_bridge(request: FillTilesRequest) -> bool {
    super::with_pending(|pc| pc.queue_fill_tiles(request)).is_some()
}

/// Enqueue an authored shape edit through the pending-command resource.
/// Returns whether the queue was available, not whether the cell edit was applied.
pub fn queue_set_tile_collision_shape_from_bridge(request: SetTileCollisionShapeRequest) -> bool {
    super::with_pending(|pc| pc.queue_set_tile_collision_shape(request)).is_some()
}

pub fn queue_set_grid_2d_from_bridge(request: SetGrid2dRequest) -> bool {
    super::with_pending(|pc| pc.queue_set_grid_2d(request)).is_some()
}
