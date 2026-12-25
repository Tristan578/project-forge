//! Gives every 3D mesh the same set of vertex attributes.
//!
//! The renderer makes one shader per set. In Chrome on Windows with a graphics card a new one
//! takes 8 to 12 seconds, in which the tab does not answer. A terrain has colours and the other
//! shapes had none, so the first terrain of each session froze the editor (#10804); a cut had
//! no texture coordinates and did the same (#10760).

use bevy::asset::AssetEventSystems;
use bevy::prelude::*;

pub struct MeshAttributesPlugin;

impl Plugin for MeshAttributesPlugin {
    fn build(&self, app: &mut App) {
        // Before the renderer hears of the mesh, or it makes the shader for the old set first.
        app.add_systems(PostUpdate, complete_new_meshes.before(AssetEventSystems));
    }
}

/// Texture coordinates and colours, where a mesh has none. White leaves the material's colour
/// as it is. `None` if nothing is missing, or if the mesh is no longer in main memory.
fn missing(mesh: &Mesh) -> Option<(bool, bool)> {
    mesh.try_attribute(Mesh::ATTRIBUTE_POSITION).ok()?;
    let uvs = !mesh.contains_attribute(Mesh::ATTRIBUTE_UV_0);
    let colors = !mesh.contains_attribute(Mesh::ATTRIBUTE_COLOR);
    (uvs || colors).then_some((uvs, colors))
}

fn complete_new_meshes(changed: Query<&Mesh3d, Changed<Mesh3d>>, mut meshes: ResMut<Assets<Mesh>>) {
    for handle in &changed {
        let Some((uvs, colors)) = meshes.get(&handle.0).and_then(missing) else { continue };
        let Some(mut mesh) = meshes.get_mut(&handle.0) else { continue };
        let count = mesh.count_vertices();
        if uvs {
            mesh.insert_attribute(Mesh::ATTRIBUTE_UV_0, vec![[0.0_f32; 2]; count]);
        }
        if colors {
            mesh.insert_attribute(Mesh::ATTRIBUTE_COLOR, vec![[1.0_f32; 4]; count]);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::csg::{rebuild_mesh_from_data, CsgMeshData};
    use crate::core::procedural_mesh::{
        generate_extrude_mesh, generate_lathe_mesh, rebuild_procedural_mesh, ExtrudeShape, ProceduralMeshData, ProceduralOp,
    };
    use crate::core::terrain::build_terrain_mesh;
    use bevy::mesh::VertexAttributeValues;

    fn app() -> App {
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default(), MeshAttributesPlugin));
        app.init_asset::<Mesh>();
        app
    }

    /// The mesh as the renderer gets it, in the frame in which it is spawned.
    fn spawned(mesh: Mesh) -> Mesh {
        let mut app = app();
        let handle = app.world_mut().resource_mut::<Assets<Mesh>>().add(mesh);
        app.world_mut().spawn(Mesh3d(handle.clone()));
        app.update();
        app.world().resource::<Assets<Mesh>>().get(&handle).unwrap().clone()
    }

    fn attributes(mesh: &Mesh) -> Vec<&'static str> {
        mesh.attributes().map(|(attribute, _)| attribute.name).collect()
    }

    #[test]
    fn every_mesh_the_engine_makes_has_the_same_attributes() {
        let cube = Mesh::from(Cuboid::default());
        let extrude = generate_extrude_mesh(&ExtrudeShape::Circle { radius: 0.5, segments: 16 }, 2.0, 16);
        let triangle = CsgMeshData {
            positions: vec![[0.0; 3], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]],
            normals: vec![[0.0, 0.0, 1.0]; 3],
            indices: vec![0, 1, 2],
        };
        // Combine and undo make their mesh here.
        let kept = ProceduralMeshData {
            positions: triangle.positions.clone(),
            normals: triangle.normals.clone(),
            uvs: vec![[0.0; 2]; 3],
            indices: triangle.indices.clone(),
            operation: ProceduralOp::Extrude { shape: ExtrudeShape::Square { size: 1.0 }, length: 1.0, segments: 1 },
        };
        let meshes = [
            ("sphere", Mesh::from(Sphere::new(0.5))),
            ("plane", Mesh::from(Plane3d::default())),
            ("cylinder", Mesh::from(Cylinder::default())),
            ("cone", Mesh::from(Cone::default())),
            ("torus", Mesh::from(Torus::default())),
            ("capsule", Mesh::from(Capsule3d::default())),
            ("extrude", extrude),
            ("combined", rebuild_procedural_mesh(&kept)),
            ("lathe", generate_lathe_mesh(&[[0.5, 0.0], [0.5, 1.0], [0.0, 1.2]], 32)),
            ("cut", rebuild_mesh_from_data(&triangle)),
            ("terrain", build_terrain_mesh(&[0.0, 1.0, 2.0, 3.0], 2, 10.0)),
            ("refused terrain", build_terrain_mesh(&[], 2, 10.0)),
        ];
        let expected = attributes(&spawned(cube));
        assert!(expected.contains(&Mesh::ATTRIBUTE_COLOR.name), "{expected:?}");
        assert!(expected.contains(&Mesh::ATTRIBUTE_UV_0.name), "{expected:?}");
        for (name, mesh) in meshes {
            let mesh = spawned(mesh);
            assert_eq!(attributes(&mesh), expected, "{name}");
            let count = mesh.count_vertices();
            assert!(mesh.attributes().all(|(_, values)| values.len() == count), "{name}");
        }
    }

    #[test]
    fn what_a_mesh_already_has_stays() {
        let terrain = build_terrain_mesh(&[0.0, 1.0, 2.0, 3.0], 2, 10.0);
        let after = spawned(terrain.clone());
        let colors = |mesh: &Mesh| match mesh.attribute(Mesh::ATTRIBUTE_COLOR) {
            Some(VertexAttributeValues::Float32x4(values)) => values.clone(),
            other => panic!("{other:?}"),
        };
        assert_eq!(colors(&after), colors(&terrain));
        assert_ne!(colors(&after)[0], [1.0; 4]);
        assert!(colors(&spawned(Mesh::from(Cuboid::default()))).iter().all(|color| *color == [1.0; 4]));
    }

    #[test]
    fn a_mesh_that_only_the_renderer_holds_is_left_alone() {
        let mut app = app();
        let mut mesh = Mesh::from(Cuboid::default());
        let _ = mesh.take_gpu_data();
        let handle = app.world_mut().resource_mut::<Assets<Mesh>>().add(mesh);
        app.world_mut().spawn(Mesh3d(handle));
        app.update();
    }
}
