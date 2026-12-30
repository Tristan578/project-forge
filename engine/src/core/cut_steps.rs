//! A cut in small steps, so that the editor draws and answers during a long one (#10760).
//!
//! This is the work of `union`, `difference` and `intersection` of csgrs, in the same order and
//! with its own planes. Theirs calls itself until it is done and cannot be stopped in between.

use csgrs::mesh::bsp::Node as CsgNode;
use csgrs::mesh::plane::{Plane, FRONT};
use csgrs::mesh::polygon::Polygon;

use super::csg::CsgOperation;

type Face = Polygon<()>;

/// Space, divided by the planes of the faces of one shape.
#[derive(Debug, Clone, Default)]
struct Node {
    plane: Option<Plane>,
    front: Option<usize>,
    back: Option<usize>,
    /// Those that lie on the plane.
    faces: Vec<Face>,
}

/// The first shape and the second.
const A: usize = 0;
const B: usize = 1;

#[derive(Debug, Clone)]
enum Task {
    /// Sort the faces into the tree, from this node down.
    Build { tree: usize, node: usize, faces: Vec<Face> },
    /// Take from the faces of a tree, one node after the other, what is inside the other tree.
    ClipTree { tree: usize, node: usize },
    /// Keep those of the faces that are outside of the tree, from this node down.
    Clip { by: usize, node: usize, faces: Vec<Face> },
    /// Turn inside and outside around.
    Invert(usize),
    /// Sort what is left of the second shape into the tree of the first.
    Join,
}

#[derive(Debug, Clone)]
pub struct Cut {
    /// The first node of each is its root.
    trees: [Vec<Node>; 2],
    /// The last one is next.
    tasks: Vec<Task>,
    /// What `Clip` has kept so far.
    kept: Vec<Face>,
    /// Faces of the result that the cut does not touch.
    untouched: Vec<Face>,
}

impl Cut {
    /// Nothing is to do: the result is known.
    pub fn done(result: Vec<Face>) -> Self {
        Self { trees: [vec![Node::default()], vec![Node::default()]], tasks: Vec::new(), kept: Vec::new(), untouched: result }
    }

    pub fn new(operation: CsgOperation, a: Vec<Face>, b: Vec<Face>, untouched: Vec<Face>) -> Self {
        use Task::{Build, Invert, Join};
        let clip = |tree| Task::ClipTree { tree, node: 0 };
        let mut tasks = vec![Build { tree: A, node: 0, faces: a }, Build { tree: B, node: 0, faces: b }];
        tasks.extend(match operation {
            CsgOperation::Union => vec![clip(A), clip(B), Invert(B), clip(B), Invert(B), Join],
            CsgOperation::Subtract => vec![Invert(A), clip(A), clip(B), Invert(B), clip(B), Invert(B), Join, Invert(A)],
            CsgOperation::Intersect => vec![Invert(A), clip(B), Invert(B), clip(A), clip(B), Join, Invert(A)],
        });
        tasks.reverse();
        Self { tasks, ..Self::done(untouched) }
    }

    /// Do one step. `false` when none is left.
    pub fn step(&mut self) -> bool {
        let Some(task) = self.tasks.pop() else { return false };
        match task {
            Task::Build { faces, .. } | Task::Clip { faces, .. } if faces.is_empty() => {}
            Task::Build { tree, node, faces } => self.build(tree, node, faces),
            Task::ClipTree { tree, node } => {
                let nodes = &mut self.trees[tree];
                if let Some(last) = node.checked_sub(1) {
                    nodes[last].faces = std::mem::take(&mut self.kept);
                }
                if let Some(next) = nodes.get_mut(node) {
                    let faces = std::mem::take(&mut next.faces);
                    self.tasks.push(Task::ClipTree { tree, node: node + 1 });
                    self.tasks.push(Task::Clip { by: 1 - tree, node: 0, faces });
                }
            }
            Task::Clip { by, node, faces } => self.clip(by, node, faces),
            Task::Invert(tree) => {
                for node in &mut self.trees[tree] {
                    node.faces.iter_mut().for_each(Polygon::flip);
                    node.plane.iter_mut().for_each(Plane::flip);
                    std::mem::swap(&mut node.front, &mut node.back);
                }
            }
            Task::Join => self.tasks.push(Task::Build { tree: A, node: 0, faces: self.faces_of(B) }),
        }
        true
    }

    /// The faces of the result, once [`Cut::step`] has said that no step is left.
    pub fn result(mut self) -> Vec<Face> {
        let mut faces = self.faces_of(A);
        faces.append(&mut self.untouched);
        faces
    }

    fn build(&mut self, tree: usize, node: usize, faces: Vec<Face>) {
        let nodes = &mut self.trees[tree];
        let plane = nodes[node].plane.get_or_insert_with(|| CsgNode::new().pick_best_splitting_plane(&faces)).clone();
        let (mut in_front, mut behind) = (Vec::new(), Vec::new());
        for face in &faces {
            let (same_side, other_side, mut front, mut back) = plane.split_polygon(face);
            nodes[node].faces.extend(same_side);
            nodes[node].faces.extend(other_side);
            in_front.append(&mut front);
            behind.append(&mut back);
        }
        for (is_front, faces) in [(true, in_front), (false, behind)] {
            if faces.is_empty() {
                continue;
            }
            let new = nodes.len();
            let Node { front, back, .. } = &mut nodes[node];
            let child = *(if is_front { front } else { back }).get_or_insert(new);
            if child == new {
                nodes.push(Node::default());
            }
            self.tasks.push(Task::Build { tree, node: child, faces });
        }
    }

    fn clip(&mut self, by: usize, node: usize, faces: Vec<Face>) {
        let Node { plane, front, back, .. } = &self.trees[by][node];
        let Some(plane) = plane else {
            self.kept.extend(faces);
            return;
        };
        let (mut in_front, mut behind) = (Vec::new(), Vec::new());
        for face in &faces {
            let (same_side, other_side, mut front, mut back) = plane.split_polygon(face);
            for on_plane in same_side.into_iter().chain(other_side) {
                if plane.orient_plane(&on_plane.plane) == FRONT { &mut front } else { &mut back }.push(on_plane);
            }
            in_front.append(&mut front);
            behind.append(&mut back);
        }
        // Behind a plane without a node is the inside, so those faces go. What is in front is
        // done first: the order of the faces decides which planes a tree gets later.
        if let Some(node) = *back {
            self.tasks.push(Task::Clip { by, node, faces: behind });
        }
        match *front {
            Some(node) => self.tasks.push(Task::Clip { by, node, faces: in_front }),
            None => self.kept.append(&mut in_front),
        }
    }

    fn faces_of(&self, tree: usize) -> Vec<Face> {
        let nodes = &self.trees[tree];
        let (mut faces, mut stack) = (Vec::new(), vec![0]);
        while let Some(node) = stack.pop() {
            faces.extend_from_slice(&nodes[node].faces);
            stack.extend([nodes[node].front, nodes[node].back].into_iter().flatten());
        }
        faces
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::csg::bevy_mesh_to_csg;
    use bevy::prelude::*;
    use csgrs::mesh::Mesh as CsgMesh;
    use csgrs::traits::CSG;

    fn ball(size: f32, sectors: u32, x: f32) -> CsgMesh<()> {
        bevy_mesh_to_csg(&Sphere::new(size).mesh().uv(sectors, sectors / 2), &Transform::from_xyz(x, 0.1, 0.05)).unwrap()
    }

    fn cube(at: [f32; 3]) -> CsgMesh<()> {
        bevy_mesh_to_csg(&Mesh::from(Cuboid::from_length(1.0)), &Transform::from_translation(at.into())).unwrap()
    }

    /// Every corner and normal, in their order.
    fn numbers(mesh: &CsgMesh<()>) -> Vec<f32> {
        mesh.polygons.iter().flat_map(|face| &face.vertices)
            .flat_map(|corner| [corner.pos.x, corner.pos.y, corner.pos.z, corner.normal.x, corner.normal.y, corner.normal.z])
            .collect()
    }

    #[test]
    fn the_steps_give_exactly_what_csgrs_gives() {
        let pairs = [
            (ball(0.5, 16, 0.0), ball(0.5, 16, 0.3)),
            (cube([0.0; 3]), ball(0.5, 24, 0.4)),
            // Faces that lie on each other.
            (cube([0.0; 3]), cube([0.5, 0.0, 0.0])),
        ];
        for (a, b) in &pairs {
            for (operation, theirs) in [
                (CsgOperation::Union, a.union(b)),
                (CsgOperation::Subtract, a.difference(b)),
                (CsgOperation::Intersect, a.intersection(b)),
            ] {
                let near = |mesh: &CsgMesh<()>, other: &CsgMesh<()>| {
                    use csgrs::float_types::parry3d::bounding_volume::BoundingVolume;
                    let around = other.bounding_box();
                    let (near, far): (Vec<_>, Vec<_>) = mesh.polygons.iter().cloned().partition(|face| face.bounding_box().intersects(&around));
                    if operation == CsgOperation::Intersect { (mesh.polygons.clone(), Vec::new()) } else { (near, far) }
                };
                let ((near_a, mut far), (near_b, far_b)) = (near(a, b), near(b, a));
                if operation == CsgOperation::Union {
                    far.extend(far_b);
                }
                let mut cut = Cut::new(operation, near_a, near_b, far);
                let mut steps = 0;
                while cut.step() {
                    steps += 1;
                }
                assert!(steps > 10, "{steps} steps");
                let ours = CsgMesh::from_polygons(&cut.result(), None);
                assert_eq!(numbers(&ours), numbers(&theirs), "{operation:?}");
                assert!(!ours.polygons.is_empty());
            }
        }
    }

    /// A step has to fit between two pictures, so none may hold much of the work.
    #[test]
    fn no_step_of_a_detailed_cut_is_long() {
        let (a, b) = (ball(2.5, 32, 0.0), ball(2.5, 32, 2.5));
        for operation in [CsgOperation::Union, CsgOperation::Subtract, CsgOperation::Intersect] {
            let mut cut = Cut::new(operation, a.polygons.clone(), b.polygons.clone(), Vec::new());
            let (mut all, mut longest) = (0, 0);
            while let Some(task) = cut.tasks.last() {
                let faces = match task {
                    Task::Build { faces, .. } | Task::Clip { faces, .. } => faces.len(),
                    _ => 0,
                };
                all += faces;
                longest = longest.max(faces);
                cut.step();
            }
            assert!(longest * 50 < all, "{operation:?}: one step has {longest} of {all} faces");
        }
    }
}
