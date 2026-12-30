//! Why a merge or a cut did nothing, in words for the author (#10635).
//!
//! The systems are in the wasm32-only bridge. What they decide and say is here, so
//! that native tests cover it.

use super::csg::{CsgOperation, TooDetailed};

/// The web side cuts a name at the same length: `boundDisplayName`.
const MAX_NAME: usize = 60;
/// How many names a message or an event carries. The rest is counted.
pub const MAX_NAMES: usize = 3;

/// A name that cannot fill the message.
pub fn short(name: &str) -> String {
    match name.char_indices().nth(MAX_NAME) {
        Some((end, _)) => format!("{}…", &name[..end]),
        None => name.to_string(),
    }
}

/// The names that go to the browser, which gets the number of all of them too.
pub fn first_names(names: &[String]) -> Vec<String> {
    names.iter().take(MAX_NAMES).map(|name| short(name)).collect()
}

fn quoted(names: &[String]) -> String {
    let quoted: Vec<String> = first_names(names).iter().map(|name| format!("\"{name}\"")).collect();
    match names.len().saturating_sub(MAX_NAMES) {
        0 => quoted.join(", "),
        more => format!("{} and {more} more", quoted.join(", ")),
    }
}

/// `names` have no mesh: lights, cameras, and imported models, whose meshes belong
/// to parts below them.
fn no_shape(names: &[String]) -> String {
    let verb = if names.len() == 1 { "has no shape of its own" } else { "have no shape of their own" };
    format!("{} {verb}. Lights and imported models cannot be used.", quoted(names))
}

/// A merge of fewer than two shapes would only replace an object with a copy.
/// `gone` counts the ids that name no object in the scene.
pub fn refuse_combine(shapes: usize, without_shape: &[String], gone: usize) -> Option<String> {
    if shapes >= 2 {
        return None;
    }
    let mut message = "Combine needs at least two objects with a shape.".to_string();
    if !without_shape.is_empty() {
        message = format!("{message} {}", no_shape(without_shape));
    }
    match gone {
        0 => {}
        1 => message.push_str(" One object is not in the scene any more."),
        n => message.push_str(&format!(" {n} objects are not in the scene any more.")),
    }
    Some(message)
}

pub fn refuse_cut(without_shape: &[String]) -> Option<String> {
    (!without_shape.is_empty()).then(|| no_shape(without_shape))
}

pub fn unusable_shape(name: &str) -> String {
    format!("The shape of \"{}\" is damaged and cannot be used.", short(name))
}

/// A cut of `a` with `b` that leaves no triangle.
pub fn empty_result(operation: CsgOperation, a: &str, b: &str) -> String {
    let (a, b) = (short(a), short(b));
    match operation {
        CsgOperation::Subtract => format!(
            "\"{a}\" is completely inside \"{b}\", so nothing would be left. To cut the other way, select \"{b}\" first."
        ),
        CsgOperation::Intersect => format!("\"{a}\" and \"{b}\" do not overlap, so they have no part in common."),
        CsgOperation::Union => format!("\"{a}\" and \"{b}\" have no shape together."),
    }
}

/// The game started while a cut waited for its message.
pub const GAME_STARTED: &str = "The game started first, so nothing was changed. Stop the game and try again.";

/// An original was moved or changed while the cut was done. See `core::slow_cut`.
pub const CHANGED: &str = "One of the two objects was changed during the cut, so nothing was done. Try again.";

/// Before a cut that takes long. See `core::slow_cut`.
pub fn working(operation: CsgOperation, a: &str, b: &str) -> String {
    let (a, b) = (short(a), short(b));
    let what = match operation {
        CsgOperation::Union => format!("Uniting \"{a}\" and \"{b}\"."),
        CsgOperation::Subtract => format!("Cutting \"{b}\" out of \"{a}\"."),
        CsgOperation::Intersect => format!("Keeping what \"{a}\" and \"{b}\" have in common."),
    };
    format!("{what} This can take several seconds. You can go on, but leave these two objects as they are.")
}

pub fn too_detailed(a: &str, b: &str, reason: &TooDetailed) -> String {
    let why = match reason {
        TooDetailed::Faces { faces, limit } => format!("are too detailed for this: {faces} faces meet, and the limit is {limit}"),
        TooDetailed::Crossings => "cross in too many places for this".to_string(),
    };
    format!(
        "\"{}\" and \"{}\" {why}. Use shapes with fewer segments, or move them so that less of them overlaps.",
        short(a), short(b),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::csg::{bevy_mesh_to_csg, csg_to_bevy_mesh, perform_csg};
    use bevy::prelude::*;
    use csgrs::mesh::Mesh as CsgMesh;
    use csgrs::traits::CSG;

    fn names(names: &[&str]) -> Vec<String> {
        names.iter().map(|name| name.to_string()).collect()
    }

    #[test]
    fn combine_needs_two_shapes_and_names_what_has_none() {
        assert_eq!(refuse_combine(2, &names(&["Lamp"]), 1), None);
        assert_eq!(refuse_combine(1, &[], 0).unwrap(), "Combine needs at least two objects with a shape.");
        assert_eq!(
            refuse_combine(1, &names(&["Lamp"]), 0).unwrap(),
            "Combine needs at least two objects with a shape. \"Lamp\" has no shape of its own. \
             Lights and imported models cannot be used.",
        );
        assert!(refuse_combine(0, &names(&["Robot", "Car"]), 0).unwrap().contains("\"Robot\", \"Car\" have no shape of their own."));
        assert!(refuse_combine(0, &names(&["a", "b", "c", "d", "e"]), 0).unwrap().contains("\"a\", \"b\", \"c\" and 2 more have"));
        assert!(refuse_combine(1, &[], 1).unwrap().ends_with("shape. One object is not in the scene any more."));
        assert!(refuse_combine(0, &[], 2).unwrap().ends_with("shape. 2 objects are not in the scene any more."));
    }

    #[test]
    fn a_message_says_which_object_is_which_and_what_to_do() {
        use CsgOperation::{Intersect, Subtract};
        assert_eq!(
            empty_result(Subtract, "Box", "Wall"),
            "\"Box\" is completely inside \"Wall\", so nothing would be left. To cut the other way, select \"Wall\" first.",
        );
        assert_eq!(empty_result(Intersect, "Box", "Wall"), "\"Box\" and \"Wall\" do not overlap, so they have no part in common.");
        assert_eq!(
            working(Subtract, "Box", "Ball"),
            "Cutting \"Ball\" out of \"Box\". This can take several seconds. You can go on, but leave these two objects as they are.",
        );
        let message = too_detailed("Hill", "Ball", &TooDetailed::Faces { faces: 5000, limit: 4000 });
        assert!(message.starts_with("\"Hill\" and \"Ball\" are too detailed for this: 5000 faces meet, and the limit is 4000. Use"));
        assert!(too_detailed("A", "B", &TooDetailed::Crossings).starts_with("\"A\" and \"B\" cross in too many places for this. Use"));
    }

    #[test]
    fn a_long_name_does_not_fill_the_message() {
        let long = "é".repeat(5000);
        let cut = format!("{}…", "é".repeat(MAX_NAME));
        assert_eq!(short(&long), cut);
        assert_eq!(short(&"é".repeat(MAX_NAME)), "é".repeat(MAX_NAME));
        let all = vec![long.clone(); 100];
        assert_eq!(first_names(&all), vec![cut.clone(); MAX_NAMES]);
        for message in [
            refuse_combine(0, &all, 0).unwrap(),
            refuse_cut(&all).unwrap(),
            empty_result(CsgOperation::Subtract, &long, &long),
            too_detailed(&long, &long, &TooDetailed::Faces { faces: 1, limit: 0 }),
            unusable_shape(&long),
            working(CsgOperation::Intersect, &long, &long),
        ] {
            assert!(message.chars().count() < 400 && message.contains(&cut), "{message}");
        }
    }

    #[test]
    fn a_cut_names_the_object_without_a_shape() {
        assert_eq!(refuse_cut(&[]), None);
        assert_eq!(refuse_cut(&names(&["Lamp"])).unwrap(), "\"Lamp\" has no shape of its own. Lights and imported models cannot be used.");
    }

    fn cube(x: f32, size: f32) -> CsgMesh<()> {
        bevy_mesh_to_csg(&Mesh::from(Cuboid::from_length(size)), &Transform::from_xyz(x, 0.0, 0.0)).unwrap()
    }

    /// What is enclosed: the signed cones from the origin to each face. A wrong side of a
    /// face, a face too many or one too few all change it.
    fn volume(mesh: &CsgMesh<()>) -> f32 {
        let Ok((_, data)) = csg_to_bevy_mesh(mesh) else { return 0.0 };
        let at = |i: &u32| Vec3::from(data.positions[*i as usize]);
        data.indices.chunks(3).map(|t| at(&t[0]).dot(at(&t[1]).cross(at(&t[2]))) / 6.0).sum()
    }

    fn check(name: &str, a: &CsgMesh<()>, b: &CsgMesh<()>, operation: CsgOperation, wanted: f32) {
        let got = volume(&perform_csg(a, b, operation).unwrap());
        assert!((got - wanted).abs() <= 0.02 + 1e-4 * wanted.abs(), "{name}, {operation:?}: {got}, not {wanted}");
    }

    /// The torus of the editor, made larger. An object in its hole is not inside it.
    #[test]
    fn an_object_in_the_hole_of_a_ring_stays_whole() {
        use CsgOperation::{Intersect, Subtract, Union};
        for scale in [4.0, 6.0, 7.0, 8.0, 20.0] {
            let ring = bevy_mesh_to_csg(&Mesh::from(Torus::new(0.15, 0.5)), &Transform::from_scale(Vec3::splat(scale))).unwrap();
            let (box_, whole) = (cube(0.0, 1.0), volume(&ring));
            let name = format!("ring of scale {scale}");
            check(&name, &box_, &ring, Subtract, 1.0);
            check(&name, &ring, &box_, Subtract, whole);
            check(&name, &box_, &ring, Union, whole + 1.0);
            check(&name, &box_, &ring, Intersect, 0.0);
        }
    }

    #[test]
    fn a_shape_inside_the_other_is_found_from_both_sides() {
        use CsgOperation::{Intersect, Subtract};
        let ball = bevy_mesh_to_csg(&Sphere::new(5.0).mesh().uv(32, 18), &Transform::default()).unwrap();
        let (small, whole) = (cube(0.0, 1.0), volume(&ball));
        check("cube in a ball", &small, &ball, Subtract, 0.0);
        check("cube in a ball", &small, &ball, Intersect, 1.0);
        check("ball around a cube", &ball, &small, Subtract, whole - 1.0);
        check("ball around a cube", &ball, &small, Intersect, 1.0);
        // The surfaces meet.
        check("cubes", &cube(0.0, 2.0), &cube(1.0, 2.0), Intersect, 4.0);
        check("cubes", &cube(0.0, 2.0), &cube(1.0, 2.0), Subtract, 4.0);
        check("cube at the edge of a ball", &cube(5.0, 1.0), &ball, Subtract, 1.0 - volume(&perform_csg(&cube(5.0, 1.0), &ball, Intersect).unwrap()));
    }

    /// 130,000 faces. The box of the terrain is around the cube, and no face comes near it.
    #[test]
    fn a_cube_in_a_valley_stays_whole_at_once() {
        use crate::core::terrain::build_terrain_mesh;
        const SIDE: u32 = 256;
        let heights: Vec<f32> = (0..SIDE * SIDE)
            .map(|i| {
                let (x, z) = ((i % SIDE) as f32 / 255.0 - 0.5, (i / SIDE) as f32 / 255.0 - 0.5);
                40.0 * (x * x + z * z)
            })
            .collect();
        let terrain = bevy_mesh_to_csg(&build_terrain_mesh(&heights, SIDE, 50.0), &Transform::default()).unwrap();
        let bounds = terrain.bounding_box();
        let floating = |y: f32| bevy_mesh_to_csg(&Mesh::from(Cuboid::from_length(1.0)), &Transform::from_xyz(0.0, y, 0.0)).unwrap();
        let above = floating(bounds.mins.y + 5.0);
        assert!(bounds.maxs.y > bounds.mins.y + 6.0, "inert fixture: the cube is above the terrain");
        check("cube above a valley", &above, &terrain, CsgOperation::Subtract, 1.0);
        let kept = perform_csg(&terrain, &above, CsgOperation::Subtract).unwrap();
        assert_eq!(kept.polygons.len(), terrain.polygons.len());
    }

    #[test]
    fn shapes_that_would_block_the_tab_are_refused_before_the_cut() {
        use CsgOperation::{Intersect, Subtract, Union};
        let at = |mesh: Mesh, x| bevy_mesh_to_csg(&mesh, &Transform::from_xyz(x, 0.0, 0.0)).unwrap();
        let ball = |x, sectors, stacks| at(Sphere::new(1.0).mesh().uv(sectors, stacks), x);
        for operation in [Intersect, Subtract, Union] {
            match perform_csg(&ball(0.0, 80, 60), &ball(0.1, 80, 60), operation) {
                Err(TooDetailed::Faces { faces, limit }) => assert!(faces > limit && limit == 3_100, "{operation:?}"),
                other => panic!("{operation:?} was not refused: {} faces", other.unwrap().polygons.len()),
            }
        }
        // Few faces, and nearly all of them cross.
        let plates = |turn: f32| {
            let plate = Mesh::from(Cuboid::new(0.005, 2.0, 2.0));
            let faces: Vec<_> = (0..80)
                .flat_map(|i| {
                    let place = Transform::from_xyz(i as f32 * 0.02 - 0.8, 0.0, 0.0);
                    let turned = Transform::from_rotation(Quat::from_rotation_y(turn)) * place;
                    bevy_mesh_to_csg(&plate, &turned).unwrap().polygons
                })
                .collect();
            CsgMesh::from_polygons(&faces, None)
        };
        let crossed = (plates(0.0), plates(std::f32::consts::FRAC_PI_2));
        assert_eq!(perform_csg(&crossed.0, &crossed.1, Subtract).unwrap_err(), TooDetailed::Crossings);
        // Two of the most detailed shapes of the menu, side by side.
        let ring = |x| at(Mesh::from(Torus::new(0.15, 0.5)), x);
        assert!(perform_csg(&ring(0.0), &ring(0.2), Intersect).is_ok());
        assert!(perform_csg(&ring(0.0), &ring(0.05), Union).is_ok());
    }

    /// A negative scale turns the faces over. A cut must not see the shape inside out.
    #[test]
    fn a_mirrored_shape_is_cut_like_any_other() {
        use CsgOperation::{Intersect, Subtract, Union};
        let cube = |x: f32, size: f32, sign: f32| {
            let place = Transform::from_xyz(x, 0.0, 0.0).with_scale(Vec3::new(size * sign, size, size));
            bevy_mesh_to_csg(&Mesh::from(Cuboid::from_length(1.0)), &place).unwrap()
        };
        for (a, b) in [(1.0, -1.0), (-1.0, 1.0), (-1.0, -1.0)] {
            let name = format!("signs {a} and {b}");
            check(&name, &cube(0.0, 1.0, a), &cube(0.0, 3.0, b), Subtract, 0.0);
            check(&name, &cube(0.0, 1.0, a), &cube(0.0, 3.0, b), Intersect, 1.0);
            check(&name, &cube(0.0, 3.0, a), &cube(0.0, 1.0, b), Subtract, 26.0);
            check(&name, &cube(0.0, 2.0, a), &cube(1.0, 2.0, b), Subtract, 4.0);
            check(&name, &cube(0.0, 2.0, a), &cube(1.0, 2.0, b), Union, 12.0);
        }
    }

    /// Seen from a deep valley the terrain is nearly all around, but its upper side is outside.
    #[test]
    fn a_cube_in_a_deep_valley_stays_whole() {
        use crate::core::terrain::build_terrain_mesh;
        const SIDE: u32 = 64;
        let heights: Vec<f32> = (0..SIDE * SIDE)
            .map(|i| {
                let (x, z) = ((i % SIDE) as f32 / 63.0 - 0.5, (i / SIDE) as f32 / 63.0 - 0.5);
                400.0 * (x * x + z * z)
            })
            .collect();
        let terrain = bevy_mesh_to_csg(&build_terrain_mesh(&heights, SIDE, 50.0), &Transform::default()).unwrap();
        let bounds = terrain.bounding_box();
        let height = (bounds.maxs.y - bounds.mins.y) / 4.0;
        assert!(height > 10.0, "inert fixture: the valley is not deep");
        let place = Transform::from_xyz(0.0, bounds.mins.y + height, 0.0);
        let above = bevy_mesh_to_csg(&Mesh::from(Cuboid::from_length(1.0)), &place).unwrap();
        let around = above.bounding_box().center();
        let turns = crate::core::csg::winding(&terrain, [around.x.into(), around.y.into(), around.z.into()]);
        assert!(turns < -0.5, "inert fixture: {turns}");
        check("cube in a deep valley", &above, &terrain, CsgOperation::Subtract, 1.0);
    }

    #[test]
    fn a_shape_with_a_broken_number_is_refused() {
        let cube = Mesh::from(Cuboid::from_length(1.0));
        for x in [f32::NAN, f32::INFINITY] {
            assert!(bevy_mesh_to_csg(&cube, &Transform::from_xyz(x, 0.0, 0.0)).is_err(), "{x}");
        }
    }

    fn cut(a: (f32, f32), b: (f32, f32), operation: CsgOperation) -> Result<[f32; 2], String> {
        let (_, data) = csg_to_bevy_mesh(&perform_csg(&cube(a.0, a.1), &cube(b.0, b.1), operation).unwrap())?;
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
