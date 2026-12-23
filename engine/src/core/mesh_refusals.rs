//! Why a merge or a cut did nothing, in words for the author (#10635).
//!
//! The systems are in the wasm32-only bridge. What they decide and say is here, so
//! that native tests cover it.

use super::csg::CsgOperation;

fn quoted(names: &[String]) -> String {
    let quoted: Vec<String> = names.iter().take(3).map(|name| format!("\"{name}\"")).collect();
    match names.len() {
        0..=3 => quoted.join(", "),
        n => format!("{} and {} more", quoted.join(", "), n - 3),
    }
}

/// `names` have no mesh: lights, cameras, and imported models, whose meshes belong
/// to parts below them.
fn no_shape(names: &[String]) -> String {
    let verb = if names.len() == 1 { "has no shape of its own" } else { "have no shape of their own" };
    format!("{} {verb}. Lights and imported models cannot be used.", quoted(names))
}

/// A merge of fewer than two shapes would only replace an object with a copy.
pub fn refuse_combine(shapes: usize, without_shape: &[String]) -> Option<String> {
    if shapes >= 2 {
        return None;
    }
    let mut message = "Combine needs at least two different objects with a shape.".to_string();
    if !without_shape.is_empty() {
        message = format!("{message} {}", no_shape(without_shape));
    }
    Some(message)
}

pub fn refuse_cut(without_shape: &[String]) -> Option<String> {
    (!without_shape.is_empty()).then(|| no_shape(without_shape))
}

/// A cut that leaves no triangle.
pub fn empty_result(operation: CsgOperation) -> &'static str {
    match operation {
        CsgOperation::Subtract => "Nothing would be left: the second object covers the first one completely.",
        CsgOperation::Intersect => "The two objects do not overlap, so they have no part in common.",
        CsgOperation::Union => "The two objects have no shape together.",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::csg::{bevy_mesh_to_csg, csg_to_bevy_mesh, perform_csg};
    use bevy::prelude::*;

    fn names(names: &[&str]) -> Vec<String> {
        names.iter().map(|name| name.to_string()).collect()
    }

    #[test]
    fn combine_needs_two_shapes_and_names_what_has_none() {
        assert_eq!(refuse_combine(2, &names(&["Lamp"])), None);
        assert_eq!(refuse_combine(1, &[]).unwrap(), "Combine needs at least two different objects with a shape.");
        assert_eq!(
            refuse_combine(1, &names(&["Lamp"])).unwrap(),
            "Combine needs at least two different objects with a shape. \"Lamp\" has no shape of its own. \
             Lights and imported models cannot be used.",
        );
        assert!(refuse_combine(0, &names(&["Robot", "Car"])).unwrap().contains("\"Robot\", \"Car\" have no shape of their own."));
        assert!(refuse_combine(0, &names(&["a", "b", "c", "d", "e"])).unwrap().contains("\"a\", \"b\", \"c\" and 2 more have"));
    }

    #[test]
    fn a_cut_names_the_object_without_a_shape() {
        assert_eq!(refuse_cut(&[]), None);
        assert_eq!(refuse_cut(&names(&["Lamp"])).unwrap(), "\"Lamp\" has no shape of its own. Lights and imported models cannot be used.");
    }

    fn cut(a: (f32, f32), b: (f32, f32), operation: CsgOperation) -> Result<[f32; 2], String> {
        let cube = |(x, size): (f32, f32)| {
            bevy_mesh_to_csg(&Mesh::from(Cuboid::from_length(size)), &Transform::from_xyz(x, 0.0, 0.0)).unwrap()
        };
        let (_, data) = csg_to_bevy_mesh(&perform_csg(&cube(a), &cube(b), operation))?;
        let x = |of: fn(f32, f32) -> f32, start| data.positions.iter().map(|p| p[0]).fold(start, of);
        Ok([x(f32::min, f32::MAX), x(f32::max, f32::MIN)])
    }

    /// The bridge says `empty_result` for every error of `csg_to_bevy_mesh`. csgrs
    /// itself gives back the first object whole when it is deep inside the second.
    #[test]
    fn a_cut_that_leaves_nothing_is_an_error() {
        use CsgOperation::{Intersect, Subtract};
        for (a, b, operation) in [
            ((0.0, 1.0), (0.0, 3.0), Subtract),
            ((0.0, 1.0), (0.5, 3.0), Subtract),
            ((0.0, 1.0), (9.0, 1.0), Intersect),
        ] {
            let left = cut(a, b, operation);
            assert!(left.is_err(), "{operation:?} of {a:?} and {b:?} left {left:?}");
        }
    }

    #[test]
    fn a_cut_that_leaves_something_is_not_refused() {
        use CsgOperation::Subtract;
        assert_eq!(cut((0.0, 2.0), (1.0, 2.0), Subtract).unwrap(), [-1.0, 0.0]);
        assert_eq!(cut((0.0, 1.0), (9.0, 3.0), Subtract).unwrap(), [-0.5, 0.5]);
        // The second is deep inside the first: a hollow cube.
        assert_eq!(cut((0.0, 3.0), (0.0, 1.0), Subtract).unwrap(), [-1.5, 1.5]);
    }
}
