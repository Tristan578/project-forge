//! Colliders from the meshes that are seen: imported models and built meshes (#10705).

use bevy::ecs::entity::EntityHashMap;
use bevy::ecs::system::SystemParam;
use bevy::math::Affine3A;
use bevy::mesh::skinning::{SkinnedMesh, SkinnedMeshInverseBindposes};
use bevy::mesh::{Mesh, PrimitiveTopology, VertexAttributeValues};
use bevy::prelude::*;
use bevy_rapier3d::prelude::Collider;

use super::asset_manager::{AssetRef, GltfSceneSpawned};
use super::entity_id::EntityId;
use super::physics::{collider_of_size, ColliderShape};
use super::terrain::{TerrainMeshData, MAX_TERRAIN_RESOLUTION, MIN_TERRAIN_RESOLUTION};

/// In how many directions a hull is measured, besides the axes. A hull of all points is slow to
/// make and to use: a round model of 33,000 points took 24 times as long, and kept 32,000 of them.
const HULL_DIRECTIONS: usize = 128;

/// The nodes of an imported model. They have no id: a child with one is an object of its own.
type Nodes<'w, 's> =
    Query<'w, 's, (&'static Transform, Option<&'static Mesh3d>, Option<&'static SkinnedMesh>), Without<EntityId>>;

/// What it takes to read the meshes of an object.
#[derive(SystemParam)]
pub struct ObjectMeshes<'w, 's> {
    children: Query<'w, 's, &'static Children>,
    nodes: Nodes<'w, 's>,
    own: Query<'w, 's, &'static Mesh3d>,
    unopened: Query<'w, 's, (), (With<AssetRef>, Without<GltfSceneSpawned>)>,
    meshes: Option<Res<'w, Assets<Mesh>>>,
    bindposes: Option<Res<'w, Assets<SkinnedMeshInverseBindposes>>>,
}

impl ObjectMeshes<'_, '_> {
    /// Whether the meshes of an imported model can still arrive.
    pub fn is_loading(&self, model: Entity) -> bool {
        self.unopened.contains(model)
            || self.children.get(model).is_ok_and(|children| children.iter().any(|child| self.nodes.contains(child)))
    }

    /// The points and triangles of an object with its nodes, before its own scaling.
    fn read(&self, object: Entity) -> (Vec<Vec3>, Vec<[u32; 3]>) {
        let mut places = EntityHashMap::from_iter([(object, Affine3A::IDENTITY)]);
        let mut open = vec![object];
        while let Some(parent) = open.pop() {
            let place = places[&parent];
            for &child in self.children.get(parent).into_iter().flatten() {
                let Ok((transform, ..)) = self.nodes.get(child) else { continue };
                places.insert(child, place * transform.compute_affine());
                open.push(child);
            }
        }

        let (mut points, mut triangles) = (Vec::new(), Vec::new());
        for (&part, &place) in &places {
            let (mesh, skin) = if part == object {
                (self.own.get(part).ok(), None)
            } else {
                self.nodes.get(part).map_or((None, None), |(_, mesh, skin)| (mesh, skin))
            };
            let Some(mesh) = mesh.and_then(|mesh| self.meshes.as_ref()?.get(&mesh.0)) else { continue };
            let Some(VertexAttributeValues::Float32x3(positions)) = mesh.attribute(Mesh::ATTRIBUTE_POSITION) else {
                continue;
            };
            // A mesh with bones is drawn where its bones are. At rest, all of them give the same place.
            let by_bone = skin.and_then(|skin| {
                let bone = places.get(skin.joints.first()?)?;
                Some(*bone * Affine3A::from_mat4(*self.bindposes.as_ref()?.get(&skin.inverse_bindposes)?.first()?))
            });
            let place = by_bone.unwrap_or(place);
            let first = points.len() as u32;
            points.extend(positions.iter().map(|&point| place.transform_point3(point.into())));
            if mesh.primitive_topology() == PrimitiveTopology::TriangleList {
                let corners: Vec<u32> = match mesh.indices() {
                    Some(indices) => indices.iter().map(|index| first + index as u32).collect(),
                    None => (first..points.len() as u32).collect(),
                };
                triangles.extend(corners.chunks_exact(3).map(|c| [c[0], c[1], c[2]]));
            }
        }
        triangles.retain(|corners| corners.iter().all(|&c| points.get(c as usize).is_some_and(|p| p.is_finite())));
        (points, triangles)
    }

    /// A collider around the meshes of an object, before its own scaling. `None` when it has none.
    pub fn collider(&self, object: Entity, shape: &ColliderShape, falls: bool) -> Option<Collider> {
        let (points, triangles) = self.read(object);
        match shape {
            // Rapier can not let two exact shapes meet, so an object that falls gets the hull.
            ColliderShape::Exact if !falls => {
                Collider::trimesh(points.clone(), triangles).ok().or_else(|| hull(&points))
            }
            ColliderShape::Auto | ColliderShape::Hull | ColliderShape::Exact => hull(&points),
            _ => {
                let finite = || points.iter().copied().filter(|point| point.is_finite());
                let (low, high) = (finite().reduce(Vec3::min)?, finite().reduce(Vec3::max)?);
                let half = ((high - low) * 0.5).max(Vec3::splat(1e-3));
                Some(Collider::compound(vec![((low + high) * 0.5, Quat::IDENTITY, collider_of_size(shape, half))]))
            }
        }
    }
}

/// The surface of a terrain. Rapier wants its heights column by column, and a terrain has them row by row.
/// `None` where `build_terrain_mesh` draws nothing.
pub fn terrain_collider(terrain: &TerrainMeshData) -> Option<Collider> {
    let TerrainMeshData { heights, resolution, size } = terrain;
    if !(MIN_TERRAIN_RESOLUTION..=MAX_TERRAIN_RESOLUTION).contains(resolution) || !size.is_finite() || *size <= 0.0 {
        return None;
    }
    let side = *resolution as usize;
    let heights = heights.get(..side * side).filter(|heights| heights.iter().all(|height| height.is_finite()))?;
    let by_column = (0..side).flat_map(|x| (0..side).map(move |z| heights[z * side + x])).collect();
    Some(Collider::heightfield(by_column, side, side, Vec3::new(*size, 1.0, *size)))
}

fn hull(points: &[Vec3]) -> Option<Collider> {
    // Along the axes, so that it is as high and as wide as the mesh, and evenly around.
    let axes = [Vec3::X, Vec3::NEG_X, Vec3::Y, Vec3::NEG_Y, Vec3::Z, Vec3::NEG_Z];
    let around = (0..HULL_DIRECTIONS).map(|i| {
        let y = 1.0 - (2 * i + 1) as f32 / HULL_DIRECTIONS as f32;
        let (sin, cos) = (i as f32 * 2.399_963).sin_cos();
        let radius = (1.0 - y * y).sqrt();
        Vec3::new(cos * radius, y, sin * radius)
    });
    let finite = || points.iter().copied().filter(|point| point.is_finite());
    let mut farthest: Vec<Vec3> = axes
        .into_iter()
        .chain(around)
        .filter_map(|direction| finite().max_by(|a, b| direction.dot(*a).total_cmp(&direction.dot(*b))))
        .collect();
    farthest.sort_by(|a, b| a.to_array().partial_cmp(&b.to_array()).unwrap_or(std::cmp::Ordering::Equal));
    farthest.dedup();
    Collider::convex_hull(&farthest).or_else(|| {
        // A flat model has no volume. It gets a little.
        let size = farthest.iter().copied().reduce(Vec3::max)? - farthest.iter().copied().reduce(Vec3::min)?;
        let edge = Vec3::splat((size.max_element() * 0.005).max(1e-3));
        let thick: Vec<Vec3> = farthest.iter().flat_map(|&point| [point - edge, point + edge]).collect();
        Collider::convex_hull(&thick)
    })
}

#[cfg(test)]
#[path = "mesh_collider_tests.rs"]
mod tests;
