//! The part of `gltf_inspect` that checks animations.

use std::collections::{HashMap, HashSet};

use gltf::json::accessor::{ComponentType, Type};
use gltf::json::animation::{Interpolation, Property};
use gltf::json::validation::Checked;

use super::{damaged, refuse, Check, Inspector};

const ANY_NUMBER: &[ComponentType] =
    &[ComponentType::F32, ComponentType::I8, ComponentType::U8, ComponentType::I16, ComponentType::U16];

struct ShapeKeys {
    /// How many each node has.
    of_node: Vec<usize>,
    /// The nodes whose names, from the root down, are also those of a node with another number.
    ambiguous: HashSet<usize>,
}

impl Inspector<'_> {
    /// The parser does not check where animations point, and `load_gltf` unwraps it.
    pub(super) fn animations(&mut self) -> Check {
        // Only what the parser knows can be loaded; an extension may be the reason.
        let names = self.names;
        let unknown = || match names.blame() {
            Err(refusal) if refusal.code == "extension" => Err(refusal),
            _ => damaged("animation", "an animation does not match what it moves"),
        };
        let mut shape_keys = None;
        for animation in &self.root.animations {
            for channel in &animation.channels {
                let sampler = animation.samplers.get(channel.sampler.value());
                let (Some(sampler), Checked::Valid(property)) = (sampler, channel.target.path) else {
                    return unknown();
                };
                let (shape, kinds) = match property {
                    Property::Translation | Property::Scale => (Type::Vec3, &[ComponentType::F32][..]),
                    Property::Rotation => (Type::Vec4, ANY_NUMBER),
                    Property::MorphTargetWeights => (Type::Scalar, ANY_NUMBER),
                };
                let node = channel.target.node.value();
                if node >= self.root.nodes.len()
                    || !self.is(sampler.input, Type::Scalar, &[ComponentType::F32])
                    || !self.is(sampler.output, shape, kinds)
                {
                    return unknown();
                }
                // Before the keyframes are read: channels can share them.
                self.uses(self.count(sampler.input).saturating_add(self.count(sampler.output)))?;
                if property == Property::MorphTargetWeights {
                    let shape_keys = shape_keys.get_or_insert_with(|| self.all_shape_keys());
                    self.weights(sampler, node, shape_keys)?;
                }
            }
        }
        Ok(())
    }

    /// Each keyframe holds one weight for each shape key of the node. When two animations
    /// disagree about how many there are, `WeightsCurveEvaluator::combine` of
    /// `bevy_animation` panics while they play.
    fn weights(&self, sampler: &gltf::json::animation::Sampler, node: usize, shape_keys: &ShapeKeys) -> Check {
        // `WideCubicKeyframeCurve` reads past its values at the end of the animation, in
        // every file.
        if sampler.interpolation == Checked::Valid(Interpolation::CubicSpline) {
            return refuse(
                "smooth_shape_keys",
                "the model has a smooth animation of shape keys, which is not supported. \
                 Export its animations with linear keyframes",
            );
        }
        let own = shape_keys.of_node[node] as u64;
        if own == 0 {
            return refuse(
                "no_shape_keys",
                "an animation in the model moves the shape keys of an object that has none. \
                 Remove that part of the animation, and export the model again",
            );
        }
        if Some(self.count(sampler.output)) != self.count(sampler.input).checked_mul(own) {
            return damaged("animated_shape_keys", "an animation does not match the shape keys it moves");
        }
        // `ChunkedUnevenCore::new_width_inferred` drops the keyframes whose time it has
        // already or cannot use, and spreads their weights over the others.
        let input = &self.root.accessors[sampler.input.value()];
        if let Some(view) = input.buffer_view {
            let offset = input.byte_offset.map_or(0, |offset| offset.0);
            let mut times = self.elements(view, offset, 4, input.count.0).map(|time| {
                f32::from_le_bytes([time[0], time[1], time[2], time[3]])
            });
            let mut last = f32::NEG_INFINITY;
            // The first can be minus infinity, which is not larger than itself.
            if !times.all(|time| std::mem::replace(&mut last, time) < time && time.is_finite()) {
                return damaged("key_times", "the keyframes of an animation are not in order");
            }
        }
        // Bevy finds what to move by its name and those of its parents. Where there are no
        // shape keys, `commit` fails and leaves the weights behind for the next object.
        if shape_keys.ambiguous.contains(&node) {
            return refuse(
                "same_name",
                "two objects in the model have the same name and different shape keys. Give them different names",
            );
        }
        Ok(())
    }

    /// Worked out once: many channels can move many objects of the same name. `scenes` has
    /// checked the trees.
    fn all_shape_keys(&self) -> ShapeKeys {
        let of_mesh: Vec<usize> = self
            .root
            .meshes
            .iter()
            .map(|mesh| mesh.primitives.iter().map(|part| part.targets.as_ref().map_or(0, Vec::len)).max().unwrap_or(0))
            .collect();
        // `load_node` gives each node with a mesh as many weights as its part with the most.
        let of_node: Vec<usize> =
            self.root.nodes.iter().map(|node| node.mesh.map_or(0, |mesh| of_mesh[mesh.value()])).collect();
        // Each path is the names from the root down: the number of its parent's, and a name.
        let mut paths = HashMap::new();
        // For each path, the shape keys of its first object, and whether another differs.
        let mut keys = Vec::new();
        let mut places = Vec::new();
        for scene in &self.root.scenes {
            let mut open: Vec<_> = scene.nodes.iter().map(|node| (node.value(), None)).collect();
            while let Some((index, parent)) = open.pop() {
                let node = &self.root.nodes[index];
                // `node_name`.
                let name = node.name.clone().unwrap_or_else(|| format!("GltfNode{index}"));
                let next = paths.len();
                let path = *paths.entry((parent, name)).or_insert(next);
                if path == keys.len() {
                    keys.push((of_node[index], false));
                }
                keys[path].1 |= keys[path].0 != of_node[index];
                places.push((index, path));
                open.extend(node.children.iter().flatten().map(|child| (child.value(), Some(path))));
            }
        }
        let ambiguous = places.into_iter().filter(|(_, path)| keys[*path].1).map(|(index, _)| index).collect();
        ShapeKeys { of_node, ambiguous }
    }
}
