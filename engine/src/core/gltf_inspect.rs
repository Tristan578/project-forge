//! Refuses models that would stop Bevy's glTF loader, or what runs after it.
//!
//! The loader indexes and unwraps what the file says. In a browser that is not an error
//! but the end of the engine, and a stored model reaches other people's browsers. So is
//! running out of memory, of which the web build has 4 GB, or of its 1 MB stack. So
//! everything that Bevy relies on is checked here first, with the parser it uses itself.
//! Each check names the function in `bevy_gltf-0.19.1/src/loader/mod.rs` that needs it.
//!
//! The limits and the reasons are also in `gltf_cases.json`, which says of each broken
//! model what Bevy does with it. The server has the same checks, tested with the same file
//! (`web/src/lib/projectAssets/inspectModel.ts`). `gltf_inspect_tests.rs` runs the real
//! loader; run it after every Bevy upgrade.

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};

use base64::Engine as _;
use gltf::json::accessor::{ComponentType, Type};
use gltf::json::animation::{Interpolation, Property};
use gltf::json::mesh::{Mode, Primitive, Semantic};
use gltf::json::validation::Checked;
use gltf::json::{Accessor, Extras, Index, Root};

use super::image_inspect::{inspect_image, refuse, Refusal};
use super::scene_file::MAX_SCENE_ENTITIES;

/// Objects one model may add: as many as a whole scene.
pub const MAX_OBJECTS: usize = MAX_SCENE_ENTITIES;
/// Nodes inside nodes. The loader calls itself for each level.
pub const MAX_DEPTH: usize = 128;
/// Vertices, indices and keyframes, counted each time they are used: a small file can use
/// the same data thousands of times.
pub const MAX_VALUES: u64 = 1 << 24;
/// Names and custom data, counted each time they are copied, in bytes.
pub const MAX_TEXT: u64 = 1 << 26;
/// Pixels of all textures, about 512 MB. Each texture decodes its image again.
pub const MAX_PIXELS: u64 = 1 << 27;
/// Triangles around one point of a mesh that needs tangents: Bevy calls itself for each.
pub const MAX_FAN: u32 = 1024;
/// Shape keys of one mesh. `bevy_mesh::morph::MAX_MORPH_WEIGHTS`.
pub const MAX_SHAPE_KEYS: usize = 256;

type Check = Result<(), Refusal>;

/// A file that nobody can use as it is.
fn damaged<T>(code: &'static str, what: &str) -> Result<T, Refusal> {
    refuse(code, format!("the model is damaged: {what}. Export it again, or download it again"))
}

fn not_gltf<T>() -> Result<T, Refusal> {
    damaged("not_gltf", "it is not valid glTF")
}

/// `bytes` is a whole GLB or JSON glTF file, whose JSON has passed
/// `gltf_file::check_json_size`.
pub fn inspect(bytes: &[u8]) -> Check {
    let (json, binary) = if bytes.starts_with(b"glTF") {
        let glb = gltf::Glb::from_slice(bytes)
            .or_else(|_| damaged("file_size", "a part of the file is missing"))?;
        (glb.json, glb.bin)
    } else {
        (Cow::Borrowed(bytes), None)
    };
    // `Gltf::from_slice` in `load_gltf`.
    let Ok(root) = gltf::json::deserialize::from_slice::<Root>(&json) else {
        return match serde_json::from_slice::<ExtensionNames>(&json) {
            Ok(names) => names.blame(),
            Err(_) => not_gltf(),
        };
    };
    let names = ExtensionNames { used: root.extensions_used.clone(), required: root.extensions_required.clone() };
    if names.required.iter().any(|name| !gltf::json::extensions::ENABLED_EXTENSIONS.contains(&name.as_str())) {
        return names.blame();
    }
    // The parser's own check indexes with these.
    let mut parts = root.meshes.iter().flat_map(|mesh| &mesh.primitives);
    if parts.any(|part| part.attributes.values().any(|index| index.value() >= root.accessors.len())) {
        return not_gltf();
    }
    // Every index into the file's lists is in range after this, except in animations.
    let Ok(document) = gltf::Document::from_json(root) else { return names.blame() };
    let root = document.into_json();
    let buffers = decode_buffers(&root, binary.as_deref())?;
    Inspector { buffers, root: &root, names: &names, values: 0, text: 0 }.run()
}

#[derive(serde::Deserialize)]
struct ExtensionNames {
    #[serde(default, rename = "extensionsUsed")]
    used: Vec<String>,
    #[serde(default, rename = "extensionsRequired")]
    required: Vec<String>,
}

impl ExtensionNames {
    /// The reason for a file that the parser refuses. An extension can change what the rest
    /// of the file means, and exporting the same again would not help.
    fn blame(&self) -> Check {
        let advice = |name: &str| {
            Some(match name {
                "EXT_texture_webp" | "EXT_texture_avif" | "MSFT_texture_dds" => "Use PNG or JPEG textures, and export it again",
                "KHR_draco_mesh_compression" | "EXT_meshopt_compression" | "KHR_meshopt_compression"
                | "KHR_mesh_quantization" => "Export it without compression",
                "KHR_materials_pbrSpecularGlossiness" => "Convert its materials to metallic-roughness, and export it again",
                "KHR_animation_pointer" => "Export it with animations of position, rotation, scale and shape keys only",
                _ => return None,
            })
        };
        let unknown = |name: &&String| !gltf::json::extensions::ENABLED_EXTENSIONS.contains(&name.as_str());
        let Some(name) = (self.required.iter().find(unknown))
            .or_else(|| self.used.iter().find(|name| advice(name).is_some()))
        else {
            return not_gltf();
        };
        let shown: String = name.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').take(64).collect();
        let advice = advice(name).unwrap_or("Export it without that extension");
        refuse("extension", format!("the model needs the glTF extension {shown}, which is not supported. {advice}"))
    }
}

/// A `data:` address, read as `DataUri::parse` does: its type, and its bytes.
fn data_uri(uri: &str) -> Result<(String, Vec<u8>), Refusal> {
    let decoded = percent_decode(uri.as_bytes());
    // `load_image` and `load_buffers` unwrap this.
    let Ok(uri) = std::str::from_utf8(&decoded) else {
        return damaged("address", "the address of a file in it is not text");
    };
    let Some(data) = uri.strip_prefix("data:") else {
        return refuse(
            "other_files",
            "the model needs other files that are not inside it. Export it as GLB and import that",
        );
    };
    let undecodable = || damaged("undecodable", "a part of its data cannot be decoded");
    let Some((kind, body)) = data.split_once(',') else { return undecodable() };
    let Some(kind) = kind.strip_suffix(";base64") else { return undecodable() };
    match base64::engine::general_purpose::STANDARD.decode(body) {
        Ok(bytes) => Ok((kind.to_string(), bytes)),
        Err(_) => undecodable(),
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

/// The same as `load_buffers`, which copies the binary part for every buffer without an
/// address. The format allows one of those.
fn decode_buffers<'a>(root: &Root, binary: Option<&'a [u8]>) -> Result<Vec<Cow<'a, [u8]>>, Refusal> {
    const MISSING: &str = "its binary data is missing";
    if root.buffers.iter().filter(|buffer| buffer.uri.is_none()).count() > 1 {
        return damaged("no_binary", MISSING);
    }
    root.buffers
        .iter()
        .map(|buffer| match (&buffer.uri, binary) {
            (Some(uri), _) => match data_uri(uri)? {
                (kind, data) if ["application/octet-stream", "application/gltf-buffer"].contains(&kind.as_str()) => {
                    Ok(Cow::Owned(data))
                }
                _ => damaged("undecodable", "a part of its data cannot be decoded"),
            },
            (None, Some(binary)) => Ok(Cow::Borrowed(binary)),
            (None, None) => damaged("no_binary", MISSING),
        })
        .collect()
}

fn text_len(name: &Option<String>, extras: &Extras) -> u64 {
    (name.as_ref().map_or(0, String::len) + extras.as_ref().map_or(0, |extras| extras.get().len())) as u64
}

/// The next step for a model that is too large.
const FEWER: &str = "Join or remove some, or split it into several models";

const ANY_NUMBER: &[ComponentType] =
    &[ComponentType::F32, ComponentType::I8, ComponentType::U8, ComponentType::I16, ComponentType::U16];

struct Inspector<'a> {
    root: &'a Root,
    names: &'a ExtensionNames,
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
                return refuse(
                    "count",
                    format!("the model has {count} {what}, and the most is {MAX_OBJECTS}. {FEWER}"),
                );
            }
        }
        self.views_and_accessors()?;
        self.textures()?;
        self.meshes()?;
        self.skins()?;
        self.scenes()?;
        self.animations()
    }

    /// Count data that the loader copies.
    fn uses(&mut self, count: u64) -> Check {
        self.values = self.values.saturating_add(count);
        if self.values > MAX_VALUES {
            return refuse(
                "detail",
                format!(
                    "the model is too detailed. The most is {MAX_VALUES} vertices, indices and keyframes together. \
                     Reduce its vertices or keyframes, or split it into several models"
                ),
            );
        }
        Ok(())
    }

    fn copies_text(&mut self, bytes: u64) -> Check {
        self.text = self.text.saturating_add(bytes);
        if self.text > MAX_TEXT {
            return refuse("text", "the names and custom data in the model are too long. Shorten them and export it again");
        }
        Ok(())
    }

    /// `load_image` slices a view, and the readers of `gltf` slice accessors, without a
    /// check. Everything lies inside its buffer, and no element reaches past the step to the next.
    fn views_and_accessors(&self) -> Check {
        for view in &self.root.buffer_views {
            let end = view.byte_offset.map_or(0, |offset| offset.0).checked_add(view.byte_length.0);
            if end.is_none_or(|end| end > self.buffers[view.buffer.value()].len() as u64) {
                return data_missing();
            }
        }
        for accessor in &self.root.accessors {
            let size = element_size(accessor);
            let mut fits = accessor.count.0 > 0;
            if let Some(view) = accessor.buffer_view {
                fits &= self.fits(view, accessor.byte_offset.map_or(0, |offset| offset.0), size, accessor.count.0);
            }
            if let Some(sparse) = &accessor.sparse {
                let Checked::Valid(kind) = sparse.indices.component_type else { return data_missing() };
                fits &= self.fits(sparse.indices.buffer_view, sparse.indices.byte_offset.0, kind.0.size() as u64, sparse.count.0)
                    && self.fits(sparse.values.buffer_view, sparse.values.byte_offset.0, size, sparse.count.0);
            }
            if !fits {
                return data_missing();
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

    /// `load_image` cuts an image out of the data without a check, and decodes it without a
    /// limit, once for each texture.
    fn textures(&self) -> Check {
        let mut pixels_of = HashMap::new();
        let mut total = 0;
        for texture in &self.root.textures {
            let index = texture.source.value();
            let pixels = match pixels_of.get(&index) {
                Some(pixels) => *pixels,
                None => self.pixels(&self.root.images[index])?,
            };
            pixels_of.insert(index, pixels);
            total += pixels;
            if total > MAX_PIXELS {
                return refuse(
                    "pixels",
                    "the textures in the model are too large together. Make them smaller, or use fewer",
                );
            }
        }
        Ok(())
    }

    fn pixels(&self, image: &gltf::json::Image) -> Result<u64, Refusal> {
        let declared = image.mime_type.as_ref().map(|kind| kind.0.clone());
        let (kind, bytes) = match (&image.buffer_view, &image.uri, declared) {
            (Some(view), _, Some(kind)) => {
                let view = &self.root.buffer_views[view.value()];
                let start = view.byte_offset.map_or(0, |offset| offset.0 as usize);
                let bytes = &self.buffers[view.buffer.value()][start..start + view.byte_length.0 as usize];
                (kind, Cow::Borrowed(bytes))
            }
            (None, Some(uri), declared) => {
                let (kind, bytes) = data_uri(uri)?;
                (declared.unwrap_or(kind), Cow::Owned(bytes))
            }
            _ => return damaged("image_missing", "an image has no data or no type"),
        };
        let kind = kind.to_ascii_lowercase();
        if !["image/png", "image/jpeg"].contains(&kind.as_str()) {
            let shown: String =
                kind.chars().filter(|c| c.is_ascii_alphanumeric() || "/+-.".contains(*c)).take(40).collect();
            return refuse(
                "image_type",
                format!("a texture in the model is of the type {shown}. Use PNG or JPEG textures, and export it again"),
            );
        }
        inspect_image(&bytes, &kind)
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
                    // Bevy picks the shader by the mesh and the data for it by the object. When
                    // they disagree, the GPU refuses it, and drawing can stop for good.
                    return refuse(
                        "shared_mesh",
                        "the model uses one mesh both with a skeleton and without. Give each its own copy of the mesh",
                    );
                }
            }
        }
        let unusable = |problem: Refusal| Refusal {
            code: problem.code,
            text: format!("a mesh in the model cannot be used: {}. Export the model again", problem.text),
        };
        for (index, mesh) in root.meshes.iter().enumerate() {
            let is_skinned = skinned.get(&index) == Some(&true);
            for part in &mesh.primitives {
                self.primitive(part, is_skinned).map_err(unusable)?;
                self.size_of(part)?;
                self.copies_text(text_len(&mesh.name, &mesh.extras) + self.part_text(part))?;
            }
        }
        Ok(())
    }

    /// The most shape keys that a part of the mesh has. `load_node` gives each node with
    /// this mesh as many weights.
    fn shape_keys(&self, mesh: Index<gltf::json::Mesh>) -> usize {
        let parts = &self.root.meshes[mesh.value()].primitives;
        parts.iter().map(|part| part.targets.as_ref().map_or(0, Vec::len)).max().unwrap_or(0)
    }

    fn part_text(&self, part: &Primitive) -> u64 {
        let material = part.material.map(|index| &self.root.materials[index.value()]);
        text_len(&None, &part.extras) + material.map_or(0, |material| text_len(&material.name, &material.extras))
    }

    /// What `load_gltf` builds from the part must fit together. The reasons are completed
    /// in `meshes`.
    fn primitive(&self, part: &Primitive, skinned: bool) -> Check {
        use ComponentType::{F32, U16, U32, U8};
        let attribute = |semantic| part.attributes.get(&Checked::Valid(semantic)).copied();
        let plain = |index: Index<Accessor>| !self.root.accessors[index.value()].normalized;
        // `primitive_topology` knows only the others.
        if matches!(part.mode, Checked::Valid(Mode::LineLoop | Mode::TriangleFan)) {
            return refuse("mode", "it is stored as a line loop or a triangle fan, and has to be made of triangles");
        }
        // `load_node` reads their bounds, and `compute_flat_normals` expects this type.
        let Some(positions) = attribute(Semantic::Positions).filter(|p| self.is(*p, Type::Vec3, &[F32]) && plain(*p))
        else {
            return refuse("no_vertices", "it has no usable vertices");
        };
        let vertices = self.count(positions);
        // `duplicate_vertices` and `generate_tangents` index every list with every vertex.
        if part.attributes.values().any(|index| self.count(*index) != vertices) {
            return refuse("short_list", "some vertices have no texture position, normal, colour or bone");
        }
        // `convert_attribute` would leave them out, and `size_of` relies on them.
        let normals = attribute(Semantic::Normals);
        if normals.is_some_and(|n| !self.is(n, Type::Vec3, &[F32]) || !plain(n))
            || attribute(Semantic::Tangents).is_some_and(|t| !self.is(t, Type::Vec4, &[F32]) || !plain(t))
        {
            return refuse("normals", "its normals or tangents are of the wrong type");
        }
        // As with a shared mesh: the shader for a skeleton needs both.
        if skinned {
            let joints = attribute(Semantic::Joints(0));
            let weights = attribute(Semantic::Weights(0));
            if !joints.is_some_and(|j| self.is(j, Type::Vec4, &[U8, U16]) && plain(j))
                || !weights.is_some_and(|w| {
                    if plain(w) { self.is(w, Type::Vec4, &[F32]) } else { self.is(w, Type::Vec4, &[U8, U16]) }
                })
            {
                return refuse("no_bones", "it has a skeleton, but its vertices are not tied to bones");
            }
        }
        // On WebGL2, `MorphTargetImage::new` cuts them into as many rows as there are vertices.
        for target in part.targets.iter().flatten() {
            let moved: Vec<_> = [target.positions, target.normals, target.tangents].into_iter().flatten().collect();
            if moved.is_empty()
                || moved.iter().any(|t| !self.is(*t, Type::Vec3, &[F32]) || self.count(*t) != vertices)
            {
                return refuse("shape_key", "a shape key does not match its vertices");
            }
        }
        let Some(indices) = part.indices else { return Ok(()) };
        if !self.is(indices, Type::Scalar, &[U8, U16, U32]) || self.root.accessors[indices.value()].sparse.is_some() {
            return refuse("index_type", "its triangles are stored in a way that is not supported");
        }
        // `duplicate_vertices` would leave the shape keys as they are.
        if normals.is_none() && part.targets.as_ref().is_some_and(|targets| !targets.is_empty()) {
            return refuse("shape_key_normals", "it has shape keys but no normals");
        }
        if self.indices(indices).max().is_none_or(|highest| highest >= vertices) {
            return refuse("no_such_vertex", "a triangle uses a vertex that does not exist");
        }
        Ok(())
    }

    /// What the loader makes from a part that passed `primitive` must fit in memory.
    fn size_of(&mut self, part: &Primitive) -> Check {
        let has = |semantic| part.attributes.contains_key(&Checked::Valid(semantic));
        let positions = part.attributes[&Checked::Valid(Semantic::Positions)];
        let vertices = self.count(positions);
        let lists = part.attributes.len() as u64;
        self.uses(vertices.saturating_mul(lists))?;
        let shape_keys = part.targets.as_ref().map_or(0, Vec::len);
        // `MorphWeights::new` refuses more.
        if shape_keys > MAX_SHAPE_KEYS {
            return refuse(
                "shape_keys",
                format!("a mesh in the model has {shape_keys} shape keys, and the most is {MAX_SHAPE_KEYS}. Remove some"),
            );
        }
        // Each is stored as three vectors, whichever it has.
        self.uses(vertices.saturating_mul(3 * shape_keys as u64))?;
        if let Some(indices) = part.indices {
            let count = self.count(indices);
            self.uses(count)?;
            if !has(Semantic::Normals) {
                // To make up normals, `duplicate_vertices` stores every vertex once for each
                // triangle.
                self.uses(count.saturating_mul(lists + 1))?;
            }
        }
        // `needs_tangents`, without the textures of a clear coat, which this build does not
        // read.
        let normal_map = part.material.is_some_and(|m| self.root.materials[m.value()].normal_texture.is_some());
        let triangles = matches!(part.mode, Checked::Valid(Mode::Triangles));
        if normal_map && triangles && !has(Semantic::Tangents) {
            // Making tangents takes about 400 bytes for each triangle.
            let corners = part.indices.map_or(vertices, |indices| self.count(indices));
            self.uses(corners.saturating_mul(2))?;
            if self.largest_fan(part, positions) > MAX_FAN {
                return refuse(
                    "fan",
                    format!(
                        "more than {MAX_FAN} triangles in the model meet in one point. \
                         Simplify the mesh there, or export the model with tangents"
                    ),
                );
            }
        }
        Ok(())
    }

    /// The most triangles that share a point. To make tangents, `assign_to_group_recursive`
    /// of `bevy_mikktspace` calls itself once for each of them.
    fn largest_fan(&self, part: &Primitive, positions: Index<Accessor>) -> u32 {
        let corners = part.indices.map_or(self.count(positions), |indices| self.count(indices));
        if corners / 3 <= u64::from(MAX_FAN) {
            return 0;
        }
        // Vertices in the same place count as one, as `weld_vertices` has it.
        let mut points = bevy::platform::collections::HashMap::new();
        let point_of: Vec<u32> = self
            .points(positions)
            .into_iter()
            .map(|point| {
                let next = points.len() as u32;
                *points.entry(point).or_insert(next)
            })
            .collect();
        let mut triangles = vec![0; points.len()];
        let mut add = |triangle: [u64; 3]| {
            let [a, b, c] = triangle.map(|vertex| point_of[vertex as usize]);
            // A triangle without an area is left out.
            if a != b && b != c && c != a {
                for point in [a, b, c] {
                    triangles[point as usize] += 1;
                }
            }
        };
        let mut corners: Box<dyn Iterator<Item = u64>> = match part.indices {
            Some(indices) => self.indices(indices),
            None => Box::new(0..corners),
        };
        while let (Some(a), Some(b), Some(c)) = (corners.next(), corners.next(), corners.next()) {
            add([a, b, c]);
        }
        triangles.into_iter().max().unwrap_or(0)
    }

    /// The bits of each position, so that they can be compared.
    fn points(&self, index: Index<Accessor>) -> Vec<[u32; 3]> {
        let accessor = &self.root.accessors[index.value()];
        // Minus zero is the same place as zero.
        let number = |bytes: &[u8]| match u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) {
            0x8000_0000 => 0,
            bits => bits,
        };
        let point = |bytes: &[u8]| [number(bytes), number(&bytes[4..]), number(&bytes[8..])];
        let offset = accessor.byte_offset.map_or(0, |offset| offset.0);
        let mut points = match accessor.buffer_view {
            Some(view) => self.elements(view, offset, 12, accessor.count.0).map(point).collect(),
            None => vec![[0; 3]; accessor.count.0 as usize],
        };
        if let Some(sparse) = &accessor.sparse {
            // `views_and_accessors` has refused any other type.
            let Checked::Valid(kind) = sparse.indices.component_type else { return points };
            let count = sparse.count.0;
            let places = self.elements(sparse.indices.buffer_view, sparse.indices.byte_offset.0, kind.0.size(), count);
            let values = self.elements(sparse.values.buffer_view, sparse.values.byte_offset.0, 12, count);
            for (place, value) in places.map(whole_number).zip(values.map(point)) {
                if let Some(changed) = points.get_mut(place as usize) {
                    *changed = value;
                }
            }
        }
        points
    }

    /// `views_and_accessors` has checked that all of this is inside its buffer.
    fn elements(
        &self,
        view: Index<gltf::json::buffer::View>,
        offset: u64,
        size: usize,
        count: u64,
    ) -> impl Iterator<Item = &[u8]> {
        let view = &self.root.buffer_views[view.value()];
        let start = view.byte_offset.map_or(0, |offset| offset.0) + offset;
        self.buffers[view.buffer.value()][start as usize..]
            .chunks(view.byte_stride.map_or(size, |stride| stride.0))
            .take(count as usize)
            .map(move |bytes| &bytes[..size])
    }

    fn indices(&self, index: Index<Accessor>) -> Box<dyn Iterator<Item = u64> + '_> {
        let accessor = &self.root.accessors[index.value()];
        let offset = accessor.byte_offset.map_or(0, |offset| offset.0);
        // The parser refuses a list that is not sparse and has no view.
        let size = element_size(accessor) as usize;
        let elements = move |view| self.elements(view, offset, size, accessor.count.0);
        Box::new(accessor.buffer_view.into_iter().flat_map(elements).map(whole_number))
    }

    fn skins(&mut self) -> Check {
        for skin in &self.root.skins {
            let joints = skin.joints.len() as u64;
            self.uses(joints)?;
            if let Some(matrices) = skin.inverse_bind_matrices {
                if !self.is(matrices, Type::Mat4, &[ComponentType::F32]) || self.count(matrices) < joints {
                    return damaged("skeleton", "a skeleton does not match its bones");
                }
                self.uses(self.count(matrices).saturating_mul(4))?;
            }
        }
        Ok(())
    }

    /// The parser does not check where animations point, and `load_gltf` unwraps it.
    fn animations(&mut self) -> Check {
        // Only what the parser knows can be loaded; an extension may be the reason.
        let unknown = || match self.names.blame() {
            Err(refusal) if refusal.code == "extension" => Err(refusal),
            _ => damaged("animation", "an animation does not match what it moves"),
        };
        let mut values = 0_u64;
        let mut paths = None;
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
                if property == Property::MorphTargetWeights {
                    let paths = paths.get_or_insert_with(|| self.paths());
                    self.weights(sampler, node, paths)?;
                }
                values = values
                    .saturating_add(self.count(sampler.input))
                    .saturating_add(self.count(sampler.output));
            }
        }
        self.uses(values)
    }

    /// Each keyframe holds one weight for each shape key of the node. When two animations
    /// disagree about how many there are, `WeightsCurveEvaluator::combine` of
    /// `bevy_animation` panics while they play.
    fn weights(&self, sampler: &gltf::json::animation::Sampler, node: usize, paths: &Paths) -> Check {
        let shape_keys = |node: usize| self.root.nodes[node].mesh.map_or(0, |mesh| self.shape_keys(mesh)) as u64;
        // `WideCubicKeyframeCurve` reads past its values at the end of the animation, in
        // every file.
        if sampler.interpolation == Checked::Valid(Interpolation::CubicSpline) {
            return refuse(
                "smooth_shape_keys",
                "the model has a smooth animation of shape keys, which is not supported. \
                 Export its animations with linear keyframes",
            );
        }
        let own = shape_keys(node);
        if own == 0 || Some(self.count(sampler.output)) != self.count(sampler.input).checked_mul(own) {
            return damaged("animated_shape_keys", "an animation does not match the shape keys it moves");
        }
        // `ChunkedUnevenCore::new_width_inferred` drops the keyframes whose time it has
        // already or cannot use, and spreads their weights over the others.
        let input = &self.root.accessors[sampler.input.value()];
        if let Some(view) = input.buffer_view {
            let offset = input.byte_offset.map_or(0, |offset| offset.0);
            let times = self.elements(view, offset, 4, input.count.0).map(|time| {
                f32::from_le_bytes([time[0], time[1], time[2], time[3]])
            });
            if !times.is_sorted_by(|a, b| a < b && b.is_finite()) {
                return damaged("key_times", "the keyframes of an animation are not in order");
            }
        }
        // Bevy finds what to move by its name and those of its parents. Where there are no
        // shape keys, `commit` fails and leaves the weights behind for the next object.
        let namesakes = paths.of_node.get(&node).map_or(&[][..], |path| &paths.nodes[*path]);
        if namesakes.iter().any(|other| shape_keys(*other) != own) {
            return refuse(
                "same_name",
                "two objects in the model have the same name and different shape keys. Give them different names",
            );
        }
        Ok(())
    }

    /// Which nodes have the same names from the root down. `scenes` has checked the trees.
    fn paths(&self) -> Paths {
        let mut ids = HashMap::new();
        let mut paths = Paths::default();
        for scene in &self.root.scenes {
            let mut open: Vec<_> = scene.nodes.iter().map(|node| (node.value(), None)).collect();
            while let Some((index, parent)) = open.pop() {
                let node = &self.root.nodes[index];
                // `node_name`.
                let name = node.name.clone().unwrap_or_else(|| format!("GltfNode{index}"));
                let next = ids.len();
                let path = *ids.entry((parent, name)).or_insert(next);
                if path == paths.nodes.len() {
                    paths.nodes.push(Vec::new());
                }
                paths.nodes[path].push(index);
                paths.of_node.insert(index, path);
                open.extend(node.children.iter().flatten().map(|child| (child.value(), Some(path))));
            }
        }
        paths
    }

    /// `load_node` spawns every node of a scene, and `load_gltf` looks the bones up among
    /// them. An object in two places would be spawned twice with all that is below it, and
    /// 128 such levels never end. So each scene is a tree, and holds the bones of its own skeletons.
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
                    return damaged("not_a_tree", "an object is in more than one place");
                }
                if depth > MAX_DEPTH {
                    return refuse(
                        "depth",
                        format!("the model has objects inside objects, more than {MAX_DEPTH} levels deep. Make it flatter"),
                    );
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
                    return refuse("objects", format!("the model has more than {MAX_OBJECTS} objects. {FEWER}"));
                }
                open.extend(node.children.iter().flatten().map(|child| (child.value(), depth + 1, path_text)));
            }
            for skin in skins {
                if root.skins[skin].joints.iter().any(|joint| !seen.contains(&joint.value())) {
                    return damaged("lost_bone", "a bone of a skeleton is not in the scene");
                }
            }
        }
        Ok(())
    }
}

#[derive(Default)]
struct Paths {
    of_node: HashMap<usize, usize>,
    /// The nodes at each path.
    nodes: Vec<Vec<usize>>,
}

fn data_missing() -> Check {
    damaged("data_missing", "a part of its data is missing")
}

fn whole_number(bytes: &[u8]) -> u64 {
    bytes.iter().rev().fold(0, |value, byte| value << 8 | u64::from(*byte))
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
