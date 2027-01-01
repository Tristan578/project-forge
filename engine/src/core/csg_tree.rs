//! Cuts two closed shapes along each other, with a BSP tree of the faces of each.
//!
//! This is the method of csgrs, which `core::csg` used before. csgrs compares the volume
//! between a corner and three points of a face with a fixed number, so how far off a corner
//! may be depends on the size of the face: at one of a ring it is some hundredths of the shape.
//! Faces were sorted to the wrong side, and more than one pair in four of the shapes in the
//! Add menu came out wrong by over 1 percent (#10710). Here it is a distance, in double
//! precision, and a piece keeps the plane of its face. Nothing goes down by recursion: the
//! tree of a round shape is about as deep as the shape has faces.

use bevy::math::{DVec3, DVec4, Vec3};

/// A corner and its normal.
type Corner = (DVec3, Vec3);

/// A flat, convex face, and its plane: the height of a point above it is the dot product.
#[derive(Clone)]
pub struct Face {
    pub corners: Vec<Corner>,
    plane: DVec4,
}

impl Face {
    /// `None` when the corners lie on one line.
    pub fn new(corners: Vec<Corner>) -> Option<Self> {
        let first = corners.first()?.0;
        let around = corners.windows(2).map(|pair| (pair[0].0 - first).cross(pair[1].0 - first)).sum::<DVec3>();
        let normal = around.try_normalize()?;
        Some(Self { corners, plane: normal.extend(-normal.dot(first)) })
    }

    fn turn(&mut self) {
        self.corners.reverse();
        self.corners.iter_mut().for_each(|(_, normal)| *normal = -*normal);
        self.plane = -self.plane;
    }

    fn heights<'a>(&'a self, plane: &'a DVec4) -> impl Iterator<Item = f64> + 'a {
        self.corners.iter().map(|(at, _)| plane.dot(at.extend(1.0)))
    }

    /// Whether some of it is in front of `plane`, and behind it.
    fn sides(&self, plane: &DVec4, near: f64) -> (bool, bool) {
        (self.heights(plane).any(|h| h > near), self.heights(plane).any(|h| h < -near))
    }

    /// What of it is in front of `plane`, and what is behind it. Neither when it lies on it.
    fn split(&self, plane: &DVec4, near: f64) -> [Option<Face>; 2] {
        match self.sides(plane, near) {
            (true, true) => {}
            (front, back) => return [front, back].map(|here| here.then(|| self.clone())),
        }
        let heights: Vec<f64> = self.heights(plane).collect();
        let (mut above, mut below) = (Vec::new(), Vec::new());
        for (i, corner) in self.corners.iter().enumerate() {
            let next = (i + 1) % heights.len();
            let (from, to) = (heights[i], heights[next]);
            if from >= -near {
                above.push(*corner);
            }
            if from <= near {
                below.push(*corner);
            }
            if from.abs() > near && to.abs() > near && (from > 0.0) != (to > 0.0) {
                let (part, end) = (from / (from - to), self.corners[next]);
                let cut = (corner.0.lerp(end.0, part), corner.1.lerp(end.1, part as f32));
                above.push(cut);
                below.push(cut);
            }
        }
        [above, below].map(|corners| (corners.len() > 2).then_some(Face { corners, plane: self.plane }))
    }
}

#[derive(Default)]
struct Node {
    plane: DVec4,
    /// The faces that lie on `plane`.
    faces: Vec<Face>,
    front: Option<usize>,
    back: Option<usize>,
}

/// `near`: a corner that is not farther from a plane than this lies on it.
fn tree(faces: Vec<Face>, near: f64) -> Vec<Node> {
    let mut nodes = vec![Node::default()];
    let mut work = vec![(0, faces)];
    while let Some((at, faces)) = work.pop() {
        // Of some faces, the plane that cuts few of the others and has as many on each side.
        let cost = |plane: &DVec4| {
            let (cuts, balance) = faces.iter().fold((0, 0_i64), |(cuts, balance), face| match face.sides(plane, near) {
                (true, true) => (cuts + 1, balance),
                (front, back) => (cuts, balance + i64::from(front) - i64::from(back)),
            });
            8 * cuts + balance.abs()
        };
        let some = faces.iter().step_by(faces.len().div_ceil(20).max(1)).map(|face| face.plane);
        let Some(plane) = some.min_by_key(cost) else { continue };
        let (mut on, mut front, mut back) = (Vec::new(), Vec::new(), Vec::new());
        for face in faces {
            match face.split(&plane, near) {
                [None, None] => on.push(face),
                [in_front, behind] => {
                    front.extend(in_front);
                    back.extend(behind);
                }
            }
        }
        let [front, back] = [front, back].map(|faces| {
            (!faces.is_empty()).then(|| {
                nodes.push(Node::default());
                work.push((nodes.len() - 1, faces));
                nodes.len() - 1
            })
        });
        nodes[at] = Node { plane, faces: on, front, back };
    }
    nodes
}

/// Turn the shape inside out.
fn invert(tree: &mut [Node]) {
    for node in tree {
        node.faces.iter_mut().for_each(Face::turn);
        node.plane = -node.plane;
        std::mem::swap(&mut node.front, &mut node.back);
    }
}

/// Take away what is inside `other`. Nothing is inside one that has no faces here.
fn clip(tree: &mut [Node], other: &[Node], near: f64) {
    for node in tree.iter_mut().filter(|_| other[0].plane != DVec4::ZERO) {
        for face in std::mem::take(&mut node.faces) {
            let (mut kept, mut whole) = (Vec::new(), true);
            let mut work = vec![(0, face.clone())];
            while let Some((at, piece)) = work.pop() {
                let Node { plane, front: next_front, back: next_back, .. } = &other[at];
                let [front, back] = match piece.split(plane, near) {
                    [None, None] if piece.plane.truncate().dot(plane.truncate()) > 0.0 => [Some(piece), None],
                    [None, None] => [None, Some(piece)],
                    sides => sides,
                };
                match (front, next_front) {
                    (Some(front), Some(next)) => work.push((*next, front)),
                    (front, _) => kept.extend(front),
                }
                match (back, next_back) {
                    (Some(back), Some(next)) => work.push((*next, back)),
                    // Behind the last plane is the inside.
                    (back, _) => whole &= back.is_none(),
                }
            }
            // In one piece, if none of it goes: the planes of `other` reach past its faces.
            node.faces.extend(if whole { vec![face] } else { kept });
        }
    }
}

/// The surface of `a` and `b` together. `outside_of` says for which of them everything
/// outside is meant. With the first, the result is turned back too, so `a` without `b` is
/// `[true, false]`, and what they have in common is `[true, true]`.
pub fn join(a: Vec<Face>, b: Vec<Face>, outside_of: [bool; 2]) -> Vec<Face> {
    let size = a.iter().chain(&b).flat_map(|face| &face.corners).map(|(at, _)| at.abs().max_element());
    // The corners come in single precision, which is exact to a ten millionth.
    let near = 1e-6 * size.fold(f64::MIN_POSITIVE, f64::max);
    let [mut a, mut b] = [(a, outside_of[0]), (b, outside_of[1])].map(|(faces, outside)| {
        let mut tree = tree(faces, near);
        if outside {
            invert(&mut tree);
        }
        tree
    });
    clip(&mut a, &b, near);
    clip(&mut b, &a, near);
    // Of a face that both have, one goes.
    invert(&mut b);
    clip(&mut b, &a, near);
    invert(&mut b);
    let mut faces: Vec<Face> = a.into_iter().chain(b).flat_map(|node| node.faces).collect();
    if outside_of[0] {
        faces.iter_mut().for_each(Face::turn);
    }
    faces
}
