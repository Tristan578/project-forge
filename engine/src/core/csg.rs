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
use csgrs::float_types::parry3d::na::{Point3, Vector3};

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
    let mut positions: Vec<[f32; 3]> = Vec::new();
    let mut normals: Vec<[f32; 3]> = Vec::new();
    let mut indices: Vec<u32> = Vec::new();

    // A piece of a cut triangle can have more corners, and is always convex, because only
    // planes cut it. So a fan from its first corner fills it. Not csgrs' own `triangulate()`:
    // it panics on some small pieces of four corners, which ends the engine (#10697).
    for polygon in &csg_mesh.polygons {
        let corners = &polygon.vertices;
        // A whole triangle keeps its own normals, so that round shapes stay round.
        let flat = (corners.len() > 3).then(|| polygon.plane.normal());
        for i in 2..corners.len() {
            let triangle = [&corners[0], &corners[i - 1], &corners[i]];
            let [a, b, c] = triangle.map(|corner| corner.pos);
            let face = (b - a).cross(&(c - a));
            if face.norm_squared() == 0.0 {
                continue; // Its corners lie on one line.
            }
            for corner in triangle {
                let normal = flat.unwrap_or(corner.normal).try_normalize(0.0).unwrap_or_else(|| face.normalize());
                indices.push(positions.len() as u32);
                positions.push([corner.pos.x, corner.pos.y, corner.pos.z]);
                normals.push([normal.x, normal.y, normal.z]);
            }
        }
    }

    if positions.is_empty() {
        return Err("CSG operation produced empty mesh".into());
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

/// Perform a CSG boolean operation on two meshes.
pub fn perform_csg(
    mesh_a: &CsgMesh<()>,
    mesh_b: &CsgMesh<()>,
    operation: CsgOperation,
) -> CsgMesh<()> {
    match operation {
        CsgOperation::Union => mesh_a.union(mesh_b),
        CsgOperation::Subtract => mesh_a.difference(mesh_b),
        CsgOperation::Intersect => mesh_a.intersection(mesh_b),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The shapes that the Add menu makes.
    fn shapes() -> [(&'static str, Mesh); 4] {
        [
            ("cube", Mesh::from(Cuboid::new(1.0, 1.0, 1.0))),
            ("ball", Sphere::new(0.5).mesh().uv(32, 18)),
            ("cylinder", Mesh::from(Cylinder::new(0.5, 1.0))),
            ("ring", Mesh::from(Torus::new(0.25, 0.5))),
        ]
    }

    /// Volume inside the triangles, by the divergence theorem.
    fn volume(data: &CsgMeshData) -> f64 {
        data.indices
            .chunks_exact(3)
            .map(|triangle| {
                let [a, b, c] = [0, 1, 2].map(|i| Vec3::from(data.positions[triangle[i] as usize]).as_dvec3());
                a.dot(b.cross(c)) / 6.0
            })
            .sum()
    }

    fn cut(a: &Mesh, b: &Mesh, at: Vec3, operation: CsgOperation) -> CsgMeshData {
        let a = bevy_mesh_to_csg(a, &Transform::IDENTITY).unwrap();
        let b = bevy_mesh_to_csg(b, &Transform::from_translation(at)).unwrap();
        csg_to_bevy_mesh(&perform_csg(&a, &b, operation)).unwrap().1
    }

    /// What a cut leaves and what it takes are the whole. A panic here would end the engine.
    fn check(a: &Mesh, b: &Mesh, at: Vec3) -> Result<(), String> {
        let whole = volume(&cut(a, a, Vec3::splat(5.0), CsgOperation::Subtract));
        let rest = volume(&cut(a, b, at, CsgOperation::Subtract));
        let common = volume(&cut(a, b, at, CsgOperation::Intersect));
        if (rest + common - whole).abs() > 0.05 * whole {
            return Err(format!("at {at}: {rest} left and {common} taken of {whole}"));
        }
        Ok(())
    }

    /// Ordinary cuts whose small pieces of four corners made `earcutr` panic (#10697). Each of
    /// these places was seen to end csgrs' own `triangulate()`.
    #[test]
    fn cuts_that_ended_the_engine_do_not_panic() {
        let [(_, cube), (_, ball), ..] = shapes();
        for (a, b, at) in [
            (&cube, &ball, [0.23, 0.32, 0.02]),
            (&cube, &ball, [0.32, 0.23, -0.11]),
            (&cube, &ball, [-0.04, -0.37, 0.02]),
            (&cube, &ball, [0.39, 0.02, 0.16]),
            (&ball, &cube, [0.4, -0.07, -0.32]),
            (&ball, &cube, [0.17, 0.38, 0.11]),
            (&ball, &ball, [-0.37, -0.23, -0.26]),
            (&ball, &ball, [-0.35, 0.1, -0.19]),
        ] {
            check(a, b, Vec3::from(at)).unwrap();
        }
    }

    /// Other places, always the same ones, with every shape of the menu. A cube and a cylinder
    /// only must not panic: csgrs itself cuts them wrong at some places (#10710).
    #[test]
    fn cuts_with_every_shape_of_the_menu_do_not_panic() {
        let shapes = shapes();
        let mut seed = 0x2545_f491_u32;
        let mut next = || {
            // xorshift32
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            seed as f32 / u32::MAX as f32 * 0.8 - 0.4
        };
        for (name_a, a) in &shapes[..2] {
            for (name_b, b) in &shapes {
                for _ in 0..3 {
                    let at = Vec3::new(next(), next(), next());
                    let result = check(a, b, at);
                    if (*name_a, *name_b) != ("cube", "cylinder") {
                        result.unwrap_or_else(|error| panic!("{name_a} and {name_b} {error}"));
                    }
                }
            }
        }
    }

    /// Pieces are flat, so they are lit like a flat face; whole triangles keep their round look.
    #[test]
    fn a_cut_keeps_the_round_look_of_what_it_leaves_whole() {
        let [(_, cube), (_, ball), ..] = shapes();
        let data = cut(&ball, &cube, Vec3::new(0.7, 0.0, 0.0), CsgOperation::Subtract);
        let round = data.positions.iter().zip(&data.normals)
            .filter(|(position, normal)| Vec3::from(**position).normalize().dot(Vec3::from(**normal)) > 0.9999)
            .count();
        assert!(round * 2 > data.positions.len(), "{round} of {}", data.positions.len());
        assert!(data.normals.iter().all(|normal| (Vec3::from(*normal).length() - 1.0).abs() < 1e-3));
    }
}
