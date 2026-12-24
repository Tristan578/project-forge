//! CSG (Constructive Solid Geometry) boolean operations.
//!
//! Provides union, difference, and intersection on mesh entities.
//! Uses the `csgrs` library for BSP-based boolean operations.

use bevy::prelude::*;
use bevy::mesh::{Indices, VertexAttributeValues, PrimitiveTopology};
use serde::{Deserialize, Serialize};

use csgrs::mesh::Mesh as CsgMesh;
use csgrs::mesh::polygon::Polygon as CsgPolygon;
use csgrs::mesh::vertex::Vertex as CsgVertex;
use csgrs::traits::CSG;
// Use nalgebra types re-exported through csgrs → parry3d to avoid version conflicts
use csgrs::float_types::parry3d::{bounding_volume::BoundingVolume, na::{Point3, Vector3}};

/// Serializable mesh data for CSG results (stored in snapshots for undo/redo).
#[derive(Debug, Clone, Serialize, Deserialize, Component)]
pub struct CsgMeshData {
    pub positions: Vec<[f32; 3]>,
    pub normals: Vec<[f32; 3]>,
    pub indices: Vec<u32>,
}

/// CSG operation type.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CsgOperation {
    Union,
    Subtract,
    Intersect,
}

/// Extract vertex data from a Bevy Mesh and convert to csgrs Mesh.
///
/// The mesh is transformed to world space using the provided Transform
/// so that CSG operations work correctly across different entity positions.
pub fn bevy_mesh_to_csg(
    mesh: &Mesh,
    transform: &Transform,
) -> Result<CsgMesh<()>, String> {
    // 1. Extract positions
    let positions = mesh.attribute(Mesh::ATTRIBUTE_POSITION)
        .ok_or("Mesh has no position attribute")?;
    let positions: Vec<[f32; 3]> = match positions {
        VertexAttributeValues::Float32x3(v) => v.clone(),
        _ => return Err("Unexpected position attribute format".into()),
    };

    // 2. Extract normals (generate if missing)
    let normals = mesh.attribute(Mesh::ATTRIBUTE_NORMAL);
    let normals: Vec<[f32; 3]> = match normals {
        Some(VertexAttributeValues::Float32x3(v)) => v.clone(),
        _ => {
            // Generate flat normals from faces if not present
            vec![[0.0, 1.0, 0.0]; positions.len()]
        }
    };

    // 3. Extract indices
    let indices = mesh.indices()
        .ok_or("Mesh has no indices")?;
    let indices: Vec<u32> = match indices {
        Indices::U32(v) => v.clone(),
        Indices::U16(v) => v.iter().map(|i| *i as u32).collect(),
    };

    // 4. Transform positions and normals to world space
    let world_matrix = transform.to_matrix();
    let normal_matrix = world_matrix.inverse().transpose();

    let world_positions: Vec<[f32; 3]> = positions.iter().map(|p| {
        let wp = world_matrix.transform_point3(Vec3::from(*p));
        [wp.x, wp.y, wp.z]
    }).collect();

    let world_normals: Vec<[f32; 3]> = normals.iter().map(|n| {
        let wn = normal_matrix.transform_vector3(Vec3::from(*n)).normalize_or_zero();
        [wn.x, wn.y, wn.z]
    }).collect();

    // 5. Build csgrs polygons from triangles
    if indices.len() % 3 != 0 {
        return Err("Index count is not a multiple of 3".into());
    }

    let mut polygons = Vec::with_capacity(indices.len() / 3);
    for tri in indices.chunks(3) {
        let i0 = tri[0] as usize;
        let i1 = tri[1] as usize;
        let i2 = tri[2] as usize;

        if i0 >= world_positions.len() || i1 >= world_positions.len() || i2 >= world_positions.len() {
            return Err("Index out of bounds".into());
        }

        let v0 = CsgVertex {
            pos: Point3::new(
                world_positions[i0][0],
                world_positions[i0][1],
                world_positions[i0][2],
            ),
            normal: Vector3::new(
                world_normals[i0][0],
                world_normals[i0][1],
                world_normals[i0][2],
            ),
        };
        let v1 = CsgVertex {
            pos: Point3::new(
                world_positions[i1][0],
                world_positions[i1][1],
                world_positions[i1][2],
            ),
            normal: Vector3::new(
                world_normals[i1][0],
                world_normals[i1][1],
                world_normals[i1][2],
            ),
        };
        let v2 = CsgVertex {
            pos: Point3::new(
                world_positions[i2][0],
                world_positions[i2][1],
                world_positions[i2][2],
            ),
            normal: Vector3::new(
                world_normals[i2][0],
                world_normals[i2][1],
                world_normals[i2][2],
            ),
        };

        polygons.push(CsgPolygon::new(vec![v0, v1, v2], None));
    }

    Ok(CsgMesh::from_polygons(&polygons, None))
}

/// Convert a csgrs Mesh result back to a Bevy Mesh.
///
/// Returns both the Bevy Mesh and the serializable CsgMeshData
/// (for snapshot storage in undo/redo).
pub fn csg_to_bevy_mesh(csg_mesh: &CsgMesh<()>) -> Result<(Mesh, CsgMeshData), String> {
    // Triangulate the result (csgrs can produce n-gons from BSP splitting)
    let triangulated = csg_mesh.triangulate();

    if triangulated.polygons.is_empty() {
        return Err("CSG operation produced empty mesh".into());
    }

    // Build vertex arrays and index buffer
    // csgrs triangulate() produces polygons with exactly 3 vertices each
    let mut positions: Vec<[f32; 3]> = Vec::new();
    let mut normals: Vec<[f32; 3]> = Vec::new();
    let mut indices: Vec<u32> = Vec::new();

    for polygon in &triangulated.polygons {
        if polygon.vertices.len() != 3 {
            // Skip non-triangle polygons (should not happen after triangulate())
            continue;
        }
        let base_idx = positions.len() as u32;
        for vertex in &polygon.vertices {
            positions.push([
                vertex.pos.x,
                vertex.pos.y,
                vertex.pos.z,
            ]);
            normals.push([
                vertex.normal.x,
                vertex.normal.y,
                vertex.normal.z,
            ]);
        }
        indices.push(base_idx);
        indices.push(base_idx + 1);
        indices.push(base_idx + 2);
    }

    if positions.is_empty() {
        return Err("CSG operation produced empty mesh after triangulation".into());
    }

    // Build Bevy Mesh
    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        bevy::asset::RenderAssetUsages::default(),
    );
    mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions.clone());
    mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals.clone());
    mesh.insert_indices(Indices::U32(indices.clone()));

    let mesh_data = CsgMeshData {
        positions,
        normals,
        indices,
    };

    Ok((mesh, mesh_data))
}

/// Rebuild a Bevy Mesh from stored CsgMeshData (for undo/redo snapshot restore).
pub fn rebuild_mesh_from_data(data: &CsgMeshData) -> Mesh {
    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        bevy::asset::RenderAssetUsages::default(),
    );
    mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, data.positions.clone());
    mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, data.normals.clone());
    mesh.insert_indices(Indices::U32(data.indices.clone()));
    mesh
}

/// Where one shape is, seen from another.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Place {
    /// Completely inside.
    Inside,
    /// Completely outside. That can be in the hole of a ring or in a valley.
    Outside,
    /// The surface of the other shape comes near, so only a cut can tell.
    Near,
}

/// How often the surface of `mesh` goes around `point`: 1 inside a closed shape and 0
/// outside. A surface with an edge, like a terrain, gives a part of that.
fn winding(mesh: &CsgMesh<()>, point: [f64; 3]) -> f64 {
    let mut angle = 0.0;
    for face in &mesh.polygons {
        let to = |vertex: &CsgVertex| {
            Vec3::new(vertex.pos.x, vertex.pos.y, vertex.pos.z).as_dvec3() - bevy::math::DVec3::from(point)
        };
        for i in 2..face.vertices.len() {
            let (a, b, c) = (to(&face.vertices[0]), to(&face.vertices[i - 1]), to(&face.vertices[i]));
            let (la, lb, lc) = (a.length(), b.length(), c.length());
            let below = la * lb * lc + a.dot(b) * lc + b.dot(c) * la + c.dot(a) * lb;
            angle += 2.0 * a.dot(b.cross(c)).atan2(below);
        }
    }
    angle / (4.0 * std::f64::consts::PI)
}

/// When no face of `other` comes near the box around `shape`, that whole box is on one
/// side of the surface of `other`, so one point of it tells which. Linear in the faces.
fn place(shape: &CsgMesh<()>, other: &CsgMesh<()>) -> Place {
    let around = shape.bounding_box();
    if !other.bounding_box().intersects(&around) {
        return Place::Outside;
    }
    if other.polygons.iter().any(|face| face.bounding_box().intersects(&around)) {
        return Place::Near;
    }
    let center = around.center();
    let inside = winding(other, [center.x.into(), center.y.into(), center.z.into()]) > 0.5;
    if inside { Place::Inside } else { Place::Outside }
}

/// The faces of `mesh` near `other`. Only they can be cut.
fn faces_near(mesh: &CsgMesh<()>, other: &CsgMesh<()>) -> Vec<CsgPolygon<()>> {
    let around = other.bounding_box();
    mesh.polygons.iter().filter(|face| face.bounding_box().intersects(&around)).cloned().collect()
}

/// The two shapes have more faces near each other than a cut can take.
#[derive(Debug, PartialEq, Eq)]
pub struct TooDetailed {
    pub faces: usize,
    pub limit: usize,
}

/// A cut blocks the tab, and its time grows with the square of the faces that meet.
/// Measured with the release settings in V8. Two balls that share almost everything:
/// 1,900 faces take 2.4 s to intersect, 3,700 take 14 s. Union and Subtract take 3 s for
/// 4,400, but two crossed terrains of 16,000 took 110 s.
const MAX_FACES_INTERSECT: usize = 4_000;
const MAX_FACES: usize = 8_000;

/// Perform a CSG boolean operation on two meshes.
///
/// csgrs is used only where the surfaces meet. Elsewhere it is slow, and wrong for
/// Subtract: it looks at the faces near the other shape, so it gives back a shape whole
/// that is deep inside the other one (#10635).
pub fn perform_csg(
    mesh_a: &CsgMesh<()>,
    mesh_b: &CsgMesh<()>,
    operation: CsgOperation,
) -> Result<CsgMesh<()>, TooDetailed> {
    if operation != CsgOperation::Union {
        let nothing = || CsgMesh::from_polygons(&[], None);
        let subtract = operation == CsgOperation::Subtract;
        match (place(mesh_a, mesh_b), place(mesh_b, mesh_a)) {
            (Place::Outside, _) | (_, Place::Outside) => return Ok(if subtract { mesh_a.clone() } else { nothing() }),
            (Place::Inside, _) => return Ok(if subtract { nothing() } else { mesh_a.clone() }),
            // B is a hollow in A.
            (_, Place::Inside) if subtract => {
                let faces: Vec<_> = mesh_a.polygons.iter().cloned().chain(mesh_b.inverse().polygons).collect();
                return Ok(CsgMesh::from_polygons(&faces, None));
            }
            (_, Place::Inside) => return Ok(mesh_b.clone()),
            (Place::Near, Place::Near) => {}
        }
    }

    let (near_a, near_b) = (faces_near(mesh_a, mesh_b), faces_near(mesh_b, mesh_a));
    let limit = if operation == CsgOperation::Intersect { MAX_FACES_INTERSECT } else { MAX_FACES };
    let faces = near_a.len() + near_b.len();
    if faces > limit {
        return Err(TooDetailed { faces, limit });
    }
    Ok(match operation {
        CsgOperation::Union => mesh_a.union(mesh_b),
        CsgOperation::Subtract => mesh_a.difference(mesh_b),
        // csgrs takes all faces here. Those that are not near cannot be in the result.
        CsgOperation::Intersect => {
            CsgMesh::from_polygons(&near_a, None).intersection(&CsgMesh::from_polygons(&near_b, None))
        }
    })
}
