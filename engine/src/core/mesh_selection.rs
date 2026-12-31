//! The vertices, edges and faces of a mesh that is being edited, with the numbers that an
//! author picks them by (#10995).
//!
//! A mesh holds a corner once for every side that meets there: a cube has 24 vertices.
//! Here they count as the 8 that an author sees, so that one click takes the whole corner,
//! and moving it does not tear the cube open. A face is a triangle.
//!
//! The systems are in the wasm32-only bridge. What they decide is here, for native tests.

use std::collections::HashMap;

use bevy::mesh::{PrimitiveTopology, VertexAttributeValues};
use bevy::prelude::*;

use super::edit_mode::{EditModeData, SelectionMode};

const SELECTED: Color = Color::srgb(1.0, 0.55, 0.0);

/// Vertices closer together than this part of the size of the mesh are one corner. The two
/// ends of a sphere's seam differ by a rounding error.
const SAME_PLACE: f32 = 1e-5;

pub struct MeshElements {
    /// Where each vertex is, in the space of the object.
    points: Vec<Vec3>,
    /// The vertex that each vertex of the mesh belongs to.
    vertex_of: Vec<u32>,
    edges: Vec<[u32; 2]>,
    faces: Vec<[u32; 3]>,
}

impl MeshElements {
    /// None when the mesh is not made of triangles.
    pub fn of(mesh: &Mesh) -> Option<Self> {
        let Some(VertexAttributeValues::Float32x3(positions)) = mesh.attribute(Mesh::ATTRIBUTE_POSITION) else {
            return None;
        };
        if mesh.primitive_topology() != PrimitiveTopology::TriangleList {
            return None;
        }
        let size = positions.iter().flatten().fold(0.0_f32, |size, value| size.max(value.abs()));
        let grid = 1.0 / (size * SAME_PLACE).max(f32::MIN_POSITIVE);

        let mut points = Vec::new();
        let mut seen = HashMap::new();
        let vertex_of: Vec<u32> = positions
            .iter()
            .map(|&position| {
                *seen.entry(position.map(|value| (value * grid).round() as i32)).or_insert_with(|| {
                    points.push(Vec3::from(position));
                    points.len() as u32 - 1
                })
            })
            .collect();

        let corners: Vec<u32> = match mesh.indices() {
            Some(indices) => indices.iter().filter_map(|index| vertex_of.get(index).copied()).collect(),
            None => vertex_of.clone(),
        };
        let faces: Vec<[u32; 3]> = corners.chunks_exact(3).map(|face| [face[0], face[1], face[2]]).collect();

        let mut edges = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for [a, b] in faces.iter().flat_map(sides) {
            if a != b && seen.insert((a.min(b), a.max(b))) {
                edges.push([a, b]);
            }
        }
        Some(Self { points, vertex_of, edges, faces })
    }

    pub fn count(&self, mode: SelectionMode) -> usize {
        match mode {
            SelectionMode::Vertex => self.points.len(),
            SelectionMode::Edge => self.edges.len(),
            SelectionMode::Face => self.faces.len(),
        }
    }

    /// The numbers in order and each once, or why one of them cannot be.
    fn check(&self, mode: SelectionMode, indices: &[u32]) -> Result<Vec<u32>, String> {
        let (one, many) = match mode {
            SelectionMode::Vertex => ("vertex", "vertices"),
            SelectionMode::Edge => ("edge", "edges"),
            SelectionMode::Face => ("face", "faces"),
        };
        let count = self.count(mode);
        if let Some(wrong) = indices.iter().find(|&&index| index as usize >= count) {
            return Err(match count {
                0 => format!("This mesh has no {many}."),
                _ => format!("This mesh has no {one} {wrong}. Its {many} have the numbers 0 to {}.", count - 1),
            });
        }
        let mut indices = indices.to_vec();
        indices.sort_unstable();
        indices.dedup();
        Ok(indices)
    }

    /// The vertices at the ends or corners of an element.
    fn corners(&self, mode: SelectionMode, index: u32) -> Vec<u32> {
        let index = index as usize;
        match mode {
            SelectionMode::Vertex => vec![index as u32],
            SelectionMode::Edge => self.edges[index].to_vec(),
            SelectionMode::Face => self.faces[index].to_vec(),
        }
    }

    /// The element at a point on the surface: the face, or the side or corner of that face
    /// which is nearest. Measured in the world, where the author sees the distances.
    fn at(&self, mode: SelectionMode, transform: &GlobalTransform, point: Vec3) -> Option<u32> {
        let world: Vec<Vec3> = self.points.iter().map(|&place| transform.transform_point(place)).collect();
        let place = |vertex: u32| world[vertex as usize];
        // The triangles from a point to the sides of a face are together larger than the
        // face, unless the point is on it.
        let distance = |face: &[u32; 3]| {
            let [a, b, c] = face.map(place);
            let area = (b - a).cross(c - a).length();
            let around: f32 = sides(face).iter().map(|&[a, b]| (place(a) - point).cross(place(b) - point).length()).sum();
            if area > 0.0 { (around - area) / (a.distance(b) + b.distance(c) + c.distance(a)) } else { f32::INFINITY }
        };
        let (index, face) = self.faces.iter().enumerate().min_by(|(_, a), (_, b)| distance(a).total_cmp(&distance(b)))?;
        match mode {
            SelectionMode::Face => Some(index as u32),
            SelectionMode::Vertex => {
                face.iter().copied().min_by(|&a, &b| place(a).distance(point).total_cmp(&place(b).distance(point)))
            }
            SelectionMode::Edge => {
                let distance = |&[a, b]: &[u32; 2]| Segment3d::new(place(a), place(b)).closest_point(point).distance(point);
                let nearest = sides(face).into_iter().min_by(|a, b| distance(a).total_cmp(&distance(b)))?;
                self.edges.iter().position(|&[a, b]| nearest == [a, b] || nearest == [b, a]).map(|index| index as u32)
            }
        }
    }
}

/// What is selected after a click on this point of the mesh. With `toggle` the element is
/// added, or taken out when it was selected.
pub fn click(edit: &EditModeData, mesh: &Mesh, transform: &GlobalTransform, point: Vec3, toggle: bool) -> Option<Vec<u32>> {
    let clicked = MeshElements::of(mesh)?.at(edit.selection_mode, transform, point)?;
    if !toggle {
        return Some(vec![clicked]);
    }
    let mut selected = edit.selected_indices.clone();
    match selected.iter().position(|&index| index == clicked) {
        Some(at) => drop(selected.remove(at)),
        None => selected.push(clicked),
    }
    Some(selected)
}

/// The lines that show what is selected, in the space of the object: the sides of faces, the
/// edges, and a cross at each vertex.
fn outline(edit: &EditModeData, mesh: &Mesh) -> Vec<[Vec3; 2]> {
    let Some(elements) = MeshElements::of(mesh) else { return Vec::new() };
    let arm = elements.points.iter().fold(0.0_f32, |size, place| size.max(place.abs().max_element())) * 0.05;
    let place = |vertex: u32| elements.points[vertex as usize];
    edit.selected_indices
        .iter()
        .flat_map(|&index| match edit.selection_mode {
            SelectionMode::Vertex => Vec3::AXES.map(|axis| [place(index) - axis * arm, place(index) + axis * arm]).to_vec(),
            SelectionMode::Edge => vec![elements.edges[index as usize].map(place)],
            SelectionMode::Face => sides(&elements.faces[index as usize]).map(|side| side.map(place)).to_vec(),
        })
        .collect()
}

/// Show in the viewport what is selected. The lines belong to the object, so they move with it.
pub fn show_selection(
    mut commands: Commands,
    mut lines: ResMut<Assets<GizmoAsset>>,
    meshes: Res<Assets<Mesh>>,
    changed: Query<(Entity, &EditModeData, &Mesh3d), Changed<EditModeData>>,
) {
    for (entity, edit, mesh) in &changed {
        let mut asset = GizmoAsset::default();
        let outline = meshes.get(&mesh.0).map(|mesh| outline(edit, mesh)).unwrap_or_default();
        if outline.is_empty() {
            commands.entity(entity).try_remove::<Gizmo>();
            continue;
        }
        for [from, to] in outline {
            asset.line(from, to, SELECTED);
        }
        commands.entity(entity).try_insert(Gizmo {
            handle: lines.add(asset),
            line_config: GizmoLineConfig { width: 4.0, ..default() },
            // A little nearer to the camera than the surface that the lines lie on.
            depth_bias: -0.002,
        });
    }
}

fn sides(&[a, b, c]: &[u32; 3]) -> [[u32; 2]; 3] {
    [[a, b], [b, c], [c, a]]
}

pub fn editable(mesh: Option<&Mesh>) -> Result<MeshElements, String> {
    mesh.and_then(MeshElements::of).ok_or_else(|| "This object has no mesh of its own that can be edited.".to_string())
}

fn elements(edit: Option<&EditModeData>, mesh: Option<&Mesh>) -> Result<(SelectionMode, MeshElements), String> {
    let Some(edit) = edit.filter(|edit| edit.active) else {
        return Err("This object is not being edited, so nothing in it can be selected.".to_string());
    };
    Ok((edit.selection_mode, editable(mesh)?))
}

/// Select these vertices, edges or faces, whichever the mode says. When one of them does
/// not exist the selection stays as it was.
pub fn select(edit: Option<&mut EditModeData>, mesh: Option<&Mesh>, indices: &[u32]) -> Result<(), String> {
    let (mode, elements) = elements(edit.as_deref(), mesh)?;
    let indices = elements.check(mode, indices)?;
    if let Some(edit) = edit {
        edit.selected_indices = indices;
    }
    Ok(())
}

/// Every vertex of the mesh that has to move when these elements move.
pub fn mesh_vertices(edit: Option<&EditModeData>, mesh: Option<&Mesh>, indices: &[u32]) -> Result<Vec<u32>, String> {
    let (mode, elements) = elements(edit, mesh)?;
    let moved: std::collections::HashSet<u32> =
        elements.check(mode, indices)?.into_iter().flat_map(|index| elements.corners(mode, index)).collect();
    Ok((0..elements.vertex_of.len() as u32).filter(|&i| moved.contains(&elements.vertex_of[i as usize])).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cube() -> Mesh {
        Mesh::from(Cuboid::new(1.0, 1.0, 1.0))
    }

    fn editing(mode: SelectionMode, selected: &[u32]) -> EditModeData {
        EditModeData { active: true, selection_mode: mode, selected_indices: selected.to_vec(), ..default() }
    }

    fn counts(mesh: impl Into<Mesh>) -> [usize; 3] {
        let elements = MeshElements::of(&mesh.into()).unwrap();
        [SelectionMode::Vertex, SelectionMode::Edge, SelectionMode::Face].map(|mode| elements.count(mode))
    }

    fn position(mesh: &Mesh, vertex: u32) -> Vec3 {
        let Some(VertexAttributeValues::Float32x3(positions)) = mesh.attribute(Mesh::ATTRIBUTE_POSITION) else { panic!() };
        positions[vertex as usize].into()
    }

    #[test]
    fn a_cube_has_the_corners_that_one_sees() {
        // Twelve edges and a diagonal on each of the six sides.
        assert_eq!(counts(Cuboid::new(1.0, 1.0, 1.0)), [8, 18, 12]);
        assert_eq!(counts(cube().with_duplicated_vertices()), [8, 18, 12]);
        // On a closed surface without holes, vertices + faces = edges + 2. A sphere is closed
        // at its seam and its poles too, at any size.
        for radius in [0.001, 0.5, 4000.0] {
            let [vertices, edges, faces] = counts(Sphere::new(radius).mesh().uv(32, 18));
            assert_eq!(vertices + faces, edges + 2, "radius {radius}");
        }
    }

    #[test]
    fn a_number_outside_the_mesh_is_refused_and_the_selection_stays() {
        for (mode, wrong, message) in [
            (SelectionMode::Vertex, 8, "This mesh has no vertex 8. Its vertices have the numbers 0 to 7."),
            (SelectionMode::Edge, 18, "This mesh has no edge 18. Its edges have the numbers 0 to 17."),
            (SelectionMode::Face, u32::MAX, "This mesh has no face 4294967295. Its faces have the numbers 0 to 11."),
        ] {
            let mut edit = editing(mode, &[3]);
            assert_eq!(select(Some(&mut edit), Some(&cube()), &[0, wrong]), Err(message.to_string()));
            assert_eq!(edit.selected_indices, [3]);

            assert_eq!(select(Some(&mut edit), Some(&cube()), &[wrong - 1, 0, 0].map(|i| i.min(7))), Ok(()));
            assert_eq!(edit.selected_indices, [0, 7], "in order, and each once");
        }
    }

    #[test]
    fn an_object_that_is_not_being_edited_or_has_no_mesh_is_refused() {
        assert!(select(None, Some(&cube()), &[0]).unwrap_err().contains("not being edited"));
        let mut closed = EditModeData { active: false, ..editing(SelectionMode::Face, &[]) };
        assert!(select(Some(&mut closed), Some(&cube()), &[0]).unwrap_err().contains("not being edited"));
        let mut edit = editing(SelectionMode::Face, &[]);
        assert!(select(Some(&mut edit), None, &[0]).unwrap_err().contains("no mesh"));
        let lines = Mesh::new(PrimitiveTopology::LineList, default()).with_inserted_attribute(Mesh::ATTRIBUTE_POSITION, vec![[0.0_f32; 3]; 2]);
        assert!(select(Some(&mut edit), Some(&lines), &[]).unwrap_err().contains("no mesh"));
    }

    /// The tools move vertices of the mesh. A cube has three at each corner, and moving only
    /// one of them opens it.
    #[test]
    fn moving_an_element_moves_every_vertex_at_its_corners() {
        for (mode, corners) in [(SelectionMode::Vertex, 1), (SelectionMode::Edge, 2), (SelectionMode::Face, 3)] {
            let mesh = cube();
            let moved = mesh_vertices(Some(&editing(mode, &[])), Some(&mesh), &[5]).unwrap();
            assert_eq!(moved.len(), corners * 3, "{mode:?}");
            let stays = (0..24).filter(|vertex| !moved.contains(vertex));
            for still in stays {
                assert!(moved.iter().all(|&vertex| position(&mesh, vertex) != position(&mesh, still)));
            }
        }
        // Face 5 is the sixth triangle of the mesh itself.
        let mesh = cube();
        let moved = mesh_vertices(Some(&editing(SelectionMode::Face, &[])), Some(&mesh), &[5]).unwrap();
        for index in mesh.indices().unwrap().iter().skip(15).take(3) {
            assert!(moved.contains(&(index as u32)));
        }
        assert!(mesh_vertices(Some(&editing(SelectionMode::Face, &[])), Some(&mesh), &[12]).is_err());
    }

    /// Clicks on an object that stands somewhere, turned and stretched. The ray that Bevy's
    /// picking casts says which triangle was hit, so it checks the answers.
    #[test]
    fn a_click_selects_what_is_under_the_pointer() {
        use bevy::picking::mesh_picking::ray_cast::{ray_mesh_intersection, Backfaces};

        let mesh = cube();
        let elements = MeshElements::of(&mesh).unwrap();
        let transform = GlobalTransform::from(
            Transform::from_xyz(3.0, 1.0, -2.0).with_rotation(Quat::from_rotation_y(0.7)).with_scale(Vec3::new(2.0, 1.0, 0.5)),
        );
        let positions = mesh.attribute(Mesh::ATTRIBUTE_POSITION).unwrap().as_float3().unwrap();
        let triangles: Vec<u32> = mesh.indices().unwrap().iter().map(|index| index as u32).collect();
        let mut found = [const { std::collections::BTreeSet::new() }; 3];
        for (x, y) in (0..60).flat_map(|x| (0..60).map(move |y| (x, y))) {
            // From all around the object to a point inside it.
            let (turn, tilt) = (x as f32 / 60.0 * std::f32::consts::TAU + 0.01, y as f32 / 30.0 - 0.99);
            let target = transform.transform_point(Vec3::new((x as f32).sin() * 0.45, (y as f32).sin() * 0.45, (x as f32 + y as f32).cos() * 0.45));
            let from = target + Vec3::new(turn.cos(), tilt, turn.sin()) * 10.0;
            let ray = Ray3d::new(from, Dir3::new(target - from).unwrap());
            let hit = ray_mesh_intersection(ray, &transform.affine(), positions, None, Some(&triangles), None, Backfaces::Cull).unwrap();
            let [vertex, edge, face] = [SelectionMode::Vertex, SelectionMode::Edge, SelectionMode::Face]
                .map(|mode| click(&editing(mode, &[]), &mesh, &transform, hit.point, false).unwrap()[0]);

            assert_eq!(Some(face as usize), hit.triangle_index);
            let place = |vertex: u32| transform.transform_point(elements.points[vertex as usize]);
            let to = |vertex: u32| place(vertex).distance(hit.point);
            let corners = elements.faces[face as usize];
            assert!(corners.iter().all(|&corner| to(vertex) <= to(corner)));
            let off = |[a, b]: [u32; 2]| Segment3d::new(place(a), place(b)).closest_point(hit.point).distance(hit.point);
            assert!(sides(&corners).into_iter().all(|side| off(elements.edges[edge as usize]) <= off(side) + 1e-5));
            for (set, index) in found.iter_mut().zip([vertex, edge, face]) {
                set.insert(index);
            }
        }
        assert_eq!(found.map(|set| set.len()), [8, 18, 12], "every part of the cube can be clicked");
    }

    #[test]
    fn a_click_with_the_modifier_adds_and_takes_out() {
        let mesh = cube();
        let top = |edit: &EditModeData, toggle| {
            click(edit, &mesh, &GlobalTransform::IDENTITY, Vec3::new(0.5, 0.5, 0.5), toggle).unwrap()
        };
        let corner = top(&editing(SelectionMode::Vertex, &[]), false)[0];
        let other = (corner + 1) % 8;
        assert_eq!(top(&editing(SelectionMode::Vertex, &[other]), true), [other, corner]);
        assert_eq!(top(&editing(SelectionMode::Vertex, &[other, corner]), true), [other]);
        assert_eq!(top(&editing(SelectionMode::Vertex, &[other]), false), [corner]);
    }

    #[test]
    fn the_viewport_shows_what_is_selected_and_nothing_after_that() {
        // Without this the renderer has no part that draws lines.
        let _: bevy::gizmos_render::GizmoRenderPlugin = default();

        let mut app = App::new();
        app.add_plugins(AssetPlugin::default()).init_asset::<Mesh>().init_asset::<GizmoAsset>();
        app.add_systems(Update, show_selection);
        let mesh = app.world_mut().resource_mut::<Assets<Mesh>>().add(cube());
        let object = app.world_mut().spawn((Mesh3d(mesh), editing(SelectionMode::Face, &[]))).id();
        for (mode, lines) in [(SelectionMode::Vertex, 3), (SelectionMode::Edge, 1), (SelectionMode::Face, 3)] {
            app.world_mut().entity_mut(object).insert(editing(mode, &[2, 7]));
            app.update();
            let shown = app.world().entity(object).get::<Gizmo>().expect("the selection is shown").handle.clone();
            assert!(app.world().resource::<Assets<GizmoAsset>>().contains(&shown));
            let edit = app.world().entity(object).get::<EditModeData>().unwrap();
            assert_eq!(outline(edit, &cube()).len(), 2 * lines, "{mode:?}");

            app.world_mut().entity_mut(object).get_mut::<EditModeData>().unwrap().selected_indices.clear();
            app.update();
            assert!(app.world().entity(object).get::<Gizmo>().is_none(), "{mode:?}");
        }
    }
}
