//! Edit mode for polygon modeling (vertex/edge/face editing).

use bevy::mesh::{Indices, VertexAttributeValues};
use bevy::prelude::*;
use serde::{Serialize, Deserialize};
use std::collections::HashMap;

/// Marks an entity as being in edit mode (vertex/edge/face editing)
#[derive(Component, Debug, Clone, Serialize, Deserialize)]
pub struct EditModeData {
    pub active: bool,
    pub selection_mode: SelectionMode,
    pub selected_indices: Vec<u32>,
    pub wireframe_visible: bool,
    pub xray_mode: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum SelectionMode {
    Vertex,
    Edge,
    Face,
}

/// Mesh edit operation
#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum MeshOperation {
    Extrude { indices: Vec<u32>, distance: f32, direction: [f32; 3] },
    Inset { indices: Vec<u32>, amount: f32 },
    Bevel { indices: Vec<u32>, width: f32, segments: u32 },
    LoopCut { edge_index: u32, cuts: u32 },
    Merge { indices: Vec<u32> },
    Bridge { group_a: Vec<u32>, group_b: Vec<u32> },
    Subdivide { indices: Vec<u32>, level: u32 },
    DeleteElements { indices: Vec<u32>, mode: SelectionMode },
}

/// Result of a mesh operation (for undo)
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MeshEditSnapshot {
    pub entity_id: String,
    pub vertices: Vec<[f32; 3]>,
    pub normals: Vec<[f32; 3]>,
    pub indices: Vec<u32>,
    pub uvs: Vec<[f32; 2]>,
}

impl Default for EditModeData {
    fn default() -> Self {
        Self {
            active: false,
            selection_mode: SelectionMode::Face,
            selected_indices: Vec::new(),
            wireframe_visible: true,
            xray_mode: false,
        }
    }
}

pub fn perform_extrude(mesh: &mut Mesh, indices: &[u32], distance: f32, direction: [f32; 3]) {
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

/// Split every triangle in four, `level` times.
pub fn perform_subdivide(mesh: &mut Mesh, level: u32) {
    // Cap subdivision level: level 6 already produces ~65k triangles from a basic quad.
    // Level 20 would create ~1 trillion triangles — a guaranteed browser hang/OOM.
    if level > 5 {
        tracing::warn!("Subdivision level {} clamped to 5", level);
    }

    for _ in 0..level.min(5) {
        let indices: Vec<u32> = match mesh.indices() {
            Some(indices) => indices.iter().map(|index| index as u32).collect(),
            None => return,
        };
        let count = mesh.count_vertices();

        // The ends of each edge that gets a vertex in its middle. The new vertices come
        // after the old ones, in this order.
        let mut edges: Vec<(usize, usize)> = Vec::new();
        let mut middles: HashMap<(u32, u32), u32> = HashMap::new();
        let mut middle = |a: u32, b: u32| {
            *middles.entry((a.min(b), a.max(b))).or_insert_with(|| {
                edges.push((a as usize, b as usize));
                (count + edges.len() - 1) as u32
            })
        };
        let mut new_indices: Vec<u32> = Vec::with_capacity(indices.len() * 4);
        for face in indices.chunks_exact(3) {
            let (a, b, c) = (face[0], face[1], face[2]);
            let (ab, bc, ca) = (middle(a, b), middle(b, c), middle(c, a));
            new_indices.extend_from_slice(&[a, ab, ca, b, bc, ab, c, ca, bc, ab, bc, ca]);
        }

        // Every attribute must stay as long as the positions: the renderer draws only as many
        // vertices as the shortest one has, and the object disappears.
        for (attribute, values) in mesh.attributes_mut() {
            // Joints are numbers of bones, which have no middle; their weights belong to them.
            let copy = attribute.id == Mesh::ATTRIBUTE_JOINT_WEIGHT.id;
            add_middles(values, &edges, copy);
        }
        mesh.insert_indices(Indices::U32(new_indices));
    }

    recalculate_smooth_normals(mesh);
}

/// Append the value in the middle of each edge, or the one at its first end.
fn add_middles(values: &mut VertexAttributeValues, edges: &[(usize, usize)], copy: bool) {
    fn mean<const N: usize>(values: &mut Vec<[f32; N]>, edges: &[(usize, usize)], copy: bool) {
        for &(a, b) in edges {
            let (first, second) = (values[a], if copy { values[a] } else { values[b] });
            values.push(std::array::from_fn(|i| (first[i] + second[i]) * 0.5));
        }
    }
    macro_rules! others {
        ($($kind:ident),*) => {
            match values {
                VertexAttributeValues::Float32x2(values) => mean(values, edges, copy),
                VertexAttributeValues::Float32x3(values) => mean(values, edges, copy),
                VertexAttributeValues::Float32x4(values) => mean(values, edges, copy),
                $(VertexAttributeValues::$kind(values) => {
                    for &(a, _) in edges {
                        values.push(values[a]);
                    }
                })*
            }
        };
    }
    others!(
        Uint8, Uint8x2, Uint8x4, Sint8, Sint8x2, Sint8x4, Unorm8, Unorm8x2, Unorm8x4, Snorm8, Snorm8x2,
        Snorm8x4, Uint16, Uint16x2, Uint16x4, Sint16, Sint16x2, Sint16x4, Unorm16, Unorm16x2, Unorm16x4,
        Snorm16, Snorm16x2, Snorm16x4, Float16, Float16x2, Float16x4, Float32, Uint32, Uint32x2,
        Uint32x3, Uint32x4, Sint32, Sint32x2, Sint32x3, Sint32x4, Float64, Float64x2, Float64x3,
        Float64x4, Unorm10_10_10_2, Unorm8x4Bgra
    );
}

pub fn recalculate_smooth_normals(mesh: &mut Mesh) {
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

pub fn recalculate_flat_normals(mesh: &mut Mesh) {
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::terrain::build_terrain_mesh;

    fn lengths(mesh: &Mesh) -> Vec<(&'static str, usize)> {
        mesh.attributes().map(|(attribute, values)| (attribute.name, values.len())).collect()
    }

    #[test]
    fn subdividing_keeps_every_attribute_as_long_as_the_positions() {
        let terrain = build_terrain_mesh(&[0.0, 1.0, 2.0, 3.0], 2, 10.0);
        let bones = Mesh::from(Cuboid::default())
            .with_inserted_attribute(Mesh::ATTRIBUTE_TANGENT, vec![[1.0_f32, 0.0, 0.0, 1.0]; 24])
            .with_inserted_attribute(Mesh::ATTRIBUTE_JOINT_INDEX, VertexAttributeValues::Uint16x4(vec![[1, 2, 0, 0]; 24]))
            .with_inserted_attribute(Mesh::ATTRIBUTE_JOINT_WEIGHT, vec![[0.5_f32, 0.5, 0.0, 0.0]; 24]);
        for (mesh, faces) in [(terrain, 2), (bones, 12)] {
            let before = lengths(&mesh);
            for level in [1, 2] {
                let mut mesh = mesh.clone();
                perform_subdivide(&mut mesh, level);
                let after = lengths(&mesh);
                let count = mesh.attribute(Mesh::ATTRIBUTE_POSITION).unwrap().len();
                assert!(count > before[0].1);
                assert_eq!(after, before.iter().map(|(name, _)| (*name, count)).collect::<Vec<_>>());
                let indices: Vec<usize> = mesh.indices().unwrap().iter().collect();
                assert_eq!(indices.len(), faces * 3 * 4_usize.pow(level));
                assert!(indices.iter().all(|index| *index < count));
            }
        }
    }

    #[test]
    fn a_new_vertex_has_the_colour_and_the_place_between_its_neighbours() {
        let mut mesh = Mesh::new(bevy::mesh::PrimitiveTopology::TriangleList, bevy::asset::RenderAssetUsages::default())
            .with_inserted_attribute(Mesh::ATTRIBUTE_POSITION, vec![[0.0_f32, 0.0, 0.0], [2.0, 0.0, 0.0], [0.0, 2.0, 0.0]])
            .with_inserted_attribute(Mesh::ATTRIBUTE_COLOR, vec![[0.0_f32, 0.0, 0.0, 1.0], [1.0, 0.5, 0.0, 1.0], [0.0; 4]])
            .with_inserted_indices(Indices::U32(vec![0, 1, 2]));
        perform_subdivide(&mut mesh, 1);
        let Some(VertexAttributeValues::Float32x3(positions)) = mesh.attribute(Mesh::ATTRIBUTE_POSITION) else { panic!() };
        let Some(VertexAttributeValues::Float32x4(colors)) = mesh.attribute(Mesh::ATTRIBUTE_COLOR) else { panic!() };
        assert_eq!(positions[3..], [[1.0, 0.0, 0.0], [1.0, 1.0, 0.0], [0.0, 1.0, 0.0]]);
        assert_eq!(colors[3], [0.5, 0.25, 0.0, 1.0]);
        // All four triangles look the way the first one did.
        assert_eq!(mesh.indices().unwrap().iter().collect::<Vec<_>>(), [0, 3, 5, 1, 4, 3, 2, 5, 4, 3, 4, 5]);
    }
}
