//! Refuses models that would stop Bevy's glTF loader, or what runs after it.
//!
//! The loader indexes and unwraps what the file says. In a browser that is not an error
//! but the end of the engine, and a stored model reaches other people's browsers. So
//! everything the loader relies on is checked here first, with the parser it uses itself.
//!
//! The server applies the same rules before it stores a model
//! (`web/src/lib/projectAssets/inspectModel.ts`). `gltf_inspect_tests.rs` runs the real
//! loader on several thousand broken models; run it after every Bevy upgrade.

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};

use base64::Engine as _;
use gltf::json::accessor::{ComponentType, Type};
use gltf::json::animation::Property;
use gltf::json::mesh::{Primitive, Semantic};
use gltf::json::validation::Checked;
use gltf::json::{Accessor, Extras, Index, Root};

use super::scene_file::MAX_SCENE_ENTITIES;

/// Objects one model may add: as many as a whole scene.
pub const MAX_OBJECTS: usize = MAX_SCENE_ENTITIES;
/// Nodes inside nodes. The loader calls itself for each level, on a stack of 1 MB.
pub const MAX_DEPTH: usize = 128;
/// Vertices, indices and keyframes, counted each time they are used: a small file can use
/// the same data thousands of times.
pub const MAX_VALUES: u64 = 1 << 24;
/// Names and custom data, counted each time they are copied, in bytes.
pub const MAX_TEXT: u64 = 1 << 26;

type Check = Result<(), String>;

fn damaged<T>(what: impl std::fmt::Display) -> Result<T, String> {
    Err(format!("the model is damaged: {what}. Export it again"))
}

/// `bytes` is a whole GLB or JSON glTF file.
pub fn inspect(bytes: &[u8]) -> Check {
    let (json, binary) = if bytes.starts_with(b"glTF") {
        let glb = gltf::Glb::from_slice(bytes).or_else(|_| damaged("its parts do not fit its size"))?;
        (glb.json, glb.bin)
    } else {
        (Cow::Borrowed(bytes), None)
    };
    let root: Root = gltf::json::deserialize::from_slice(&json).or_else(|_| damaged("it is not valid glTF"))?;
    if let Some(name) = root.extensions_required.iter().find(|name| {
        !gltf::json::extensions::ENABLED_EXTENSIONS.contains(&name.as_str())
    }) {
        let name: String = name.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').take(64).collect();
        return Err(format!(
            "the model needs the glTF extension {name}, which is not supported. Export it without compression"
        ));
    }
    // The parser's own check indexes with these.
    let mut parts = root.meshes.iter().flat_map(|mesh| &mesh.primitives);
    if parts.any(|part| part.attributes.values().any(|index| index.value() >= root.accessors.len())) {
        return damaged("it is not valid glTF");
    }
    // Every index into the file's lists is in range after this, except in animations.
    let root = gltf::Document::from_json(root).or_else(|_| damaged("it is not valid glTF"))?.into_json();
    Inspector { buffers: decode_buffers(&root, binary.as_deref())?, root: &root, values: 0, text: 0 }.run()
}

/// The bytes of a `data:` address, spelled as the loader reads it.
fn data_uri(uri: &str) -> Result<Vec<u8>, String> {
    let decoded = percent_decode(uri.as_bytes());
    let Ok(uri) = std::str::from_utf8(&decoded) else {
        return damaged("the address of a file in it is not text");
    };
    let Some(data) = uri.strip_prefix("data:") else {
        return Err("the model needs other files that are not inside it. Export it as GLB and import that".into());
    };
    match data.split_once(',') {
        Some((kind, body)) if kind.ends_with(";base64") => base64::engine::general_purpose::STANDARD
            .decode(body)
            .or_else(|_| damaged("data in it cannot be decoded")),
        _ => damaged("data in it cannot be decoded"),
    }
}

fn percent_decode(bytes: &[u8]) -> Vec<u8> {
    let hex = |byte: Option<&u8>| byte.and_then(|b| (*b as char).to_digit(16));
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        match (bytes[at], hex(bytes.get(at + 1)), hex(bytes.get(at + 2))) {
            (b'%', Some(high), Some(low)) => {
                out.push((high * 16 + low) as u8);
                at += 3;
            }
            (byte, ..) => {
                out.push(byte);
                at += 1;
            }
        }
    }
    out
}

fn decode_buffers<'a>(root: &Root, binary: Option<&'a [u8]>) -> Result<Vec<Cow<'a, [u8]>>, String> {
    root.buffers
        .iter()
        .map(|buffer| match (&buffer.uri, binary) {
            (Some(uri), _) => data_uri(uri).map(Cow::Owned),
            (None, Some(binary)) => Ok(Cow::Borrowed(binary)),
            (None, None) => damaged("its binary data is missing"),
        })
        .collect()
}

fn text_len(name: &Option<String>, extras: &Extras) -> u64 {
    (name.as_ref().map_or(0, String::len) + extras.as_ref().map_or(0, |extras| extras.get().len())) as u64
}

const ANY_NUMBER: &[ComponentType] =
    &[ComponentType::F32, ComponentType::I8, ComponentType::U8, ComponentType::I16, ComponentType::U16];

struct Inspector<'a> {
    root: &'a Root,
    buffers: Vec<Cow<'a, [u8]>>,
    values: u64,
    text: u64,
}

impl Inspector<'_> {
    fn run(&mut self) -> Check {
        let root = self.root;
        for (count, what) in [
            (root.nodes.len(), "nodes"),
            (root.meshes.iter().map(|mesh| mesh.primitives.len()).sum(), "mesh parts"),
            (root.meshes.len(), "meshes"),
            (root.materials.len(), "materials"),
            (root.textures.len(), "textures"),
            (root.images.len(), "images"),
            (root.skins.len(), "skeletons"),
            (root.animations.len(), "animations"),
        ] {
            if count > MAX_OBJECTS {
                return Err(format!("the model has {count} {what}. The most is {MAX_OBJECTS}"));
            }
        }
        self.views_and_accessors()?;
        self.images()?;
        self.meshes()?;
        self.skins()?;
        self.animations()?;
        self.scenes()
    }

    /// Count data that the loader copies.
    fn uses(&mut self, count: u64) -> Check {
        self.values = self.values.saturating_add(count);
        if self.values > MAX_VALUES {
            return Err(format!(
                "the model is too detailed. The most is {MAX_VALUES} vertices, indices and keyframes together"
            ));
        }
        Ok(())
    }

    fn copies_text(&mut self, bytes: u64) -> Check {
        self.text = self.text.saturating_add(bytes);
        if self.text > MAX_TEXT {
            return Err("the names and custom data in the model are too long. Shorten them and export it again".into());
        }
        Ok(())
    }

    /// Everything lies inside its buffer, and no element reaches past the step to the next.
    fn views_and_accessors(&self) -> Check {
        for (index, view) in self.root.buffer_views.iter().enumerate() {
            let end = view.byte_offset.map_or(0, |offset| offset.0).checked_add(view.byte_length.0);
            if end.is_none_or(|end| end > self.buffers[view.buffer.value()].len() as u64) {
                return damaged(format_args!("block {index} of its data reaches past the end"));
            }
        }
        for (index, accessor) in self.root.accessors.iter().enumerate() {
            let size = element_size(accessor);
            let mut fits = accessor.count.0 > 0;
            if let Some(view) = accessor.buffer_view {
                fits &= self.fits(view, accessor.byte_offset.map_or(0, |offset| offset.0), size, accessor.count.0);
            }
            if let Some(sparse) = &accessor.sparse {
                let Checked::Valid(kind) = sparse.indices.component_type else { return damaged("a list in it") };
                fits &= self.fits(sparse.indices.buffer_view, sparse.indices.byte_offset.0, kind.0.size() as u64, sparse.count.0)
                    && self.fits(sparse.values.buffer_view, sparse.values.byte_offset.0, size, sparse.count.0);
            }
            if !fits {
                return damaged(format_args!("list {index} of its data is empty or reaches past the end"));
            }
        }
        Ok(())
    }

    fn fits(&self, view: Index<gltf::json::buffer::View>, offset: u64, size: u64, count: u64) -> bool {
        let view = &self.root.buffer_views[view.value()];
        let stride = view.byte_stride.map_or(size, |stride| stride.0 as u64);
        stride >= size
            && count
                .checked_sub(1)
                .and_then(|before_last| before_last.checked_mul(stride))
                .and_then(|start| start.checked_add(offset)?.checked_add(size))
                .is_some_and(|end| end <= view.byte_length.0)
    }

    /// Images are cut out of the data or decoded from their address without a check.
    fn images(&self) -> Check {
        for (index, image) in self.root.images.iter().enumerate() {
            match (&image.buffer_view, &image.uri) {
                (Some(_), _) if image.mime_type.is_some() => {}
                (None, Some(uri)) => {
                    data_uri(uri)?;
                }
                _ => return damaged(format_args!("image {index} has no data or no type")),
            }
        }
        Ok(())
    }

    /// The accessor holds what the loader will read from it as.
    fn is(&self, index: Index<Accessor>, shape: Type, kinds: &[ComponentType]) -> bool {
        let accessor = &self.root.accessors[index.value()];
        accessor.type_ == Checked::Valid(shape)
            && matches!(accessor.component_type, Checked::Valid(kind) if kinds.contains(&kind.0))
    }

    fn count(&self, index: Index<Accessor>) -> u64 {
        self.root.accessors[index.value()].count.0
    }

    fn meshes(&mut self) -> Check {
        let root = self.root;
        let mut skinned = HashMap::new();
        for node in &root.nodes {
            if let Some(mesh) = node.mesh {
                if *skinned.entry(mesh.value()).or_insert(node.skin.is_some()) != node.skin.is_some() {
                    return damaged(format_args!("mesh {} is used both with a skeleton and without", mesh.value()));
                }
            }
        }
        for (index, mesh) in root.meshes.iter().enumerate() {
            let is_skinned = skinned.get(&index) == Some(&true);
            for part in &mesh.primitives {
                self.primitive(part, is_skinned).map_err(|problem| {
                    format!("mesh {index} in the model cannot be used: {problem}. Export the model again")
                })?;
                self.copies_text(text_len(&mesh.name, &mesh.extras) + self.part_text(part))?;
            }
        }
        Ok(())
    }

    fn part_text(&self, part: &Primitive) -> u64 {
        let material = part.material.map(|index| &self.root.materials[index.value()]);
        text_len(&None, &part.extras) + material.map_or(0, |material| text_len(&material.name, &material.extras))
    }

    fn primitive(&mut self, part: &Primitive, skinned: bool) -> Check {
        use ComponentType::{F32, U16, U32, U8};
        let attribute = |semantic| part.attributes.get(&Checked::Valid(semantic)).copied();
        let plain = |index: Index<Accessor>| !self.root.accessors[index.value()].normalized;
        let Some(positions) = attribute(Semantic::Positions).filter(|p| self.is(*p, Type::Vec3, &[F32]) && plain(*p))
        else {
            return Err("it has no usable vertices".into());
        };
        let vertices = self.count(positions);
        if part.attributes.values().any(|index| self.count(*index) != vertices) {
            return Err("some vertices have no texture position, normal, colour or bone".into());
        }
        let normals = attribute(Semantic::Normals);
        if normals.is_some_and(|n| !self.is(n, Type::Vec3, &[F32]) || !plain(n))
            || attribute(Semantic::Tangents).is_some_and(|t| !self.is(t, Type::Vec4, &[F32]) || !plain(t))
        {
            return Err("its normals or tangents are of the wrong type".into());
        }
        if skinned {
            let joints = attribute(Semantic::Joints(0));
            let weights = attribute(Semantic::Weights(0));
            if !joints.is_some_and(|j| self.is(j, Type::Vec4, &[U8, U16]) && plain(j))
                || !weights.is_some_and(|w| {
                    if plain(w) { self.is(w, Type::Vec4, &[F32]) } else { self.is(w, Type::Vec4, &[U8, U16]) }
                })
            {
                return Err("it has a skeleton, but its vertices are not tied to bones".into());
            }
        }

        let lists = part.attributes.len() as u64;
        self.uses(vertices.saturating_mul(lists))?;
        for target in part.targets.iter().flatten() {
            let moved: Vec<_> = [target.positions, target.normals, target.tangents].into_iter().flatten().collect();
            if moved.is_empty()
                || moved.iter().any(|t| !self.is(*t, Type::Vec3, &[F32]) || self.count(*t) != vertices)
            {
                return Err("a shape key does not match its vertices".into());
            }
            // Each is stored as three vectors, whichever it has.
            self.uses(vertices.saturating_mul(3))?;
        }

        let Some(indices) = part.indices else { return Ok(()) };
        if !self.is(indices, Type::Scalar, &[U8, U16, U32]) || self.root.accessors[indices.value()].sparse.is_some() {
            return Err("its triangles are stored in a way that is not supported".into());
        }
        let count = self.count(indices);
        self.uses(count)?;
        if normals.is_none() {
            if part.targets.as_ref().is_some_and(|targets| !targets.is_empty()) {
                return Err("it has shape keys but no normals".into());
            }
            // To make up normals, the loader stores every vertex once for each triangle.
            self.uses(count.saturating_mul(lists + 1))?;
        }
        if self.highest_index(indices) >= vertices {
            return Err("a triangle uses a vertex that does not exist".into());
        }
        Ok(())
    }

    /// `views_and_accessors` has checked that every index is inside its buffer.
    fn highest_index(&self, index: Index<Accessor>) -> u64 {
        let accessor = &self.root.accessors[index.value()];
        // `accessor_validate_hook` refuses a list that is not sparse and has no view.
        let Some(view) = accessor.buffer_view.map(|view| &self.root.buffer_views[view.value()]) else { return u64::MAX };
        let size = element_size(accessor) as usize;
        let stride = view.byte_stride.map_or(size, |stride| stride.0);
        let start = view.byte_offset.map_or(0, |o| o.0) + accessor.byte_offset.map_or(0, |o| o.0);
        self.buffers[view.buffer.value()][start as usize..]
            .chunks(stride)
            .take(accessor.count.0 as usize)
            .map(|bytes| bytes[..size].iter().rev().fold(0, |value, byte| value << 8 | u64::from(*byte)))
            .max()
            .unwrap_or(u64::MAX)
    }

    fn skins(&mut self) -> Check {
        for (index, skin) in self.root.skins.iter().enumerate() {
            let joints = skin.joints.len() as u64;
            self.uses(joints)?;
            if let Some(matrices) = skin.inverse_bind_matrices {
                if !self.is(matrices, Type::Mat4, &[ComponentType::F32]) || self.count(matrices) < joints {
                    return damaged(format_args!("skeleton {index} does not match its bones"));
                }
                self.uses(self.count(matrices).saturating_mul(4))?;
            }
        }
        Ok(())
    }

    /// The parser does not check where animations point.
    fn animations(&mut self) -> Check {
        for (index, animation) in self.root.animations.iter().enumerate() {
            for channel in &animation.channels {
                let sampler = animation.samplers.get(channel.sampler.value());
                let (Some(sampler), Checked::Valid(property)) = (sampler, channel.target.path) else {
                    return damaged(format_args!("animation {index} moves nothing"));
                };
                let (shape, kinds) = match property {
                    Property::Translation | Property::Scale => (Type::Vec3, &[ComponentType::F32][..]),
                    Property::Rotation => (Type::Vec4, ANY_NUMBER),
                    Property::MorphTargetWeights => (Type::Scalar, ANY_NUMBER),
                };
                if channel.target.node.value() >= self.root.nodes.len()
                    || !self.is(sampler.input, Type::Scalar, &[ComponentType::F32])
                    || !self.is(sampler.output, shape, kinds)
                {
                    return damaged(format_args!("animation {index} does not match what it moves"));
                }
                self.uses(self.count(sampler.input).saturating_add(self.count(sampler.output)))?;
            }
        }
        Ok(())
    }

    /// Each scene is a tree, and holds the bones of its own skeletons.
    fn scenes(&mut self) -> Check {
        let root = self.root;
        let mut objects = 0;
        for scene in &root.scenes {
            objects += 1;
            let mut seen = HashSet::new();
            let mut skins = HashSet::new();
            let mut open: Vec<_> = scene.nodes.iter().map(|node| (node.value(), 1, 0)).collect();
            while let Some((index, depth, path_text)) = open.pop() {
                if !seen.insert(index) {
                    return damaged(format_args!("node {index} is in more than one place"));
                }
                if depth > MAX_DEPTH {
                    return Err(format!("the model has nodes more than {MAX_DEPTH} levels deep. Make it flatter"));
                }
                let node = &root.nodes[index];
                // The loader keeps the names of a node's parents with each node.
                let path_text = path_text + node.name.as_ref().map_or(0, String::len) as u64;
                self.copies_text(path_text)?;
                objects += 1;
                let light = node.extensions.as_ref().is_some_and(|e| e.khr_lights_punctual.is_some());
                objects += usize::from(light);
                if let Some(mesh) = node.mesh.map(|mesh| &root.meshes[mesh.value()]) {
                    objects += mesh.primitives.len();
                    if objects <= MAX_OBJECTS {
                        for part in &mesh.primitives {
                            self.copies_text(text_len(&mesh.name, &mesh.extras) + self.part_text(part))?;
                            if let Some(skin) = node.skin {
                                skins.insert(skin.value());
                                self.uses(root.skins[skin.value()].joints.len() as u64)?;
                            }
                        }
                    }
                }
                if objects > MAX_OBJECTS {
                    return Err(format!(
                        "the model has more than {MAX_OBJECTS} objects. Join meshes, or split it into several models"
                    ));
                }
                open.extend(node.children.iter().flatten().map(|child| (child.value(), depth + 1, path_text)));
            }
            for skin in skins {
                if root.skins[skin].joints.iter().any(|joint| !seen.contains(&joint.value())) {
                    return damaged(format_args!("a bone of skeleton {skin} is not in the scene"));
                }
            }
        }
        Ok(())
    }
}

fn element_size(accessor: &Accessor) -> u64 {
    match (&accessor.component_type, &accessor.type_) {
        (Checked::Valid(kind), Checked::Valid(shape)) => (kind.0.size() * shape.multiplicity()) as u64,
        // Refused by the parser.
        _ => u64::MAX,
    }
}

#[cfg(test)]
#[path = "gltf_inspect_tests.rs"]
mod gltf_inspect_tests;
