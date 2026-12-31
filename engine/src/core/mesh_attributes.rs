//! Gives every 3D mesh the same set of vertex attributes.
//!
//! The renderer makes one shader per set. In Chrome on Windows with a graphics card a new one
//! takes 8 to 12 seconds, in which the tab does not answer. A terrain has colours and the other
//! shapes had none, so the first terrain of each session froze the editor (#10804); a cut had
//! no texture coordinates and did the same (#10760).
//!
//! The one exception is a mesh whose material has a normal or a depth map: it also needs
//! tangents. Such a map makes a new shader by itself.

use bevy::asset::AssetEventSystems;
use bevy::prelude::*;

use super::material::MaterialData;

pub struct MeshAttributesPlugin;

impl Plugin for MeshAttributesPlugin {
    fn build(&self, app: &mut App) {
        // Before the renderer hears of the mesh, or it makes the shader for the old set first.
        app.add_systems(PostUpdate, (complete_new_meshes, add_tangents_for_maps).chain().before(AssetEventSystems));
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

fn complete_new_meshes(
    changed: Query<Entity, Changed<Mesh3d>>,
    handles: Query<&Mesh3d>,
    mut meshes: ResMut<Assets<Mesh>>,
    // Objects whose mesh is still loading. It arrives before this system, in the frame in which
    // the renderer gets it.
    mut waiting: Local<Vec<Entity>>,
) {
    let mut looked_at = std::mem::take(&mut *waiting);
    looked_at.extend(changed.iter().filter(|entity| !looked_at.contains(entity)).collect::<Vec<_>>());
    for entity in looked_at {
        let Ok(handle) = handles.get(entity) else { continue };
        let Some(mesh) = meshes.get(&handle.0) else {
            waiting.push(entity);
            continue;
        };
        let Some((uvs, colors)) = missing(mesh) else { continue };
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

/// The renderer leaves a normal map and a depth map out where the mesh has no tangents, and
/// says nothing (#9830).
fn add_tangents_for_maps(
    changed: Query<(&Mesh3d, &MaterialData), Or<(Changed<Mesh3d>, Changed<MaterialData>)>>,
    mut meshes: ResMut<Assets<Mesh>>,
) {
    for (handle, material) in &changed {
        if material.normal_map_texture.is_none() && material.depth_map_texture.is_none() {
            continue;
        }
        let without = meshes.get(&handle.0).is_some_and(|mesh| matches!(mesh.try_attribute_option(Mesh::ATTRIBUTE_TANGENT), Ok(None)));
        let Some(mut mesh) = without.then(|| meshes.get_mut(&handle.0)).flatten() else { continue };
        if let Err(error) = mesh.generate_tangents() {
            tracing::warn!("This object cannot show its normal or depth map: {error}");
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
    use crate::core::entity_factory::apply_spawn_requests;
    use crate::core::history::HistoryStack;
    use crate::core::mesh_simplify::{fast_simplify_mesh, simplify_mesh};
    use crate::core::pending::{EntityType, PendingCommands, SpawnRequest};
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
        let ball = Mesh::from(Sphere::new(0.5));
        let made = [
            ("generate_extrude_mesh", extrude),
            ("rebuild_procedural_mesh", rebuild_procedural_mesh(&kept)),
            ("generate_lathe_mesh", generate_lathe_mesh(&[[0.5, 0.0], [0.5, 1.0], [0.0, 1.2]], 32)),
            ("rebuild_mesh_from_data", rebuild_mesh_from_data(&triangle)),
            ("build_terrain_mesh", build_terrain_mesh(&[0.0, 1.0, 2.0, 3.0], 2, 10.0)),
            ("rebuild_terrain_mesh", build_terrain_mesh(&[], 2, 10.0)),
            ("simplify_mesh", simplify_mesh(&ball, 0.5)),
            ("fast_simplify_mesh", fast_simplify_mesh(&ball, 0.5)),
        ];
        let names: Vec<_> = made.iter().map(|(name, _)| name.to_string()).collect();
        for function in functions_that_make_a_mesh() {
            assert!(names.contains(&function), "add {function} to this test");
        }
        let expected = attributes(&spawned(cube));
        assert!(expected.contains(&Mesh::ATTRIBUTE_COLOR.name), "{expected:?}");
        assert!(expected.contains(&Mesh::ATTRIBUTE_UV_0.name), "{expected:?}");
        for (name, mesh) in made {
            let mesh = spawned(mesh);
            assert_eq!(attributes(&mesh), expected, "{name}");
            let count = mesh.count_vertices();
            assert!(mesh.attributes().all(|(_, values)| values.len() == count), "{name}");
        }
        let menu = shapes_of_the_menu();
        assert!(menu.len() >= 7, "only {}", menu.len());
        for mesh in menu {
            assert_eq!(attributes(&mesh), expected);
        }
    }

    /// The public functions of `core/` that return a mesh, read from the source.
    fn functions_that_make_a_mesh() -> Vec<String> {
        let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/src/core");
        let mut found = Vec::new();
        for file in std::fs::read_dir(folder).unwrap() {
            let path = file.unwrap().path();
            if path.extension().is_none_or(|end| end != "rs") {
                continue;
            }
            let source = std::fs::read_to_string(path).unwrap();
            for line in source.lines().filter(|line| line.contains("-> Mesh {")) {
                if let Some(rest) = line.strip_prefix("pub fn ") {
                    found.push(rest.split('(').next().unwrap().to_string());
                }
            }
        }
        assert!(found.len() >= 7, "found only {found:?}");
        found
    }

    /// Spawn every kind of entity that has a name, and take the meshes there are then.
    fn shapes_of_the_menu() -> Vec<Mesh> {
        let source = include_str!("pending/mod.rs");
        let kinds = source.lines().filter(|line| line.contains("=> Some(EntityType::"));
        let kinds = kinds.filter_map(|line| EntityType::from_str(line.split('"').nth(1)?));
        let mut app = app();
        app.init_asset::<StandardMaterial>().init_resource::<PendingCommands>().init_resource::<HistoryStack>();
        app.add_systems(Update, apply_spawn_requests);
        for kind in kinds {
            app.world_mut().resource_mut::<PendingCommands>().spawn_requests.push(SpawnRequest {
                entity_type: kind, name: None, position: None, id: None,
            });
        }
        app.update();
        let handles: Vec<_> = app.world_mut().query::<&Mesh3d>().iter(app.world()).map(|mesh| mesh.0.clone()).collect();
        let meshes = app.world().resource::<Assets<Mesh>>();
        handles.iter().map(|handle| meshes.get(handle).unwrap().clone()).collect()
    }

    #[test]
    fn a_normal_or_depth_map_shows_on_every_shape_of_the_menu() {
        let with_normal_map = MaterialData { normal_map_texture: Some("bricks".into()), ..default() };
        let with_depth_map = MaterialData { depth_map_texture: Some("bricks".into()), ..default() };
        for shape in shapes_of_the_menu() {
            for with_map in [&with_normal_map, &with_depth_map] {
                let mut app = app();
                let handle = app.world_mut().resource_mut::<Assets<Mesh>>().add(shape.clone());
                let object = app.world_mut().spawn((Mesh3d(handle.clone()), MaterialData::default())).id();
                let tangents = |app: &App| {
                    app.world().resource::<Assets<Mesh>>().get(&handle).unwrap().attribute(Mesh::ATTRIBUTE_TANGENT).cloned()
                };
                app.update();
                assert!(tangents(&app).is_none(), "a shape without a map needs no other shader");
                app.world_mut().entity_mut(object).insert(with_map.clone());
                app.update();
                let Some(VertexAttributeValues::Float32x4(tangents)) = tangents(&app) else { panic!("no tangents") };
                assert_eq!(tangents.len(), shape.count_vertices());
                // The capsule has a point at each end that no triangle uses.
                for point in shape.indices().unwrap().iter() {
                    let length = Vec4::from(tangents[point]).truncate().length();
                    assert!((length - 1.0).abs() < 0.01, "point {point}: {length}");
                }
            }
        }
    }

    #[test]
    fn a_mesh_that_loads_after_its_object_is_there_is_completed_too() {
        let mut app = app();
        let handle = app.world().resource::<Assets<Mesh>>().reserve_handle();
        app.world_mut().spawn(Mesh3d(handle.clone()));
        let gone = app.world_mut().spawn(Mesh3d(handle.clone())).id();
        app.update();
        app.world_mut().despawn(gone);
        app.update();
        app.world_mut().resource_mut::<Assets<Mesh>>().insert(&handle, Mesh::from(Cuboid::default())).unwrap();
        app.update();
        let mesh = app.world().resource::<Assets<Mesh>>().get(&handle).unwrap();
        assert!(mesh.contains_attribute(Mesh::ATTRIBUTE_COLOR));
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
