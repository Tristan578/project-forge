//! Tilemap data component for 2D tile-based levels.

use super::history::{HistoryStack, UndoableAction};
use super::pending_commands::PaintTerrainRegionRequest;
use super::tileset::TilesetData;
use bevy::prelude::*;
use serde::{Deserialize, Serialize};

/// Tilemap configuration component.
#[derive(Component, Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TilemapData {
    pub tileset_asset_id: String,
    pub tile_size: [u32; 2],
    pub map_size: [u32; 2],
    pub layers: Vec<TilemapLayer>,
    pub origin: TilemapOrigin,
}

/// A single layer in a tilemap.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TilemapLayer {
    pub name: String,
    pub tiles: Vec<Option<u32>>,
    pub visible: bool,
    pub opacity: f32,
    pub is_collision: bool,
    /// Per-cell collision shape, parallel to `tiles` (index `i` describes the
    /// same cell as `tiles[i]`).
    ///
    /// `#[serde(default)]` is load-bearing for backward compatibility: every
    /// scene exported before OP-04 carries only the layer-level `is_collision`
    /// flag and no `collisionShapes` key, so the field must default to an empty
    /// vector rather than fail the whole scene load. An empty vector means no
    /// per-tile shapes are authored. The legacy flag is preserved as metadata;
    /// neither field creates runtime colliders yet (#9814).
    #[serde(default)]
    pub collision_shapes: Vec<CollisionShape>,
    /// How the terrains of this layer look at their edges. Absent in older scenes.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub autotile_rule_sets: Vec<AutotileRuleSet>,
}

/// The tiles of one terrain, by what lies around a cell.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutotileRuleSet {
    pub id: String,
    pub name: String,
    pub neighbors: AutotileNeighbors,
    pub rules: Vec<AutotileRule>,
    /// For a cell that no rule describes.
    #[serde(default)]
    pub default_tile: Option<u32>,
}

/// The tile of a cell with exactly these neighbors. See [`terrain_bitmask`].
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AutotileRule {
    pub mask: u8,
    pub tile: u32,
}

/// The neighbors that a rule set looks at: the sides, or the corners as well.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AutotileNeighbors {
    Four,
    Eight,
}

/// The authored collision silhouette of a single tile.
/// This metadata and the geometry helpers below are not connected to runtime physics.
///
/// Authored per cell (OP-04). `None` is the default for every cell so that a
/// tilemap deserialized without a `collisionShapes` array — every pre-OP-04
/// scene — behaves exactly as it did before this field existed.
///
/// Serialized as the camelCase strings `none` / `full` / `halfTop` /
/// `halfBottom` / `slopeLeft` / `slopeRight`, matching the JS command contract
/// in `web/src/stores/slices/types.ts` and the `set_tile_collision_shape`
/// command payload.
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum CollisionShape {
    /// No collision — the cell is passable.
    #[default]
    None,
    /// A solid tile filling the whole cell.
    Full,
    /// Solid in the top half (`y >= 0.5` in tile-local coords); passable below.
    HalfTop,
    /// Solid in the bottom half (`y <= 0.5` in tile-local coords); passable above.
    HalfBottom,
    /// A slope whose surface is high on the left and descends to the right; the
    /// solid region is the triangle below the diagonal from the top-left corner
    /// to the bottom-right corner (`y <= 1 - x`).
    SlopeLeft,
    /// A slope whose surface is high on the right and descends to the left; the
    /// solid region is the triangle below the diagonal from the bottom-left
    /// corner to the top-right corner (`y <= x`).
    SlopeRight,
}

impl CollisionShape {
    /// Parse the wire string a command payload carries into a shape.
    ///
    /// This is the single source of truth for the shape vocabulary shared by
    /// the `set_tile_collision_shape` engine command and its chat-handler /
    /// script-API siblings. Returns `None` for any unrecognized string so the
    /// caller can report an actionable error rather than silently defaulting to
    /// a passable cell (which would corrupt authoring intent in silence).
    pub fn from_wire(value: &str) -> Option<Self> {
        match value {
            "none" => Some(CollisionShape::None),
            "full" => Some(CollisionShape::Full),
            "halfTop" => Some(CollisionShape::HalfTop),
            "halfBottom" => Some(CollisionShape::HalfBottom),
            "slopeLeft" => Some(CollisionShape::SlopeLeft),
            "slopeRight" => Some(CollisionShape::SlopeRight),
            _ => None,
        }
    }

    /// The wire string this shape serializes to (the inverse of `from_wire`).
    pub fn as_wire(self) -> &'static str {
        match self {
            CollisionShape::None => "none",
            CollisionShape::Full => "full",
            CollisionShape::HalfTop => "halfTop",
            CollisionShape::HalfBottom => "halfBottom",
            CollisionShape::SlopeLeft => "slopeLeft",
            CollisionShape::SlopeRight => "slopeRight",
        }
    }
}

/// Tilemap origin mode (TopLeft or Center).
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub enum TilemapOrigin {
    TopLeft,
    Center,
}

/// Marker component indicating tilemap rendering is enabled.
#[derive(Component)]
pub struct TilemapEnabled;

/// Resource for configuring the 2D editor grid overlay.
#[derive(Resource, Clone, Debug)]
pub struct Grid2dConfig {
    pub visible: bool,
    pub cell_size: f32,
    pub color: [f32; 4],
}

impl Default for Grid2dConfig {
    fn default() -> Self {
        Self {
            visible: false,
            cell_size: 32.0,
            color: [0.3, 0.3, 0.3, 0.5],
        }
    }
}

impl Default for TilemapData {
    fn default() -> Self {
        Self {
            tileset_asset_id: String::new(),
            tile_size: [32, 32],
            map_size: [20, 15],
            layers: vec![TilemapLayer {
                name: "Layer 1".to_string(),
                tiles: vec![None; 20 * 15],
                visible: true,
                opacity: 1.0,
                is_collision: false,
                collision_shapes: Vec::new(),
                autotile_rule_sets: Vec::new(),
            }],
            origin: TilemapOrigin::TopLeft,
        }
    }
}

/// Resolve a tile coordinate to a flat index into a `TilemapLayer::tiles` vector,
/// or `None` if the write must be skipped.
///
/// Four ways a write is refused, and the third is the one a hand-written
/// `y * map_w + x` misses: `map_size` is authored data that nothing forces to
/// agree with the length of `tiles`, so a tilemap declaring a map far larger
/// than its own vector can make `y * map_w` WRAP on wasm32's 32-bit `usize`.
/// A wrapped product lands back inside the vector and writes the WRONG cell —
/// silent corruption that the `< tiles_len` bound below cannot see, because the
/// wrapped value passes it. Checked arithmetic turns that into a skip.
///
/// Kept in `core/` rather than the bridge so it is unit-testable: `bridge/` is
/// `#[cfg(target_arch = "wasm32")]`, so native `cargo test` never compiles it.
pub fn tile_flat_index(
    x: usize,
    y: usize,
    map_w: usize,
    map_h: usize,
    tiles_len: usize,
) -> Option<usize> {
    if x >= map_w || y >= map_h {
        return None;
    }
    let index = y.checked_mul(map_w)?.checked_add(x)?;
    if index >= tiles_len {
        return None;
    }
    Some(index)
}

/// A rectangle of cells.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TileRegion {
    pub x: usize,
    pub y: usize,
    pub width: usize,
    pub height: usize,
}

impl TileRegion {
    fn contains(&self, x: usize, y: usize) -> bool {
        x >= self.x && x - self.x < self.width && y >= self.y && y - self.y < self.height
    }
}

/// Which neighbors of a cell are the same terrain, as a number.
///
/// Clockwise from the top (row 0 is the top row). `Four`: top 1, right 2, bottom 4, left 8.
/// `Eight`: top 1, top right 2, right 4, bottom right 8, bottom 16, bottom left 32, left 64,
/// top left 128. A corner only counts between two sides that count, because no tile looks
/// different without them: 47 masks are left of 256.
pub fn terrain_bitmask(
    x: usize,
    y: usize,
    neighbors: AutotileNeighbors,
    is_terrain: impl Fn(usize, usize) -> bool,
) -> u8 {
    // Left of column 0 wraps to a column that no map has.
    let at = |dx: isize, dy: isize| is_terrain(x.wrapping_add_signed(dx), y.wrapping_add_signed(dy));
    let (top, right, bottom, left) = (at(0, -1), at(1, 0), at(0, 1), at(-1, 0));
    let bits = |set: &[bool]| set.iter().enumerate().map(|(bit, is_set)| u8::from(*is_set) << bit).sum();
    match neighbors {
        AutotileNeighbors::Four => bits(&[top, right, bottom, left]),
        AutotileNeighbors::Eight => bits(&[
            top,
            top && right && at(1, -1),
            right,
            bottom && right && at(1, 1),
            bottom,
            bottom && left && at(-1, 1),
            left,
            top && left && at(-1, -1),
        ]),
    }
}

/// The tile for a mask: that of the rule with exactly this mask, or else the default.
pub fn resolve_autotile_tile(rule_set: &AutotileRuleSet, mask: u8) -> Option<u32> {
    rule_set.rules.iter().find(|rule| rule.mask == mask).map(|rule| rule.tile).or(rule_set.default_tile)
}

/// Which tile each cell gets when `region` becomes this terrain, as index and tile.
///
/// A cell next to the region that is this terrain already has a new neighbor, so it is
/// resolved again. An error leaves nothing half done, because nothing is written here.
pub fn resolve_terrain_region(
    layer: &TilemapLayer,
    map_size: [u32; 2],
    region: TileRegion,
    rule_set: &AutotileRuleSet,
) -> Result<Vec<(usize, u32)>, String> {
    let [map_w, map_h] = map_size.map(|size| size as usize);
    let is_inside = |start: usize, size: usize, end: usize| {
        size > 0 && start.checked_add(size).is_some_and(|region_end| region_end <= end)
    };
    if !is_inside(region.x, region.width, map_w) || !is_inside(region.y, region.height, map_h) {
        return Err(format!("The region is empty or reaches outside the {map_w}x{map_h} map"));
    }
    let index_of = |x: usize, y: usize| tile_flat_index(x, y, map_w, map_h, layer.tiles.len());
    let is_terrain = |x: usize, y: usize| {
        region.contains(x, y)
            || index_of(x, y).and_then(|index| layer.tiles[index]).is_some_and(|tile| {
                rule_set.default_tile == Some(tile) || rule_set.rules.iter().any(|rule| rule.tile == tile)
            })
    };

    let mut cells = Vec::new();
    for y in region.y.saturating_sub(1)..(region.y + region.height + 1).min(map_h) {
        for x in region.x.saturating_sub(1)..(region.x + region.width + 1).min(map_w) {
            if !is_terrain(x, y) {
                continue;
            }
            let mask = terrain_bitmask(x, y, rule_set.neighbors, is_terrain);
            match (index_of(x, y), resolve_autotile_tile(rule_set, mask)) {
                (Some(index), Some(tile)) => cells.push((index, tile)),
                (None, _) => return Err(format!("The layer '{}' has no cell ({x}, {y})", layer.name)),
                // A neighbor keeps the tile that it has.
                (_, None) if !region.contains(x, y) => {}
                (_, None) => {
                    return Err(format!(
                        "The rule set '{}' has no tile for the neighbors {mask} of cell ({x}, {y}), and no default tile",
                        rule_set.name
                    ));
                }
            }
        }
    }
    Ok(cells)
}

/// Paint a region with a terrain, as one step of the history. Answers how many cells changed.
///
/// All or nothing: with an error, the map and the history are as before.
pub fn paint_terrain_region(
    tilemap: &mut TilemapData,
    tileset: Option<&TilesetData>,
    request: &PaintTerrainRegionRequest,
    history: &mut HistoryStack,
) -> Result<usize, String> {
    let layer = tilemap
        .layers
        .get(request.layer)
        .ok_or_else(|| format!("There is no layer {}: the tilemap has {}", request.layer, tilemap.layers.len()))?;
    let rule_set = layer.autotile_rule_sets.iter().find(|set| set.id == request.rule_set_id).ok_or_else(|| {
        let ids: Vec<&str> = layer.autotile_rule_sets.iter().map(|set| set.id.as_str()).collect();
        format!("The layer '{}' has no rule set '{}'. It has: [{}]", layer.name, request.rule_set_id, ids.join(", "))
    })?;
    let mut cells = resolve_terrain_region(layer, tilemap.map_size, request.region, rule_set)?;
    // Without its grid, nothing says which tiles there are.
    if let Some(tileset) = tileset {
        let count = u64::from(tileset.grid_size[0]) * u64::from(tileset.grid_size[1]);
        if let Some((_, tile)) = cells.iter().find(|(_, tile)| u64::from(*tile) >= count) {
            return Err(format!("The rule set '{}' uses tile {tile}, but the tileset has {count} tiles", rule_set.name));
        }
    }
    cells.retain(|(index, tile)| layer.tiles[*index] != Some(*tile));
    if cells.is_empty() {
        return Ok(0);
    }
    let old_tilemap = tilemap.clone();
    for (index, tile) in &cells {
        tilemap.layers[request.layer].tiles[*index] = Some(*tile);
    }
    history.push(UndoableAction::TilemapChange {
        entity_id: request.entity_id.clone(),
        old_tilemap: Some(old_tilemap),
        new_tilemap: Some(tilemap.clone()),
    });
    Ok(cells.len())
}

/// Write one cell's collision shape into a layer, growing `collision_shapes` to
/// match `tiles.len()` (filling the gap with `CollisionShape::None`) the first
/// time a shape is authored on the layer.
///
/// Returns `true` only when the effective shape changes. Invalid coordinates
/// and edits to the current shape leave the vector untouched, including an
/// absent or short vector whose missing entries already mean `None`.
///
/// Lives in `core/` beside `tile_flat_index` for the same reason: the bridge is
/// `wasm32`-only, so any assertion about this write would never run under
/// native `cargo test --lib`.
pub fn set_layer_collision_shape(
    layer: &mut TilemapLayer,
    x: usize,
    y: usize,
    map_w: usize,
    map_h: usize,
    shape: CollisionShape,
) -> bool {
    let tiles_len = layer.tiles.len();
    let Some(index) = tile_flat_index(x, y, map_w, map_h, tiles_len) else {
        return false;
    };
    if layer
        .collision_shapes
        .get(index)
        .copied()
        .unwrap_or_default()
        == shape
    {
        return false;
    }
    if layer.collision_shapes.len() != tiles_len {
        // Initialize missing metadata cells without inventing collider behavior.
        layer
            .collision_shapes
            .resize(tiles_len, CollisionShape::None);
    }
    layer.collision_shapes[index] = shape;
    true
}

/// Apply one authored shape edit and record its undo snapshot only when changed.
/// Shared by the bridge and native tests so no-op edits preserve redo history.
pub fn apply_tile_collision_shape_edit(
    tilemap: &mut TilemapData,
    entity_id: &str,
    layer_index: usize,
    x: usize,
    y: usize,
    shape: CollisionShape,
    history: &mut HistoryStack,
) -> bool {
    let Some(layer) = tilemap.layers.get(layer_index) else {
        return false;
    };
    let map_w = tilemap.map_size[0] as usize;
    let map_h = tilemap.map_size[1] as usize;
    let Some(index) = tile_flat_index(x, y, map_w, map_h, layer.tiles.len()) else {
        return false;
    };
    if layer
        .collision_shapes
        .get(index)
        .copied()
        .unwrap_or_default()
        == shape
    {
        return false;
    }

    let old_tilemap = tilemap.clone();
    if !set_layer_collision_shape(&mut tilemap.layers[layer_index], x, y, map_w, map_h, shape) {
        return false;
    }
    history.push(UndoableAction::TilemapChange {
        entity_id: entity_id.to_string(),
        old_tilemap: Some(old_tilemap),
        new_tilemap: Some(tilemap.clone()),
    });
    true
}

/// Test whether two axis-aligned boxes overlap. Edge-touching does not count as
/// overlap (strict inequalities), so a player resting exactly on a surface is
/// not reported as embedded in it.
fn aabb_overlap(a_min: [f32; 2], a_max: [f32; 2], b_min: [f32; 2], b_max: [f32; 2]) -> bool {
    a_min[0] < b_max[0] && a_max[0] > b_min[0] && a_min[1] < b_max[1] && a_max[1] > b_min[1]
}

/// Whether a point given in tile-local normalized coordinates (the tile is the
/// unit square, `(0,0)` bottom-left, `(1,1)` top-right, world Y-up) lies inside
/// the solid region of `shape`.
///
/// This is the canonical definition of every shape's silhouette; the AABB
/// resolver below is defined in terms of it for the slope cases.
pub fn point_in_tile_solid(shape: CollisionShape, lx: f32, ly: f32) -> bool {
    if !(0.0..=1.0).contains(&lx) || !(0.0..=1.0).contains(&ly) {
        return false;
    }
    match shape {
        CollisionShape::None => false,
        CollisionShape::Full => true,
        CollisionShape::HalfTop => ly >= 0.5,
        CollisionShape::HalfBottom => ly <= 0.5,
        CollisionShape::SlopeLeft => ly <= 1.0 - lx,
        CollisionShape::SlopeRight => ly <= lx,
    }
}

/// The solid axis-aligned sub-box of a box-type shape, in tile-local normalized
/// coordinates. `None` for `CollisionShape::None` (no collision) and for the
/// slope shapes, whose solid region is triangular — callers resolve those
/// through `point_in_tile_solid` instead.
pub fn shape_solid_box(shape: CollisionShape) -> Option<([f32; 2], [f32; 2])> {
    match shape {
        CollisionShape::None => None,
        CollisionShape::Full => Some(([0.0, 0.0], [1.0, 1.0])),
        CollisionShape::HalfTop => Some(([0.0, 0.5], [1.0, 1.0])),
        CollisionShape::HalfBottom => Some(([0.0, 0.0], [1.0, 0.5])),
        CollisionShape::SlopeLeft | CollisionShape::SlopeRight => None,
    }
}

/// Whether a player AABB (world-space `min`/`max`) collides with the solid
/// region of a tile whose bottom-left corner sits at `tile_min` and whose side
/// length is `tile_size`.
///
/// Box shapes (`Full`, `HalfTop`, `HalfBottom`) are resolved exactly by
/// overlapping the player box with the shape's solid sub-box. Slopes are
/// resolved by sampling the corners of the player∩tile rectangle against
/// `point_in_tile_solid`, which is sufficient for the triangular silhouettes
/// and keeps this function total for all six shapes.
///
/// This standalone geometry helper defines authoring silhouettes. It is not
/// called by Rapier or player movement and does not prove runtime collision
/// behavior; runtime collider generation remains tracked in #9814.
pub fn player_overlaps_tile_solid(
    player_min: [f32; 2],
    player_max: [f32; 2],
    tile_min: [f32; 2],
    tile_size: f32,
    shape: CollisionShape,
) -> bool {
    if tile_size <= 0.0 {
        return false;
    }
    let tile_max = [tile_min[0] + tile_size, tile_min[1] + tile_size];

    // A shape with no solid region never collides.
    if shape == CollisionShape::None {
        return false;
    }

    if let Some((box_min, box_max)) = shape_solid_box(shape) {
        let solid_min = [
            tile_min[0] + box_min[0] * tile_size,
            tile_min[1] + box_min[1] * tile_size,
        ];
        let solid_max = [
            tile_min[0] + box_max[0] * tile_size,
            tile_min[1] + box_max[1] * tile_size,
        ];
        return aabb_overlap(player_min, player_max, solid_min, solid_max);
    }

    // Slope: the player must first overlap the tile bounds at all, then some
    // corner of the overlap region must fall inside the slope triangle.
    if !aabb_overlap(player_min, player_max, tile_min, tile_max) {
        return false;
    }
    let clamp = |v: f32, lo: f32, hi: f32| v.max(lo).min(hi);
    let ix_min = clamp(player_min[0], tile_min[0], tile_max[0]);
    let ix_max = clamp(player_max[0], tile_min[0], tile_max[0]);
    let iy_min = clamp(player_min[1], tile_min[1], tile_max[1]);
    let iy_max = clamp(player_max[1], tile_min[1], tile_max[1]);
    for (wx, wy) in [
        (ix_min, iy_min),
        (ix_max, iy_min),
        (ix_min, iy_max),
        (ix_max, iy_max),
    ] {
        let lx = (wx - tile_min[0]) / tile_size;
        let ly = (wy - tile_min[1]) / tile_size;
        if point_in_tile_solid(shape, lx, ly) {
            return true;
        }
    }
    false
}

#[cfg(test)]
mod tile_flat_index_tests {
    use super::tile_flat_index;

    #[test]
    fn resolves_an_in_range_coordinate() {
        // Row-major: (x=3, y=2) on a 20-wide map is 2 * 20 + 3.
        assert_eq!(tile_flat_index(3, 2, 20, 15, 300), Some(43));
    }

    #[test]
    fn resolves_the_first_and_last_cell() {
        assert_eq!(tile_flat_index(0, 0, 20, 15, 300), Some(0));
        assert_eq!(tile_flat_index(19, 14, 20, 15, 300), Some(299));
    }

    #[test]
    fn refuses_a_coordinate_outside_the_declared_map() {
        assert_eq!(tile_flat_index(20, 0, 20, 15, 300), None);
        assert_eq!(tile_flat_index(0, 15, 20, 15, 300), None);
    }

    #[test]
    fn refuses_an_index_past_the_end_of_the_tiles_vector() {
        // Inside the DECLARED map, but the layer's vector was never grown to
        // match: map_size and tiles.len() are independent authored data.
        assert_eq!(tile_flat_index(19, 14, 20, 15, 100), None);
    }

    #[test]
    fn refuses_a_multiplication_that_would_overflow() {
        // `y * map_w` cannot be represented, so there is no honest index. A bare
        // `*` would wrap to a small value that passes the `< tiles_len` bound
        // and corrupt an unrelated cell.
        let huge = usize::MAX / 2 + 1;
        assert_eq!(tile_flat_index(0, 2, huge, usize::MAX, usize::MAX), None);
    }

    #[test]
    fn refuses_an_addition_that_would_overflow() {
        // The product fits but the column push past it does not.
        assert_eq!(
            tile_flat_index(2, 1, usize::MAX, usize::MAX, usize::MAX),
            None,
        );
    }
}

#[cfg(test)]
mod collision_shape_tests {
    use super::*;

    #[test]
    fn every_shape_round_trips_through_the_wire_strings() {
        for shape in [
            CollisionShape::None,
            CollisionShape::Full,
            CollisionShape::HalfTop,
            CollisionShape::HalfBottom,
            CollisionShape::SlopeLeft,
            CollisionShape::SlopeRight,
        ] {
            assert_eq!(CollisionShape::from_wire(shape.as_wire()), Some(shape));
        }
    }

    #[test]
    fn serde_uses_the_camelcase_wire_strings() {
        assert_eq!(
            serde_json::to_string(&CollisionShape::HalfTop).unwrap(),
            "\"halfTop\"",
        );
        assert_eq!(
            serde_json::from_str::<CollisionShape>("\"slopeRight\"").unwrap(),
            CollisionShape::SlopeRight,
        );
    }

    #[test]
    fn an_unknown_wire_string_is_refused_rather_than_defaulted() {
        // A typo must be a reportable error, never a silent passable cell.
        assert_eq!(CollisionShape::from_wire("halftop"), None);
        assert_eq!(CollisionShape::from_wire(""), None);
        assert_eq!(CollisionShape::from_wire("solid"), None);
    }

    #[test]
    fn the_default_shape_is_none() {
        assert_eq!(CollisionShape::default(), CollisionShape::None);
    }

    #[test]
    fn a_layer_deserialized_without_collision_shapes_defaults_to_empty() {
        // Every pre-OP-04 scene is exactly this shape: no `collisionShapes` key.
        // It must load, leave the shape vector empty, and preserve the legacy
        // layer flag as metadata without claiming runtime collision behavior.
        let json = r#"{
            "name": "Layer 1",
            "tiles": [null, 3, null, 7],
            "visible": true,
            "opacity": 1.0,
            "isCollision": true
        }"#;
        let layer: TilemapLayer = serde_json::from_str(json).unwrap();
        assert!(layer.collision_shapes.is_empty());
        assert!(layer.is_collision);
        assert_eq!(layer.tiles, vec![None, Some(3), None, Some(7)]);
    }

    #[test]
    fn a_populated_collision_shapes_array_round_trips() {
        let json = r#"{
            "name": "Ground",
            "tiles": [1, 2],
            "visible": true,
            "opacity": 1.0,
            "isCollision": true,
            "collisionShapes": ["full", "halfTop"]
        }"#;
        let layer: TilemapLayer = serde_json::from_str(json).unwrap();
        assert_eq!(
            layer.collision_shapes,
            vec![CollisionShape::Full, CollisionShape::HalfTop],
        );
        // And re-serializing keeps the field.
        let back = serde_json::to_string(&layer).unwrap();
        assert!(back.contains("\"collisionShapes\""));
        assert!(back.contains("\"halfTop\""));
    }
}

#[cfg(test)]
mod set_layer_collision_shape_tests {
    use super::*;

    fn layer(tiles: usize) -> TilemapLayer {
        TilemapLayer {
            name: "L".to_string(),
            tiles: vec![None; tiles],
            visible: true,
            opacity: 1.0,
            is_collision: true,
            collision_shapes: Vec::new(),
            autotile_rule_sets: Vec::new(),
        }
    }

    #[test]
    fn first_write_grows_the_vector_and_defaults_the_rest_to_none() {
        // 4x1 map. Author a shape at x=2 only.
        let mut l = layer(4);
        assert!(set_layer_collision_shape(
            &mut l,
            2,
            0,
            4,
            1,
            CollisionShape::HalfBottom,
        ));
        assert_eq!(l.collision_shapes.len(), 4);
        assert_eq!(
            l.collision_shapes,
            vec![
                CollisionShape::None,
                CollisionShape::None,
                CollisionShape::HalfBottom,
                CollisionShape::None,
            ],
        );
    }

    #[test]
    fn an_out_of_range_cell_writes_nothing() {
        // The "rejects or recovers from invalid work" scenario: an oversized
        // edit must not corrupt existing cells. Seed one authored shape first.
        let mut l = layer(4);
        assert!(set_layer_collision_shape(
            &mut l,
            0,
            0,
            4,
            1,
            CollisionShape::Full
        ));
        let before = l.collision_shapes.clone();

        assert!(!set_layer_collision_shape(
            &mut l,
            9,
            0,
            4,
            1,
            CollisionShape::SlopeLeft
        ));
        assert!(!set_layer_collision_shape(
            &mut l,
            0,
            9,
            4,
            1,
            CollisionShape::SlopeLeft
        ));
        assert_eq!(l.collision_shapes, before, "invalid edit left cells intact");
    }

    #[test]
    fn a_second_write_does_not_reset_earlier_cells() {
        let mut l = layer(3);
        assert!(set_layer_collision_shape(
            &mut l,
            0,
            0,
            3,
            1,
            CollisionShape::Full
        ));
        assert!(set_layer_collision_shape(
            &mut l,
            2,
            0,
            3,
            1,
            CollisionShape::HalfTop
        ));
        assert_eq!(l.collision_shapes[0], CollisionShape::Full);
        assert_eq!(l.collision_shapes[2], CollisionShape::HalfTop);
        assert_eq!(l.collision_shapes.len(), 3);
    }
}

#[cfg(test)]
mod collision_silhouette_geometry_tests {
    use super::*;

    // Pure overlap queries against authored silhouettes. These assertions do
    // not run a player, Rapier, or a game frame; runtime integration is #9814.
    // A unit tile at the origin keeps the geometry expectations legible.

    const TILE_MIN: [f32; 2] = [0.0, 0.0];
    const TILE: f32 = 1.0;

    #[test]
    fn half_top_collides_only_in_its_solid_upper_half() {
        // Player sitting in the UPPER half → collides.
        assert!(player_overlaps_tile_solid(
            [0.25, 0.6],
            [0.75, 0.9],
            TILE_MIN,
            TILE,
            CollisionShape::HalfTop,
        ));
        // Player entirely in the LOWER half → passes through.
        assert!(!player_overlaps_tile_solid(
            [0.25, 0.1],
            [0.75, 0.4],
            TILE_MIN,
            TILE,
            CollisionShape::HalfTop,
        ));
        // Player straddling the midline → collides (it reaches the solid part).
        assert!(player_overlaps_tile_solid(
            [0.25, 0.3],
            [0.75, 0.7],
            TILE_MIN,
            TILE,
            CollisionShape::HalfTop,
        ));
    }

    #[test]
    fn half_bottom_is_the_mirror_of_half_top() {
        // Lower-half player collides; upper-half player passes through.
        assert!(player_overlaps_tile_solid(
            [0.25, 0.1],
            [0.75, 0.4],
            TILE_MIN,
            TILE,
            CollisionShape::HalfBottom,
        ));
        assert!(!player_overlaps_tile_solid(
            [0.25, 0.6],
            [0.75, 0.9],
            TILE_MIN,
            TILE,
            CollisionShape::HalfBottom,
        ));
    }

    #[test]
    fn full_collides_anywhere_inside_and_none_never_collides() {
        let lower = ([0.25, 0.1], [0.75, 0.4]);
        let upper = ([0.25, 0.6], [0.75, 0.9]);
        for (min, max) in [lower, upper] {
            assert!(player_overlaps_tile_solid(
                min,
                max,
                TILE_MIN,
                TILE,
                CollisionShape::Full,
            ));
            assert!(!player_overlaps_tile_solid(
                min,
                max,
                TILE_MIN,
                TILE,
                CollisionShape::None,
            ));
        }
    }

    #[test]
    fn a_player_outside_the_tile_never_collides() {
        assert!(!player_overlaps_tile_solid(
            [2.0, 2.0],
            [2.5, 2.5],
            TILE_MIN,
            TILE,
            CollisionShape::Full,
        ));
    }

    #[test]
    fn half_top_resolution_scales_with_tile_size() {
        // A 32px tile at world (100, 200): solid region is y in [216, 232].
        let tile_min = [100.0, 200.0];
        let size = 32.0;
        // Player near the top of the cell → collides.
        assert!(player_overlaps_tile_solid(
            [104.0, 220.0],
            [120.0, 228.0],
            tile_min,
            size,
            CollisionShape::HalfTop,
        ));
        // Player in the lower quarter (y in [204, 210]) → passes through.
        assert!(!player_overlaps_tile_solid(
            [104.0, 204.0],
            [120.0, 210.0],
            tile_min,
            size,
            CollisionShape::HalfTop,
        ));
    }

    #[test]
    fn slope_left_is_solid_below_its_falling_diagonal() {
        // SlopeLeft solid region: y <= 1 - x. Bottom-left corner is solid,
        // top-right corner is open.
        assert!(point_in_tile_solid(CollisionShape::SlopeLeft, 0.1, 0.1));
        assert!(!point_in_tile_solid(CollisionShape::SlopeLeft, 0.9, 0.9));
        // A player hugging the low-left corner overlaps the slope.
        assert!(player_overlaps_tile_solid(
            [0.0, 0.0],
            [0.3, 0.3],
            TILE_MIN,
            TILE,
            CollisionShape::SlopeLeft,
        ));
        // A player pinned to the open top-right corner does not.
        assert!(!player_overlaps_tile_solid(
            [0.85, 0.85],
            [1.0, 1.0],
            TILE_MIN,
            TILE,
            CollisionShape::SlopeLeft,
        ));
    }

    #[test]
    fn slope_right_mirrors_slope_left() {
        assert!(point_in_tile_solid(CollisionShape::SlopeRight, 0.9, 0.1));
        assert!(!point_in_tile_solid(CollisionShape::SlopeRight, 0.1, 0.9));
    }
}

#[cfg(test)]
mod collision_shape_history_tests {
    use super::*;

    fn tilemap(shapes: Vec<CollisionShape>) -> TilemapData {
        TilemapData {
            map_size: [4, 1],
            layers: vec![TilemapLayer {
                name: "Ground".into(),
                tiles: vec![Some(1); 4],
                visible: true,
                opacity: 1.0,
                is_collision: true,
                collision_shapes: shapes,
                autotile_rule_sets: Vec::new(),
            }],
            ..Default::default()
        }
    }

    fn history_with_redo() -> HistoryStack {
        let mut history = HistoryStack::default();
        history.push_redo(UndoableAction::Rename {
            entity_id: "other".into(),
            old_name: "Before".into(),
            new_name: "After".into(),
        });
        history.dirty = false;
        history
    }

    #[test]
    fn unchanged_shapes_preserve_metadata_and_redo_without_an_undo_entry() {
        for (shapes, shape) in [
            (vec![], CollisionShape::None),
            (vec![CollisionShape::None], CollisionShape::None),
            (vec![CollisionShape::Full; 4], CollisionShape::Full),
        ] {
            let mut tilemap = tilemap(shapes);
            let before = serde_json::to_value(&tilemap).unwrap();
            let mut history = history_with_redo();

            assert!(!apply_tile_collision_shape_edit(
                &mut tilemap,
                "tm",
                0,
                3,
                0,
                shape,
                &mut history,
            ));

            assert_eq!(serde_json::to_value(&tilemap).unwrap(), before);
            assert!(!history.can_undo(), "no-op must not consume an undo step");
            assert!(history.can_redo(), "no-op must not discard existing redo");
            assert!(!history.dirty, "no-op must leave history unchanged");
        }
    }

    #[test]
    fn a_real_edit_records_exact_snapshots_and_a_repeat_adds_no_history() {
        let mut tilemap = tilemap(vec![]);
        let before = serde_json::to_value(&tilemap).unwrap();
        let mut history = history_with_redo();

        assert!(apply_tile_collision_shape_edit(
            &mut tilemap,
            "tm",
            0,
            2,
            0,
            CollisionShape::HalfTop,
            &mut history,
        ));
        assert!(
            !history.can_redo(),
            "a real edit starts a new history branch"
        );
        assert!(!apply_tile_collision_shape_edit(
            &mut tilemap,
            "tm",
            0,
            2,
            0,
            CollisionShape::HalfTop,
            &mut history,
        ));

        match history.pop_undo().expect("one authored edit") {
            UndoableAction::TilemapChange {
                entity_id,
                old_tilemap,
                new_tilemap,
            } => {
                assert_eq!(entity_id, "tm");
                assert_eq!(serde_json::to_value(old_tilemap.unwrap()).unwrap(), before);
                assert_eq!(
                    serde_json::to_value(new_tilemap.unwrap()).unwrap(),
                    serde_json::to_value(&tilemap).unwrap(),
                );
                assert!(
                    tilemap.layers[0].is_collision,
                    "legacy flag remains metadata"
                );
            }
            _ => panic!("expected a tilemap authoring action"),
        }
        assert!(
            history.pop_undo().is_none(),
            "repeated shape did not add an action"
        );
    }

    #[test]
    fn invalid_layers_and_cells_preserve_redo_and_tilemap_data() {
        for (layer, x, y) in [(1, 0, 0), (0, 4, 0), (0, 0, 1)] {
            let mut tilemap = tilemap(vec![CollisionShape::Full; 4]);
            let before = serde_json::to_value(&tilemap).unwrap();
            let mut history = history_with_redo();

            assert!(!apply_tile_collision_shape_edit(
                &mut tilemap,
                "tm",
                layer,
                x,
                y,
                CollisionShape::HalfTop,
                &mut history,
            ));

            assert_eq!(serde_json::to_value(&tilemap).unwrap(), before);
            assert!(!history.can_undo());
            assert!(history.can_redo());
            assert!(!history.dirty);
        }
    }
}

#[cfg(test)]
mod autotile_tests {
    use super::*;

    /// Each mask has a tile of its own: 100 + mask.
    fn rules(neighbors: AutotileNeighbors) -> AutotileRuleSet {
        AutotileRuleSet {
            id: "grass".into(),
            name: "Grass".into(),
            neighbors,
            rules: (0..=u8::MAX).map(|mask| AutotileRule { mask, tile: 100 + u32::from(mask) }).collect(),
            default_tile: None,
        }
    }

    fn layer(tiles: Vec<Option<u32>>) -> TilemapLayer {
        TilemapLayer { tiles, ..TilemapData::default().layers.remove(0) }
    }

    fn region(x: usize, y: usize, width: usize, height: usize) -> TileRegion {
        TileRegion { x, y, width, height }
    }

    #[test]
    fn a_lone_cell_has_no_neighbors_and_a_covered_one_has_all() {
        for (neighbors, all) in [(AutotileNeighbors::Four, 15), (AutotileNeighbors::Eight, 255)] {
            assert_eq!(terrain_bitmask(0, 0, neighbors, |x, y| (x, y) == (0, 0)), 0);
            assert_eq!(terrain_bitmask(5, 5, neighbors, |_, _| true), all);
        }
    }

    #[test]
    fn each_side_has_its_bit() {
        let sides = [(5, 4), (6, 5), (5, 6), (4, 5)];
        for (i, side) in sides.into_iter().enumerate() {
            let is_side = |x, y| (x, y) == side;
            assert_eq!(terrain_bitmask(5, 5, AutotileNeighbors::Four, is_side), 1 << i);
            assert_eq!(terrain_bitmask(5, 5, AutotileNeighbors::Eight, is_side), 1 << (2 * i));
        }
    }

    #[test]
    fn a_corner_counts_only_between_two_sides() {
        let mask = |cells: &[(usize, usize)]| terrain_bitmask(5, 5, AutotileNeighbors::Eight, |x, y| cells.contains(&(x, y)));
        assert_eq!(mask(&[(6, 4)]), 0);
        assert_eq!(mask(&[(6, 4), (5, 4)]), 1);
        assert_eq!(mask(&[(6, 4), (5, 4), (6, 5)]), 1 + 2 + 4);
        assert_eq!(mask(&[(6, 6), (6, 5), (5, 6)]), 4 + 8 + 16);
        assert_eq!(mask(&[(4, 6), (5, 6), (4, 5)]), 16 + 32 + 64);
        assert_eq!(mask(&[(4, 4), (4, 5), (5, 4)]), 64 + 128 + 1);
    }

    #[test]
    fn a_mask_without_a_rule_gets_the_default() {
        let mut set = rules(AutotileNeighbors::Four);
        set.rules.truncate(1);
        assert_eq!(resolve_autotile_tile(&set, 0), Some(100));
        assert_eq!(resolve_autotile_tile(&set, 3), None);
        set.default_tile = Some(7);
        assert_eq!(resolve_autotile_tile(&set, 3), Some(7));
    }

    #[test]
    fn a_region_gets_one_tile_for_each_cell_with_edges_at_the_border_of_the_map() {
        // The whole of a 3x3 map.
        let cells = resolve_terrain_region(&layer(vec![None; 9]), [3, 3], region(0, 0, 3, 3), &rules(AutotileNeighbors::Four));
        let masks: Vec<u32> = cells.unwrap().into_iter().map(|(_, tile)| tile - 100).collect();
        assert_eq!(masks, [6, 14, 12, 7, 15, 13, 3, 11, 9]);
    }

    #[test]
    fn a_region_joins_the_terrain_beside_it_and_leaves_other_tiles() {
        // One row: another tile, a cell of this terrain, then the two that are painted.
        let row = layer(vec![Some(5), Some(100), None, None, None]);
        let cells = resolve_terrain_region(&row, [5, 1], region(2, 0, 2, 1), &rules(AutotileNeighbors::Four)).unwrap();
        assert_eq!(cells, [(1, 100 + 2), (2, 100 + 10), (3, 100 + 8)]);
    }

    #[test]
    fn a_region_that_does_not_fit_is_refused() {
        let map = layer(vec![None; 9]);
        let set = rules(AutotileNeighbors::Four);
        for bad in [region(1, 0, 3, 1), region(0, 2, 1, 2), region(0, 0, 0, 1), region(3, 0, 1, 1), region(1, 0, usize::MAX, 1)] {
            let error = resolve_terrain_region(&map, [3, 3], bad, &set).unwrap_err();
            assert!(error.contains("outside the 3x3 map"), "{bad:?}: {error}");
        }
        // The map says more than the layer holds.
        assert!(resolve_terrain_region(&map, [3, 9], region(0, 5, 1, 1), &set).unwrap_err().contains("no cell"));
    }

    #[test]
    fn a_cell_without_a_tile_refuses_the_region_but_a_neighbor_keeps_its_own() {
        let mut set = rules(AutotileNeighbors::Four);
        set.rules.retain(|rule| rule.mask != 2);
        let row = layer(vec![Some(100), None, None]);
        assert_eq!(resolve_terrain_region(&row, [3, 1], region(1, 0, 1, 1), &set).unwrap(), [(1, 100 + 8)]);
        let error = resolve_terrain_region(&row, [3, 1], region(0, 0, 2, 1), &set).unwrap_err();
        assert!(error.contains("'Grass'") && error.contains("neighbors 2 of cell (0, 0)"), "{error}");
    }

    #[test]
    fn an_older_layer_has_no_rule_sets_and_is_saved_without_the_key() {
        let json = r#"{"name":"L","tiles":[null],"visible":true,"opacity":1.0,"isCollision":false}"#;
        let old: TilemapLayer = serde_json::from_str(json).unwrap();
        assert!(old.autotile_rule_sets.is_empty());
        assert!(!serde_json::to_string(&old).unwrap().contains("autotile"));
    }

    #[test]
    fn a_rule_set_is_saved_in_the_spelling_of_the_editor() {
        let json = serde_json::json!({
            "id": "grass", "name": "Grass", "neighbors": "eight",
            "rules": [{ "mask": 255, "tile": 3 }], "defaultTile": null,
        });
        let set: AutotileRuleSet = serde_json::from_value(json.clone()).unwrap();
        assert_eq!(set.rules, [AutotileRule { mask: 255, tile: 3 }]);
        assert_eq!(serde_json::to_value(&set).unwrap(), json);
        // A mask above 255 is no mask.
        assert!(serde_json::from_value::<AutotileRule>(serde_json::json!({ "mask": 256, "tile": 0 })).is_err());
    }

    /// A 3x1 map with a tile that is no terrain, the rules above, and a request for the rest.
    fn painting() -> (TilemapData, PaintTerrainRegionRequest) {
        let mut tilemap = TilemapData { map_size: [3, 1], ..TilemapData::default() };
        tilemap.layers = vec![TilemapLayer {
            autotile_rule_sets: vec![rules(AutotileNeighbors::Four)],
            ..layer(vec![Some(5), None, None])
        }];
        let request = PaintTerrainRegionRequest {
            entity_id: "map".into(),
            layer: 0,
            region: region(1, 0, 2, 1),
            rule_set_id: "grass".into(),
            request_id: None,
        };
        (tilemap, request)
    }

    fn tileset(grid_size: [u32; 2]) -> TilesetData {
        TilesetData { asset_id: "t".into(), tile_size: [16, 16], grid_size, spacing: 0, margin: 0, tiles: vec![] }
    }

    #[test]
    fn painting_a_region_is_one_step_and_painting_it_again_is_none() {
        let (mut tilemap, request) = painting();
        let mut history = HistoryStack::default();
        assert_eq!(paint_terrain_region(&mut tilemap, Some(&tileset([16, 16])), &request, &mut history), Ok(2));
        assert_eq!(tilemap.layers[0].tiles, [Some(5), Some(102), Some(108)]);
        assert_eq!(paint_terrain_region(&mut tilemap, None, &request, &mut history), Ok(0));
        let Some(UndoableAction::TilemapChange { entity_id, old_tilemap, new_tilemap }) = history.pop_undo() else {
            panic!("no step");
        };
        assert_eq!(entity_id, "map");
        assert_eq!(old_tilemap.unwrap().layers[0].tiles, [Some(5), None, None]);
        assert_eq!(new_tilemap.unwrap().layers[0].tiles, tilemap.layers[0].tiles);
        assert!(!history.can_undo());
    }

    #[test]
    fn a_refused_region_changes_no_cell_and_no_history() {
        let (tilemap, request) = painting();
        let small = tileset([8, 8]);
        for (request, tileset, expected) in [
            (PaintTerrainRegionRequest { layer: 1, ..request.clone() }, None, "no layer 1"),
            (PaintTerrainRegionRequest { rule_set_id: "sand".into(), ..request.clone() }, None, "It has: [grass]"),
            (PaintTerrainRegionRequest { region: region(1, 0, 3, 1), ..request.clone() }, None, "outside the 3x1 map"),
            (request.clone(), Some(&small), "uses tile 102, but the tileset has 64 tiles"),
        ] {
            let mut map = tilemap.clone();
            let mut history = HistoryStack::default();
            let error = paint_terrain_region(&mut map, tileset, &request, &mut history).unwrap_err();
            assert!(error.contains(expected), "{error}");
            assert_eq!(map.layers[0].tiles, tilemap.layers[0].tiles);
            assert!(!history.can_undo());
        }
    }
}
