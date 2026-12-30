//! Procedural mesh generation: extrude, lathe, and combine operations.
//!
//! This module provides tools for generating meshes programmatically:
//! - Extrude: Create 3D geometry by extruding a 2D cross-section along a linear path
//! - Lathe: Create rotational geometry by revolving a 2D profile around Y-axis
//! - Combine: Merge multiple meshes into a single mesh

use bevy::prelude::*;
use bevy::mesh::{Indices, Mesh, PrimitiveTopology, VertexAttributeValues};
use serde::{Deserialize, Serialize};

/// Serializable mesh data for procedural results (stored in snapshots for undo/redo).
#[derive(Debug, Clone, Serialize, Deserialize, Component)]
#[serde(rename_all = "camelCase")]
pub struct ProceduralMeshData {
    pub positions: Vec<[f32; 3]>,
    pub normals: Vec<[f32; 3]>,
    pub uvs: Vec<[f32; 2]>,
    pub indices: Vec<u32>,
    pub operation: ProceduralOp,
}

/// Type of procedural operation that created this mesh.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProceduralOp {
    Extrude { shape: ExtrudeShape, length: f32, segments: u32 },
    Lathe { profile: Vec<[f32; 2]>, segments: u32 },
    Combine,
}

/// Cross-section shape for extrusion.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExtrudeShape {
    Circle { radius: f32, segments: u32 },
    Square { size: f32 },
    Hexagon { radius: f32 },
    Star { outer_radius: f32, inner_radius: f32, points: u32 },
}

/// Generate an extruded mesh from a 2D cross-section.
/// The cross-section is placed at Y=0 and extruded along the Y-axis for `length`.
pub fn generate_extrude_mesh(shape: &ExtrudeShape, length: f32, _segments: u32) -> Mesh {
    // Generate the cross-section vertices in 2D (XZ plane at Y=0)
    let cross_section = generate_cross_section(shape);
    let cs_len = cross_section.len();

    // Total vertex count: cross_section points at Y=0 and Y=length
    let vert_count = cs_len * 2;
    let mut positions: Vec<[f32; 3]> = Vec::with_capacity(vert_count);
    let mut normals: Vec<[f32; 3]> = Vec::with_capacity(vert_count);
    let mut uvs: Vec<[f32; 2]> = Vec::with_capacity(vert_count);

    // Compute perimeter for UV mapping
    let perimeter = compute_perimeter(&cross_section);

    // Bottom cap vertices (Y=0)
    let mut u_acc = 0.0;
    for (i, &[x, z]) in cross_section.iter().enumerate() {
        positions.push([x, 0.0, z]);
        normals.push([x, 0.0, z]); // Placeholder, will compute proper normals below

        // U coordinate wraps around the perimeter
        if i > 0 {
            let dx = cross_section[i][0] - cross_section[i - 1][0];
            let dz = cross_section[i][1] - cross_section[i - 1][1];
            u_acc += (dx * dx + dz * dz).sqrt();
        }
        let u = if perimeter > 0.0 { u_acc / perimeter } else { 0.0 };
        uvs.push([u, 0.0]);
    }

    // Top cap vertices (Y=length)
    u_acc = 0.0;
    for (i, &[x, z]) in cross_section.iter().enumerate() {
        positions.push([x, length, z]);
        normals.push([x, 0.0, z]); // Placeholder

        if i > 0 {
            let dx = cross_section[i][0] - cross_section[i - 1][0];
            let dz = cross_section[i][1] - cross_section[i - 1][1];
            u_acc += (dx * dx + dz * dz).sqrt();
        }
        let u = if perimeter > 0.0 { u_acc / perimeter } else { 0.0 };
        uvs.push([u, 1.0]);
    }

    // Compute proper outward normals for side faces.
    // Average the normals of the two adjacent edges at each vertex for smooth shading.
    for i in 0..cs_len {
        let prev_i = (i + cs_len - 1) % cs_len;
        let next_i = (i + 1) % cs_len;

        // Edge from prev vertex to current: outward normal via CW rotation (dz, -dx)
        let dx0 = cross_section[i][0] - cross_section[prev_i][0];
        let dz0 = cross_section[i][1] - cross_section[prev_i][1];
        let n0x = dz0;
        let n0z = -dx0;

        // Edge from current vertex to next: outward normal via CW rotation (dz, -dx)
        let dx1 = cross_section[next_i][0] - cross_section[i][0];
        let dz1 = cross_section[next_i][1] - cross_section[i][1];
        let n1x = dz1;
        let n1z = -dx1;

        // Average and normalize
        let nx = n0x + n1x;
        let nz = n0z + n1z;
        let len = (nx * nx + nz * nz).sqrt();
        let (nx, nz) = if len > 0.0 { (nx / len, nz / len) } else { (0.0, 1.0) };

        // Apply to both bottom and top vertices
        normals[i] = [nx, 0.0, nz];
        normals[cs_len + i] = [nx, 0.0, nz];
    }

    // Generate side face indices (quads split into two triangles)
    let mut indices: Vec<u32> = Vec::with_capacity(cs_len * 6);
    for i in 0..cs_len {
        let next_i = (i + 1) % cs_len;

        let bottom_curr = i as u32;
        let bottom_next = next_i as u32;
        let top_curr = (cs_len + i) as u32;
        let top_next = (cs_len + next_i) as u32;

        // First triangle: bottom_curr, top_curr, bottom_next
        indices.push(bottom_curr);
        indices.push(top_curr);
        indices.push(bottom_next);

        // Second triangle: bottom_next, top_curr, top_next
        indices.push(bottom_next);
        indices.push(top_curr);
        indices.push(top_next);
    }

    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        bevy::asset::RenderAssetUsages::default(),
    );
    mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
    mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
    mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uvs);
    mesh.insert_indices(Indices::U32(indices));
    mesh
}

/// Generate a 2D cross-section shape as a Vec of [x, z] coordinates.
fn generate_cross_section(shape: &ExtrudeShape) -> Vec<[f32; 2]> {
    match shape {
        ExtrudeShape::Circle { radius, segments } => {
            let mut points = Vec::with_capacity(*segments as usize);
            for i in 0..*segments {
                let angle = (i as f32) * std::f32::consts::TAU / (*segments as f32);
                let x = radius * angle.cos();
                let z = radius * angle.sin();
                points.push([x, z]);
            }
            points
        }
        ExtrudeShape::Square { size } => {
            let half = size / 2.0;
            vec![
                [-half, -half],
                [half, -half],
                [half, half],
                [-half, half],
            ]
        }
        ExtrudeShape::Hexagon { radius } => {
            let mut points = Vec::with_capacity(6);
            for i in 0..6 {
                let angle = (i as f32) * std::f32::consts::TAU / 6.0;
                let x = radius * angle.cos();
                let z = radius * angle.sin();
                points.push([x, z]);
            }
            points
        }
        ExtrudeShape::Star { outer_radius, inner_radius, points: point_count } => {
            let mut verts = Vec::with_capacity((point_count * 2) as usize);
            for i in 0..(point_count * 2) {
                let angle = (i as f32) * std::f32::consts::PI / (*point_count as f32);
                let r = if i % 2 == 0 { *outer_radius } else { *inner_radius };
                let x = r * angle.cos();
                let z = r * angle.sin();
                verts.push([x, z]);
            }
            verts
        }
    }
}

/// Compute the perimeter of a 2D cross-section.
fn compute_perimeter(cross_section: &[[f32; 2]]) -> f32 {
    let mut total = 0.0;
    for i in 0..cross_section.len() {
        let next_i = (i + 1) % cross_section.len();
        let dx = cross_section[next_i][0] - cross_section[i][0];
        let dz = cross_section[next_i][1] - cross_section[i][1];
        total += (dx * dx + dz * dz).sqrt();
    }
    total
}

/// Generate a lathed mesh by revolving a 2D profile around the Y-axis.
/// `profile` is a Vec of [radius, height] pairs defining the silhouette.
/// `segments` controls the number of subdivisions around the Y-axis (8-64).
/// The points can go up or down: the outside is the same. A flat profile has no outside,
/// and is a disc that looks down when its points go away from the axis, and else up.
/// A radius below 0 counts by its size, because the turn puts it on the other side.
pub fn generate_lathe_mesh(profile: &[[f32; 2]], segments: u32) -> Mesh {
    let profile_len = profile.len();
    if profile_len < 2 {
        // Degenerate case: return an empty mesh
        return Mesh::new(
            PrimitiveTopology::TriangleList,
            bevy::asset::RenderAssetUsages::default(),
        );
    }

    let profile: Vec<[f32; 2]> = profile.iter().map(|&[r, y]| [r.abs(), y]).collect();

    // What the profile encloses with the axis, times 3/pi. It is less than 0 when the
    // points go down on the outside, and the faces would then look to the axis.
    let enclosed: f32 = profile
        .windows(2)
        .map(|pair| {
            let ([r0, y0], [r1, y1]) = (pair[0], pair[1]);
            (r0 * r0 + r0 * r1 + r1 * r1) * (y1 - y0)
        })
        .sum();
    let downwards = enclosed < 0.0;
    let outside = if downwards { -1.0 } else { 1.0 };

    let vert_count = profile_len * segments as usize;
    let mut positions: Vec<[f32; 3]> = Vec::with_capacity(vert_count);
    let mut normals: Vec<[f32; 3]> = Vec::with_capacity(vert_count);
    let mut uvs: Vec<[f32; 2]> = Vec::with_capacity(vert_count);

    // Generate vertices by rotating the profile around Y-axis
    for seg in 0..segments {
        let angle = (seg as f32) * std::f32::consts::TAU / (segments as f32);
        let cos_a = angle.cos();
        let sin_a = angle.sin();
        let u = (seg as f32) / (segments as f32);

        for (i, &[r, y]) in profile.iter().enumerate() {
            let x = r * cos_a;
            let z = r * sin_a;
            positions.push([x, y, z]);

            // Normal computation: approximate from profile tangent
            let (dx_profile, dy_profile) = if i == 0 {
                // First point: use forward difference
                let r1 = profile[1][0];
                let y1 = profile[1][1];
                (r1 - r, y1 - y)
            } else if i == profile_len - 1 {
                // Last point: use backward difference
                let r0 = profile[i - 1][0];
                let y0 = profile[i - 1][1];
                (r - r0, y - y0)
            } else {
                // Middle points: use central difference
                let r0 = profile[i - 1][0];
                let y0 = profile[i - 1][1];
                let r1 = profile[i + 1][0];
                let y1 = profile[i + 1][1];
                ((r1 - r0) * 0.5, (y1 - y0) * 0.5)
            };

            // Tangent in profile space is (dx_profile, dy_profile)
            // Normal is perpendicular, on the side that the faces below look to:
            // (dy_profile, -dx_profile) rotated to 3D
            let nx = outside * dy_profile * cos_a;
            let ny = outside * -dx_profile;
            let nz = outside * dy_profile * sin_a;
            let len = (nx * nx + ny * ny + nz * nz).sqrt();
            let (nx, ny, nz) = if len > 0.0 {
                (nx / len, ny / len, nz / len)
            } else {
                (cos_a, 0.0, sin_a) // Fallback to radial
            };
            normals.push([nx, ny, nz]);

            let v = (i as f32) / ((profile_len - 1) as f32);
            uvs.push([u, v]);
        }
    }

    // Generate triangle indices
    let quad_count = (segments as usize) * (profile_len - 1);
    let mut indices: Vec<u32> = Vec::with_capacity(quad_count * 6);

    for seg in 0..segments as usize {
        let next_seg = (seg + 1) % (segments as usize);
        for i in 0..(profile_len - 1) {
            let tl = (seg * profile_len + i) as u32;
            let tr = (next_seg * profile_len + i) as u32;
            let bl = (seg * profile_len + i + 1) as u32;
            let br = (next_seg * profile_len + i + 1) as u32;

            if downwards {
                indices.extend([tl, tr, bl, tr, br, bl]);
            } else {
                indices.extend([tl, bl, tr, tr, bl, br]);
            }
        }
    }

    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        bevy::asset::RenderAssetUsages::default(),
    );
    mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, positions);
    mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, normals);
    mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, uvs);
    mesh.insert_indices(Indices::U32(indices));
    mesh
}

/// Positions, normals and indices of a mesh, or `None` when it has no shape to
/// give. An object without one must not be used up by a merge (#10607).
pub fn mesh_geometry(mesh: &Mesh) -> Option<(Vec<[f32; 3]>, Vec<[f32; 3]>, Vec<u32>)> {
    let read = |attribute| match mesh.attribute(attribute) {
        Some(VertexAttributeValues::Float32x3(v)) => v.clone(),
        _ => vec![],
    };
    let positions = read(Mesh::ATTRIBUTE_POSITION);
    let indices: Vec<u32> = match mesh.indices() {
        Some(indices) => indices.iter().map(|i| i as u32).collect(),
        None => (0..positions.len() as u32).collect(),
    };
    (!positions.is_empty() && !indices.is_empty()).then(|| (positions, read(Mesh::ATTRIBUTE_NORMAL), indices))
}

/// Combine multiple meshes into a single mesh.
/// Each mesh is provided as (positions, normals, indices, pose in the world).
/// The positions and normals are transformed to world space before merging.
pub fn combine_meshes_data(
    meshes: Vec<(Vec<[f32; 3]>, Vec<[f32; 3]>, Vec<u32>, GlobalTransform)>,
) -> (Vec<[f32; 3]>, Vec<[f32; 3]>, Vec<u32>) {
    let mut combined_positions: Vec<[f32; 3]> = Vec::new();
    let mut combined_normals: Vec<[f32; 3]> = Vec::new();
    let mut combined_indices: Vec<u32> = Vec::new();

    for (positions, normals, indices, pose) in meshes {
        let base_idx = combined_positions.len() as u32;
        let world_matrix = pose.to_matrix();
        let normal_matrix = world_matrix.inverse().transpose();

        // Transform positions to world space
        for pos in positions {
            let wp = world_matrix.transform_point3(Vec3::from(pos));
            combined_positions.push([wp.x, wp.y, wp.z]);
        }

        // Transform normals to world space
        for norm in normals {
            let wn = normal_matrix.transform_vector3(Vec3::from(norm)).normalize_or_zero();
            combined_normals.push([wn.x, wn.y, wn.z]);
        }

        // Offset indices by the base index. A mirror turns every face over, so the order
        // of its corners is turned back.
        let mirrored = world_matrix.determinant() < 0.0;
        for triangle in indices.chunks(3) {
            match *triangle {
                [a, b, c] if mirrored => combined_indices.extend([a, c, b].map(|i| base_idx + i)),
                _ => combined_indices.extend(triangle.iter().map(|i| base_idx + i)),
            }
        }
    }

    (combined_positions, combined_normals, combined_indices)
}

/// Rebuild a Bevy Mesh from stored ProceduralMeshData (for undo/redo/save-load).
pub fn rebuild_procedural_mesh(data: &ProceduralMeshData) -> Mesh {
    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        bevy::asset::RenderAssetUsages::default(),
    );
    mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, data.positions.clone());
    mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, data.normals.clone());
    mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, data.uvs.clone());
    mesh.insert_indices(Indices::U32(data.indices.clone()));
    mesh
}

#[cfg(test)]
mod mesh_geometry_tests {
    use super::*;

    fn empty() -> Mesh {
        Mesh::new(PrimitiveTopology::TriangleList, bevy::asset::RenderAssetUsages::default())
    }

    #[test]
    fn a_mesh_without_a_shape_gives_nothing() {
        assert!(mesh_geometry(&empty()).is_none());
        let points: Vec<[f32; 3]> = vec![];
        assert!(mesh_geometry(&empty().with_inserted_attribute(Mesh::ATTRIBUTE_POSITION, points)).is_none());
    }

    #[test]
    fn a_shape_is_read_whole_with_and_without_indices() {
        let cube = Mesh::from(Cuboid::new(1.0, 1.0, 1.0));
        let (positions, normals, indices) = mesh_geometry(&cube).unwrap();
        assert_eq!((positions.len(), normals.len(), indices.len()), (24, 24, 36));

        let triangle = empty().with_inserted_attribute(Mesh::ATTRIBUTE_POSITION, vec![[0.0; 3], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]]);
        assert_eq!(mesh_geometry(&triangle).unwrap().2, [0, 1, 2]);
    }
}

/// The side of a face follows from the order of its corners. Only that side is drawn, and a
/// cut takes it as the outside. The normals say how it is lit, so they must agree with it.
#[cfg(test)]
mod outside_tests {
    use super::*;
    use crate::core::csg::{bevy_mesh_to_csg, csg_to_bevy_mesh, perform_csg, CsgOperation};

    type Shape = (Vec<[f32; 3]>, Vec<[f32; 3]>, Vec<u32>);

    /// What the faces enclose: less than 0 when they are inside out.
    fn volume((positions, _, indices): &Shape) -> f32 {
        let at = |i: u32| Vec3::from(positions[i as usize]);
        indices.chunks_exact(3).map(|t| at(t[0]).dot(at(t[1]).cross(at(t[2]))) / 6.0).sum()
    }

    fn check_light(name: &str, (positions, normals, indices): &Shape) {
        assert_eq!(positions.len(), normals.len());
        for t in indices.chunks_exact(3) {
            let [a, b, c] = [t[0], t[1], t[2]].map(|i| Vec3::from(positions[i as usize]));
            let face = (b - a).cross(c - a);
            if face.length() < 1e-6 {
                continue; // A quad that ends in a tip has one triangle without a size.
            }
            let light: Vec3 = t.iter().map(|&i| Vec3::from(normals[i as usize])).sum();
            assert!(face.dot(light) > 0.0, "{name}: the face at {a} is lit from behind");
        }
    }

    #[test]
    fn a_lathe_is_right_side_out_in_both_orders_of_its_profile() {
        let profiles: [(&str, &[[f32; 2]], f32); 4] = [
            // Closed from tip to tip: r = 1, height 1, and flat ends. A polygon of 64 sides.
            ("drum", &[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]], 3.1365),
            ("two cones", &[[0.0, 0.0], [1.0, 1.0], [0.0, 2.0]], 2.0 * 3.1365 / 3.0),
            // A ring with a square section from 1 to 2.
            ("ring", &[[1.0, 0.0], [2.0, 0.0], [2.0, 1.0], [1.0, 1.0], [1.0, 0.0]], 3.0 * 3.1365),
            // Below the ground, where heights are negative.
            ("low drum", &[[0.0, -3.0], [1.0, -3.0], [1.0, -2.0], [0.0, -2.0]], 3.1365),
        ];
        for (name, profile, wanted) in profiles {
            for turned in [false, true] {
                let mut profile = profile.to_vec();
                if turned {
                    profile.reverse();
                }
                let shape = mesh_geometry(&generate_lathe_mesh(&profile, 64)).unwrap();
                let got = volume(&shape);
                assert!((got - wanted).abs() < 0.01 * wanted, "{name}, turned: {turned}: {got}, not {wanted}");
                check_light(&format!("{name}, turned: {turned}"), &shape);
            }
        }
    }

    /// The profile of the Add menu is open at the bottom.
    #[test]
    fn an_open_lathe_is_lit_on_the_side_that_is_drawn() {
        let mut profile = vec![[0.5, 0.0], [0.3, 0.5], [0.4, 1.0], [0.0, 1.2]];
        for _ in 0..2 {
            let shape = mesh_geometry(&generate_lathe_mesh(&profile, 32)).unwrap();
            check_light(&format!("{profile:?}"), &shape);
            // The first face of the wall looks away from the axis.
            let [a, b, c] = [0, 1, 2].map(|i| Vec3::from(shape.0[shape.2[i] as usize]));
            let out = (b - a).cross(c - a);
            assert!(out.x * a.x + out.z * a.z > 0.0, "{profile:?} is inside out");
            profile.pop(); // Without the tip, and from top to bottom.
            profile.reverse();
        }
    }

    #[test]
    fn a_flat_lathe_and_a_radius_below_zero_are_lit_on_the_side_that_is_drawn() {
        let below = generate_lathe_mesh(&[[0.0, 0.0], [-1.0, 0.0], [-1.0, 1.0], [0.0, 1.0]], 64);
        let shape = mesh_geometry(&below).unwrap();
        check_light("radius below 0", &shape);
        assert!((volume(&shape) - 3.1365).abs() < 0.03);
        for (profile, up) in [([[0.0, 0.0], [1.0, 0.0]], false), ([[1.0, 0.0], [0.0, 0.0]], true)] {
            let shape = mesh_geometry(&generate_lathe_mesh(&profile, 16)).unwrap();
            check_light("disc", &shape);
            assert_eq!(shape.1[0][1] > 0.0, up, "{profile:?}");
        }
    }

    #[test]
    fn a_merge_turns_the_faces_of_mirrored_sources_back() {
        let source = |scale: Vec3, x: f32| {
            let (positions, normals, indices) = mesh_geometry(&Mesh::from(Cuboid::from_length(1.0))).unwrap();
            (positions, normals, indices, Transform::from_xyz(x, 0.0, 0.0).with_scale(scale).into())
        };
        for mirrored in [Vec3::new(-1.0, 1.0, 1.0), Vec3::new(1.0, -2.0, 1.0), Vec3::splat(-1.0)] {
            let merged = combine_meshes_data(vec![source(Vec3::ONE, 0.0), source(mirrored, 5.0)]);
            let wanted = 1.0 + mirrored.x.abs() * mirrored.y.abs() * mirrored.z.abs();
            assert!((volume(&merged) - wanted).abs() < 1e-3, "{mirrored}: {}, not {wanted}", volume(&merged));
            check_light(&format!("{mirrored}"), &merged);
        }
        // Mirrored twice is not mirrored.
        let merged = combine_meshes_data(vec![source(Vec3::new(-1.0, -1.0, 1.0), 0.0)]);
        assert!((volume(&merged) - 1.0).abs() < 1e-3);
    }

    /// The author merges, and cuts the result later.
    #[test]
    fn a_merge_with_a_mirrored_source_can_be_cut() {
        let (positions, normals, indices) = mesh_geometry(&Mesh::from(Cuboid::from_length(1.0))).unwrap();
        let mirror = Transform::from_scale(Vec3::new(-1.0, 1.0, 1.0));
        let (positions, normals, indices) = combine_meshes_data(vec![(positions, normals, indices, mirror.into())]);
        let uvs = vec![[0.0; 2]; positions.len()];
        let merged = rebuild_procedural_mesh(&ProceduralMeshData { positions, normals, uvs, indices, operation: ProceduralOp::Combine });
        let merged = bevy_mesh_to_csg(&merged, Transform::IDENTITY).unwrap();
        let knife = bevy_mesh_to_csg(&Mesh::from(Cuboid::from_length(1.0)), Transform::from_xyz(0.5, 0.0, 0.0)).unwrap();
        let (_, left) = csg_to_bevy_mesh(&perform_csg(&merged, &knife, CsgOperation::Subtract).unwrap()).unwrap();
        let left = volume(&(left.positions, left.normals, left.indices));
        assert!((left - 0.5).abs() < 1e-3, "{left} is left of half a cube");
    }
}
