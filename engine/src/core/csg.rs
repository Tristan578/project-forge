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

use super::cut_steps::Cut;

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

    // A shape far out of range, or with a broken number, would give a broken cut.
    if !world_positions.iter().flatten().all(|n| n.is_finite()) {
        return Err("A position is not a finite number".into());
    }

    // 5. Build csgrs polygons from triangles
    if indices.len() % 3 != 0 {
        return Err("Index count is not a multiple of 3".into());
    }

    // A mirror turns every face over. csgrs takes the side from the order of the corners,
    // so the shape would be inside out.
    let mirrored = world_matrix.determinant() < 0.0;

    let mut polygons = Vec::with_capacity(indices.len() / 3);
    for tri in indices.chunks(3) {
        let (second, third) = if mirrored { (2, 1) } else { (1, 2) };
        let i0 = tri[0] as usize;
        let i1 = tri[second] as usize;
        let i2 = tri[third] as usize;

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
        // A piece with three corners keeps their normals, so that round shapes stay round.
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

    let mesh_data = CsgMeshData {
        positions,
        normals,
        indices,
    };

    Ok((rebuild_mesh_from_data(&mesh_data), mesh_data))
}

/// Rebuild a Bevy Mesh from stored CsgMeshData (for undo/redo snapshot restore).
pub fn rebuild_mesh_from_data(data: &CsgMeshData) -> Mesh {
    let mut mesh = Mesh::new(
        PrimitiveTopology::TriangleList,
        bevy::asset::RenderAssetUsages::default(),
    );
    mesh.insert_attribute(Mesh::ATTRIBUTE_POSITION, data.positions.clone());
    mesh.insert_attribute(Mesh::ATTRIBUTE_NORMAL, data.normals.clone());
    // A cut has no texture coordinates of its own. Every other mesh has some, and one without
    // needs a shader of its own: Chrome on Windows took 8 to 11 seconds to make it, at the
    // first cut of each session, in which the tab did not answer (#10760).
    mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, vec![[0.0_f32; 2]; data.positions.len()]);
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
/// outside. A surface with an edge, like a terrain, gives a part of that, and less than 0
/// on its upper side: so do not take the size of it alone, or an object in a deep valley
/// is inside.
pub(super) fn winding(mesh: &CsgMesh<()>, point: [f64; 3]) -> f64 {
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

/// The faces of `mesh` near `other`, and the others. Only the first can be cut.
fn split_near(mesh: &CsgMesh<()>, other: &CsgMesh<()>) -> (Vec<CsgPolygon<()>>, Vec<CsgPolygon<()>>) {
    let around = other.bounding_box();
    mesh.polygons.iter().cloned().partition(|face| face.bounding_box().intersects(&around))
}

/// More than a cut can take in a few seconds.
#[derive(Debug, PartialEq, Eq)]
pub enum TooDetailed {
    /// The shapes have too many faces near each other.
    Faces { faces: usize, limit: usize },
    /// Too many of their faces cross.
    Crossings,
}

/// A cut takes a part of each frame until it is done (`core::slow_cut`), so the author waits at
/// least a third longer than the times here, which are for the work alone. They
/// depend on the shapes. The slowest in V8 were two finer balls: 9 s for Intersect at
/// 2,976 faces, but 25 s for Subtract and 18 s for Union at 3,940. The limit lets any two
/// shapes of the Add menu through: two rings have 3,072 faces and take 1 s.
const MAX_FACES: usize = 3_100;

/// Two sets of 160 thin crossed plates have only 2,560 faces, but 1,400,000 pairs that
/// meet, and took 120 s. 200,000 pairs take 1.5 s. Ordinary shapes have up to 12,000.
const MAX_PAIRS: usize = 200_000;

fn too_detailed(near_a: &[CsgPolygon<()>], near_b: &[CsgPolygon<()>]) -> Option<TooDetailed> {
    let faces = near_a.len() + near_b.len();
    if faces > MAX_FACES {
        return Some(TooDetailed::Faces { faces, limit: MAX_FACES });
    }
    let boxes: Vec<_> = near_b.iter().map(|face| face.bounding_box()).collect();
    let mut pairs = 0;
    for face in near_a {
        let around = face.bounding_box();
        pairs += boxes.iter().filter(|other| other.intersects(&around)).count();
        if pairs > MAX_PAIRS {
            return Some(TooDetailed::Crossings);
        }
    }
    None
}

/// From here on a cut can take a second or more in the browser, and the author is told
/// first (`core::slow_cut`). The work alone, measured with the real engine in Chrome: two balls
/// of the Add menu, 1,608 faces, take 0.6 to 0.9 s, and 1.6 to 4.3 s at five times the
/// size. Two rings, 2,900 faces, take 0.1 to 0.6 s.
const FACES_WORTH_A_MESSAGE: usize = 1_000;

/// Whether [`perform_csg`] would keep the author waiting. Linear in the faces.
pub fn takes_long(mesh_a: &CsgMesh<()>, mesh_b: &CsgMesh<()>, operation: CsgOperation) -> bool {
    let only_copies = operation != CsgOperation::Union
        && (place(mesh_a, mesh_b) != Place::Near || place(mesh_b, mesh_a) != Place::Near);
    if only_copies {
        return false;
    }
    let (near_a, near_b) = (split_near(mesh_a, mesh_b).0, split_near(mesh_b, mesh_a).0);
    near_a.len() + near_b.len() >= FACES_WORTH_A_MESSAGE && too_detailed(&near_a, &near_b).is_none()
}

/// Start a CSG boolean operation on two meshes. The caller does its steps.
///
/// The planes of csgrs are used only where the surfaces meet. Elsewhere it is slow, and wrong for
/// Subtract: it looks at the faces near the other shape, so it gives back a shape whole
/// that is deep inside the other one (#10635).
pub fn start_csg(
    mesh_a: &CsgMesh<()>,
    mesh_b: &CsgMesh<()>,
    operation: CsgOperation,
) -> Result<Cut, TooDetailed> {
    if operation != CsgOperation::Union {
        let nothing = || Cut::done(Vec::new());
        let whole = |mesh: &CsgMesh<()>| Cut::done(mesh.polygons.clone());
        let subtract = operation == CsgOperation::Subtract;
        match (place(mesh_a, mesh_b), place(mesh_b, mesh_a)) {
            (Place::Outside, _) | (_, Place::Outside) => return Ok(if subtract { whole(mesh_a) } else { nothing() }),
            (Place::Inside, _) => return Ok(if subtract { nothing() } else { whole(mesh_a) }),
            // B is a hollow in A.
            (_, Place::Inside) if subtract => {
                return Ok(Cut::done(mesh_a.polygons.iter().cloned().chain(mesh_b.inverse().polygons).collect()));
            }
            (_, Place::Inside) => return Ok(whole(mesh_b)),
            (Place::Near, Place::Near) => {}
        }
    }

    let ((near_a, mut far), (near_b, far_b)) = (split_near(mesh_a, mesh_b), split_near(mesh_b, mesh_a));
    if let Some(reason) = too_detailed(&near_a, &near_b) {
        return Err(reason);
    }
    // What is far from the other shape is in the result as it is, or not at all.
    match operation {
        CsgOperation::Union => far.extend(far_b),
        CsgOperation::Subtract => {}
        CsgOperation::Intersect => far.clear(),
    }
    Ok(Cut::new(operation, near_a, near_b, far))
}

/// The mesh of the faces that a cut leaves.
pub fn from_faces(faces: &[CsgPolygon<()>]) -> CsgMesh<()> {
    CsgMesh::from_polygons(faces, None)
}

/// [`start_csg`] with all of its steps. A detailed one takes seconds.
pub fn perform_csg(
    mesh_a: &CsgMesh<()>,
    mesh_b: &CsgMesh<()>,
    operation: CsgOperation,
) -> Result<CsgMesh<()>, TooDetailed> {
    let mut cut = start_csg(mesh_a, mesh_b, operation)?;
    while cut.step() {}
    Ok(from_faces(&cut.result()))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The closed shapes that the Add menu makes.
    fn shapes() -> [(&'static str, Mesh); 6] {
        [
            ("cube", Mesh::from(Cuboid::new(1.0, 1.0, 1.0))),
            ("ball", Sphere::new(0.5).mesh().uv(32, 18)),
            ("cylinder", Mesh::from(Cylinder::new(0.5, 1.0))),
            ("ring", Mesh::from(Torus::new(0.15, 0.5))),
            ("cone", Mesh::from(Cone { radius: 0.5, height: 1.0 })),
            ("capsule", Mesh::from(Capsule3d::new(0.25, 1.0))),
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
        csg_to_bevy_mesh(&perform_csg(&a, &b, operation).unwrap()).unwrap().1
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

    /// Other places, always the same ones, with every closed shape of the menu. A cube and a cylinder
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
                for _ in 0..2 {
                    let at = Vec3::new(next(), next(), next());
                    let result = check(a, b, at);
                    if (*name_a, *name_b) != ("cube", "cylinder") {
                        result.unwrap_or_else(|error| panic!("{name_a} and {name_b} {error}"));
                    }
                }
            }
        }
    }

    /// What is quick, or refused, needs no message that it can take long.
    #[test]
    fn only_a_cut_with_many_faces_takes_long() {
        use CsgOperation::{Intersect, Subtract, Union};
        let ball = |x: f32, size: f32, sectors| {
            bevy_mesh_to_csg(&Sphere::new(size).mesh().uv(sectors, sectors / 2), &Transform::from_xyz(x, 0.0, 0.0)).unwrap()
        };
        for (name, a, b, slow) in [
            ("few faces", ball(0.0, 1.0, 8), ball(0.5, 1.0, 8), false),
            ("many faces", ball(0.0, 1.0, 32), ball(0.1, 1.0, 32), true),
            ("too many faces", ball(0.0, 1.0, 80), ball(0.1, 1.0, 80), false),
            ("apart", ball(0.0, 1.0, 40), ball(9.0, 1.0, 40), false),
        ] {
            for operation in [Union, Subtract, Intersect] {
                assert_eq!(takes_long(&a, &b, operation), slow, "{name}, {operation:?}");
            }
        }
        let (small, large) = (ball(0.0, 1.0, 40), ball(0.0, 5.0, 40));
        assert!(!takes_long(&small, &large, Subtract) && !takes_long(&large, &small, Subtract), "one inside the other");
    }

    #[test]
    fn no_two_shapes_of_the_menu_are_too_detailed() {
        for (name_a, a) in &shapes() {
            for (name_b, b) in &shapes() {
                let a = bevy_mesh_to_csg(a, &Transform::IDENTITY).unwrap();
                let b = bevy_mesh_to_csg(b, &Transform::from_xyz(0.01, 0.02, 0.03)).unwrap();
                assert_eq!(too_detailed(&a.polygons, &b.polygons), None, "{name_a} and {name_b}");
            }
        }
    }

    #[test]
    fn a_cut_has_the_same_attributes_as_every_other_mesh() {
        let [(_, cube), (_, ball), ..] = shapes();
        let data = cut(&cube, &ball, Vec3::new(0.3, 0.2, 0.1), CsgOperation::Subtract);
        let mesh = rebuild_mesh_from_data(&data);
        let attributes = |mesh: &Mesh| mesh.attributes().map(|(attribute, _)| attribute.id).collect::<Vec<_>>();
        assert_eq!(attributes(&mesh), attributes(&cube));
        assert!(mesh.attributes().all(|(_, values)| values.len() == data.positions.len()));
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
