//! Scene file serialization for save/load.
//!
//! Defines the `.forge` JSON scene format and provides helper functions.
//! The actual ECS queries live in bridge systems — this module is pure data.

use bevy::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

use super::asset_manager::AssetMetadata;
use super::audio::AudioBusConfig;
use super::custom_wgsl::CustomWgslSource;
use super::environment::EnvironmentSettings;
use super::camera_2d::Camera2dData;
use super::history::EntitySnapshot;
use super::input::InputMap;
use super::pending_commands::Camera2dDataUpdate;
use super::post_processing::PostProcessingSettings;
use super::quality::QualitySettings;
use super::project_type::ProjectType;

/// Maximum serialized scene size accepted by both preflight and load.
pub const MAX_SCENE_JSON_BYTES: usize = 50 * 1024 * 1024;
/// Bound hierarchy validation and scene construction to the editor load limit.
pub const MAX_SCENE_ENTITIES: usize = 10_000;

// ---------------------------------------------------------------------------
// Structs
// ---------------------------------------------------------------------------

/// Top-level scene file container.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneFile {
    pub format_version: u32,
    pub metadata: SceneMetadata,
    pub environment: EnvironmentSettings,
    pub ambient_light: AmbientLightData,
    /// The scene's action vocabulary.
    ///
    /// OMITTING IT MEANS "USE THE DEFAULTS", NOT "NO INPUT". Without
    /// `#[serde(default)]` a file had to state a complete `InputMap` or fail to
    /// load at all, which pushed every producer into writing
    /// `{ actions: {}, preset: null }` — a scene in which no key does anything —
    /// purely to satisfy the parser. `InputMap::default()` is a working
    /// keyboard, so a file that says nothing about input now gets one, and a
    /// file that declares actions gets exactly those.
    #[serde(default)]
    pub input_bindings: InputMap,
    #[serde(default)]
    pub assets: HashMap<String, AssetMetadata>,
    #[serde(default)]
    pub post_processing: PostProcessingSettings,
    /// Global rendering quality profile (MSAA, shadows, post-processing,
    /// particle density). `#[serde(default)]` keeps older scene files loadable:
    /// one written before this field existed deserializes to the default
    /// (`High`) profile rather than failing, so no format-version bump is needed.
    #[serde(default)]
    pub quality: QualitySettings,
    #[serde(default)]
    pub audio_buses: AudioBusConfig,
    pub entities: Vec<EntitySnapshot>,
    /// The 2D view: zoom, bounds and pixel snapping. Written for a 2D scene
    /// only. A file without it opens at the engine's default zoom, as every 2D
    /// scene did before the view was saved (#10464).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub camera_2d: Option<Camera2dData>,
    #[serde(default)]
    pub game_ui: Option<String>,
    /// Scene-global custom WGSL shader source (optional, preserved across save/load).
    #[serde(default)]
    pub custom_wgsl_source: Option<CustomWgslSource>,
}

/// Scene metadata (name, timestamps, project dimension).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneMetadata {
    pub name: String,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub modified_at: String,
    /// The project's dimension, `"2d"` or `"3d"` (#10227).
    ///
    /// Written from the engine's `ProjectType` resource on export — always
    /// `Some` — and queued back into it on load, so the 2D camera a 2D game's
    /// sprites render through comes back with the scene — through save,
    /// publication snapshots, the R2 bundle, remix, fork and export alike.
    /// Before this field the resource was set only by the live
    /// `set_project_type` command, and a reopened or published 2D game started
    /// in the default 3D mode with nothing visible.
    ///
    /// `None` is a file that states no dimension: every scene saved before
    /// the field existed, at any `format_version`, and any producer that left
    /// the key out. The loader passes `None` through and the drain leaves the
    /// live resource alone (`ProjectType::apply_request`), so such a scene
    /// INHERITS the session's dimension — switching to it in a 2D project
    /// keeps 2D — while a fresh engine, which starts at 3D, opens it as 3D. It
    /// is never read as `Some(ThreeD)`: that flipped a 2D session to 3D on
    /// every legacy load (a second scene, a pre-#10227 save, a legacy import,
    /// an auto-save recovery), which is the regression the review board found
    /// on #10358. No `format_version` bump, for the same reason
    /// `completionMode` has none — a bump is refused by every engine already
    /// deployed, and an optional key's absence IS the legacy case.
    /// `skip_serializing_if` keeps absence as absence on the way out, never an
    /// explicit `null` (which reads back as `None` too).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_type: Option<ProjectType>,
}

/// Serializable representation of Bevy's AmbientLight.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AmbientLightData {
    pub color: [f32; 3],
    pub brightness: f32,
}

impl Default for AmbientLightData {
    fn default() -> Self {
        Self {
            color: [1.0, 1.0, 1.0],
            brightness: 300.0,
        }
    }
}

// ---------------------------------------------------------------------------
// Resource: scene name stored in Bevy world
// ---------------------------------------------------------------------------

/// Resource holding the current scene name.
#[derive(Resource, Debug, Clone)]
pub struct SceneName(pub String);

impl Default for SceneName {
    fn default() -> Self {
        Self("Untitled".to_string())
    }
}

// ---------------------------------------------------------------------------
// Build helper
// ---------------------------------------------------------------------------

/// Build a `SceneFile` from pre-collected data.
///
/// `project_type` is the engine's live `ProjectType` resource: the export
/// system passes it so the file records the dimension the scene was authored
/// in (#10227), never a default. It is always written as `Some` — the engine
/// can state its dimension, so it does; `None` in a file means a producer
/// that could not (see `SceneMetadata::project_type`).
pub fn build_scene_file(
    scene_name: &str,
    project_type: ProjectType,
    env: &EnvironmentSettings,
    ambient: &GlobalAmbientLight,
    input_map: &InputMap,
    assets: HashMap<String, AssetMetadata>,
    post_processing: &PostProcessingSettings,
    quality: &QualitySettings,
    audio_buses: &AudioBusConfig,
    entities: Vec<EntitySnapshot>,
    game_ui: Option<String>,
    custom_wgsl_source: Option<CustomWgslSource>,
) -> SceneFile {
    SceneFile {
        format_version: 3,
        metadata: SceneMetadata {
            name: scene_name.to_string(),
            created_at: String::new(),
            modified_at: String::new(),
            project_type: Some(project_type),
        },
        environment: env.clone(),
        ambient_light: AmbientLightData {
            color: [
                ambient.color.to_linear().red,
                ambient.color.to_linear().green,
                ambient.color.to_linear().blue,
            ],
            brightness: ambient.brightness,
        },
        input_bindings: input_map.clone(),
        assets,
        post_processing: post_processing.clone(),
        quality: quality.clone(),
        audio_buses: audio_buses.clone(),
        entities,
        // Set by the export when there is a 2D view to save.
        camera_2d: None,
        game_ui,
        custom_wgsl_source,
    }
}

impl SceneFile {
    /// Record the 2D view being saved. Only a 2D scene has one: a camera left
    /// over in a 3D project says nothing about that scene.
    pub fn state_2d_view(&mut self, view: Option<&Camera2dData>) {
        if self.metadata.project_type == Some(ProjectType::TwoD) {
            self.camera_2d = view.cloned();
        }
    }

    /// What opening this file asks of the 2D camera. A 2D file without a view
    /// asks for the default, so it never opens with the zoom of the scene it
    /// replaces. Any other file asks for nothing.
    pub fn view_2d_update(&self) -> Option<Camera2dDataUpdate> {
        (self.metadata.project_type == Some(ProjectType::TwoD))
            .then(|| Camera2dDataUpdate::replacing(self.camera_2d.clone().unwrap_or_default()))
    }
}

/// Parse and validate a scene before any editor state is changed.
///
/// Both the synchronous preflight command and the queued loader use this
/// function, so accepting a checkpoint cannot depend on a weaker JSON schema.
pub fn parse_scene_file(json: &str) -> Result<SceneFile, String> {
    if json.len() > MAX_SCENE_JSON_BYTES {
        return Err("Scene JSON exceeds the 50 MiB limit".to_string());
    }
    // One typed parse, straight from text. `materialData.attenuationDistance`
    // arrives as `null` for every default material (serde_json writes `null`
    // for `f32::INFINITY`); the field-level deserializer on
    // `MaterialData::attenuation_distance` maps it back (#10267), so no
    // `Value` rewrite is needed here — and a rewrite would widen every f32 to
    // its f64 digits and re-sort keys on the way out.
    let scene: SceneFile =
        serde_json::from_str(json).map_err(|error| format!("Invalid scene file: {error}"))?;
    if !(1..=3).contains(&scene.format_version) {
        return Err(format!(
            "Unsupported scene format version: {}",
            scene.format_version
        ));
    }
    if scene.entities.len() > MAX_SCENE_ENTITIES {
        return Err(format!(
            "Scene exceeds the {MAX_SCENE_ENTITIES} entity limit"
        ));
    }
    let mut indices = HashMap::with_capacity(scene.entities.len());
    for (index, entity) in scene.entities.iter().enumerate() {
        if entity.entity_id.trim().is_empty()
            || indices.insert(entity.entity_id.as_str(), index).is_some()
        {
            return Err("Scene entity ids must be nonempty and unique".to_string());
        }
        if !entity
            .transform
            .position
            .iter()
            .chain(&entity.transform.rotation)
            .chain(&entity.transform.scale)
            .all(|value| value.is_finite())
        {
            return Err("Scene transforms must contain finite numbers".to_string());
        }
    }
    // Each entity has at most one parent. Three-state traversal visits each
    // edge once, without recursive calls or quadratic ancestor walks.
    let mut states = vec![0u8; scene.entities.len()];
    for start in 0..scene.entities.len() {
        let mut cursor = Some(start);
        let mut path = Vec::new();
        while let Some(index) = cursor {
            match states[index] {
                2 => break,
                1 => return Err("Scene hierarchy contains a cycle".to_string()),
                _ => {}
            }
            states[index] = 1;
            path.push(index);
            cursor = match scene.entities[index].parent_id.as_deref() {
                None => None,
                Some(parent) => Some(
                    *indices
                        .get(parent)
                        .ok_or("Scene hierarchy references a missing parent")?,
                ),
            };
        }
        for index in path {
            states[index] = 2;
        }
    }
    Ok(scene)
}

#[cfg(test)]
pub(crate) fn test_scene_json() -> String {
    serde_json::to_string(&build_scene_file(
        "Recovery",
        ProjectType::default(),
        &EnvironmentSettings::default(),
        &GlobalAmbientLight::default(),
        &InputMap::default(),
        HashMap::new(),
        &PostProcessingSettings::default(),
        &QualitySettings::default(),
        &AudioBusConfig::default(),
        Vec::new(),
        None,
        None,
    ))
    .unwrap()
}

#[cfg(test)]
mod validation_tests {
    use super::*;
    use crate::core::history::TransformSnapshot;
    use crate::core::pending_commands::EntityType;

    fn entity(id: &str, parent: Option<&str>) -> EntitySnapshot {
        let mut snapshot = EntitySnapshot::new(
            id.into(),
            EntityType::Cube,
            id.into(),
            TransformSnapshot {
                position: [0.0; 3],
                rotation: [0.0, 0.0, 0.0, 1.0],
                scale: [1.0; 3],
            },
        );
        snapshot.parent_id = parent.map(str::to_string);
        snapshot
    }

    fn parse_entities(entities: Vec<EntitySnapshot>) -> Result<SceneFile, String> {
        let mut scene = parse_scene_file(&test_scene_json()).unwrap();
        scene.entities = entities;
        parse_scene_file(&serde_json::to_string(&scene).unwrap())
    }

    /// `render3d.FR-1.OP-03` persistence: a changed quality profile survives a
    /// save -> reload round-trip, and doing so disturbs no other scene data.
    #[test]
    fn quality_profile_round_trips_and_leaves_other_scene_data_untouched() {
        use crate::core::quality::QualityPreset;
        let mut scene = parse_scene_file(&test_scene_json()).unwrap();
        // A profile distinct from the default (`High`) so a dropped or
        // relabelled field would be visible in the assertions below.
        scene.quality = QualitySettings::from_preset(QualityPreset::Low);
        scene.entities = vec![entity("root", None)];
        let name_before = scene.metadata.name.clone();
        let brightness_before = scene.ambient_light.brightness;

        let restored = parse_scene_file(&serde_json::to_string(&scene).unwrap()).unwrap();

        // The changed profile survived in full...
        assert_eq!(restored.quality.preset, QualityPreset::Low);
        assert_eq!(restored.quality.msaa_samples, 1);
        assert!(!restored.quality.shadows_enabled);
        assert_eq!(restored.quality.particle_density_scale, 0.25);
        // ...and nothing unrelated moved.
        assert_eq!(restored.metadata.name, name_before);
        assert_eq!(restored.entities.len(), 1);
        assert_eq!(restored.entities[0].entity_id, "root");
        assert_eq!(restored.ambient_light.brightness, brightness_before);
    }

    /// Backward compatibility: a scene written before quality was persisted (no
    /// `quality` key) loads as the default profile rather than failing, so no
    /// format-version bump is required.
    #[test]
    fn a_scene_without_a_quality_field_loads_as_the_default_profile() {
        use crate::core::quality::QualityPreset;
        let mut value: serde_json::Value = serde_json::from_str(&test_scene_json()).unwrap();
        value.as_object_mut().unwrap().remove("quality");
        let scene = parse_scene_file(&value.to_string()).unwrap();
        assert_eq!(scene.quality.preset, QualityPreset::default());
        assert_eq!(scene.quality.preset, QualityPreset::High);
    }

    #[test]
    fn accepts_exported_scene_and_supported_versions() {
        for version in 1..=3 {
            let mut value: serde_json::Value = serde_json::from_str(&test_scene_json()).unwrap();
            value["formatVersion"] = version.into();
            assert!(parse_scene_file(&value.to_string()).is_ok());
        }
        assert!(parse_entities(vec![entity("child", Some("root")), entity("root", None)]).is_ok());
    }

    #[test]
    fn rejects_invalid_shape_versions_and_limits() {
        for json in ["{}", "[]", "null", r#"{"entities":[]}"#] {
            assert!(parse_scene_file(json).is_err());
        }
        for version in [0, 4] {
            let mut value: serde_json::Value = serde_json::from_str(&test_scene_json()).unwrap();
            value["formatVersion"] = version.into();
            assert!(parse_scene_file(&value.to_string())
                .unwrap_err()
                .contains("version"));
        }
        assert!(parse_scene_file(&" ".repeat(MAX_SCENE_JSON_BYTES + 1))
            .unwrap_err()
            .contains("limit"));
        let entities = (0..=MAX_SCENE_ENTITIES)
            .map(|index| entity(&index.to_string(), None))
            .collect();
        assert!(parse_entities(entities)
            .unwrap_err()
            .contains("entity limit"));
    }

    #[test]
    fn rejects_ambiguous_or_cyclic_hierarchies() {
        for entities in [
            vec![entity(" ", None)],
            vec![entity("same", None), entity("same", None)],
            vec![entity("child", Some("missing"))],
            vec![entity("self", Some("self"))],
            vec![entity("a", Some("b")), entity("b", Some("a"))],
        ] {
            assert!(parse_entities(entities).is_err());
        }
    }

    #[test]
    fn rejects_transform_float_overflow() {
        let mut scene = parse_entities(vec![entity("root", None)]).unwrap();
        scene.entities[0].transform.position[0] = 1.0;
        let mut value = serde_json::to_value(scene).unwrap();
        value["entities"][0]["transform"]["position"][0] = serde_json::json!(1e100);
        assert!(parse_scene_file(&value.to_string()).is_err());
    }

    #[test]
    fn accepts_a_deep_hierarchy_without_recursion() {
        let entities = (0..MAX_SCENE_ENTITIES)
            .map(|index| {
                let parent = (index > 0).then(|| (index - 1).to_string());
                entity(&index.to_string(), parent.as_deref())
            })
            .collect();
        assert!(parse_entities(entities).is_ok());
    }

    // #10267: `MaterialData::default()` sets `attenuation_distance` to
    // `f32::INFINITY`, which serde_json serializes as `null`. A scene
    // carrying an entity with a default, unmodified material must still
    // save-and-load, end to end through `build_scene_file` /
    // `serde_json::to_string` / `parse_scene_file` — the same derived
    // serializer the bridge export path uses, with the field-level
    // deserializer on `MaterialData::attenuation_distance` doing the work.
    mod attenuation_distance_scene_round_trip {
        use super::*;
        use crate::core::material::MaterialData;

        const NULL_FIELD: &str = "\"attenuationDistance\":null";

        fn scene_with_material(material: MaterialData) -> SceneFile {
            let mut snapshot = entity("root", None);
            snapshot.material_data = Some(material);
            build_scene_file(
                "Recovery",
                ProjectType::default(),
                &EnvironmentSettings::default(),
                &GlobalAmbientLight::default(),
                &InputMap::default(),
                HashMap::new(),
                &PostProcessingSettings::default(),
                &QualitySettings::default(),
                &AudioBusConfig::default(),
                vec![snapshot],
                None,
                None,
            )
        }

        /// The scene's own JSON text, with the single-entity
        /// `attenuationDistance` value swapped for `literal` — asserting the
        /// swap happened, so a renamed key cannot silently turn a test into a
        /// missing-key test.
        fn default_scene_json_with(literal: &str) -> String {
            let json = serde_json::to_string(&scene_with_material(MaterialData::default()))
                .expect("serialize scene");
            assert_eq!(json.matches(NULL_FIELD).count(), 1, "{json}");
            json.replace(NULL_FIELD, &format!("\"attenuationDistance\":{literal}"))
        }

        fn attenuation_of(parsed: &SceneFile, index: usize) -> f32 {
            parsed.entities[index]
                .material_data
                .as_ref()
                .expect("material_data must survive the round trip")
                .attenuation_distance
        }

        fn round_trip(material: MaterialData) -> f32 {
            let json = serde_json::to_string(&scene_with_material(material))
                .expect("serialize scene with a material");
            let parsed = parse_scene_file(&json).expect("a scene with this material must load");
            attenuation_of(&parsed, 0)
        }

        #[test]
        fn default_infinity_material_round_trips() {
            assert_eq!(round_trip(MaterialData::default()), f32::INFINITY);
        }

        #[test]
        fn finite_fractional_value_round_trips() {
            let mut material = MaterialData::default();
            material.attenuation_distance = 4.5;
            assert_eq!(round_trip(material), 4.5);
        }

        #[test]
        fn finite_integer_literal_in_scene_json_loads() {
            // A hand-written or minified scene spells the value `5`, which
            // serde_json parses as an integer — a different `Number` variant
            // from the `5.0` the engine itself would write. Fed as TEXT, not
            // via a Rust `5.0` that would serialize back to a float.
            let json = default_scene_json_with("5");
            assert!(
                json.contains("\"attenuationDistance\":5,")
                    || json.ends_with("\"attenuationDistance\":5}"),
                "{json}"
            );
            let parsed = parse_scene_file(&json).expect("an integer literal must load");
            assert_eq!(attenuation_of(&parsed, 0), 5.0);
        }

        #[test]
        fn legacy_null_attenuation_distance_loads_as_infinity() {
            // The exact shape every scene saved before #10267 held — and,
            // since the wire format is unchanged, every scene saved after it
            // too. Spelled explicitly rather than relying on the serializer
            // so this test keeps meaning `null` even if Serialize changes.
            let json = default_scene_json_with("null");
            let parsed =
                parse_scene_file(&json).expect("a legacy null attenuationDistance must still load");
            assert_eq!(attenuation_of(&parsed, 0), f32::INFINITY);
        }

        #[test]
        fn missing_attenuation_distance_key_defaults_to_infinity() {
            // Scenes saved before the field existed at all.
            let scene_file = scene_with_material(MaterialData::default());
            let mut value = serde_json::to_value(&scene_file).expect("serialize scene to a Value");
            value["entities"][0]["materialData"]
                .as_object_mut()
                .unwrap()
                .remove("attenuationDistance");
            let parsed = parse_scene_file(&value.to_string())
                .expect("a missing attenuationDistance key must still load");
            assert_eq!(attenuation_of(&parsed, 0), f32::INFINITY);
        }

        #[test]
        fn legacy_negative_or_overflowing_attenuation_distance_loads_as_infinity() {
            // Before #10267 the engine loaded these verbatim, and
            // update_material stored them unchecked, so saved scenes can
            // carry them. Refusing them now would lock a creator out of a
            // scene that used to open, so the loader reads them as the
            // default instead (with a warning). `1e300` is finite as f64 but
            // `+inf` as f32.
            for literal in ["-1", "-0.5", "1e300"] {
                let parsed =
                    parse_scene_file(&default_scene_json_with(literal)).unwrap_or_else(|e| {
                        panic!("attenuationDistance {literal} must still load: {e}")
                    });
                assert_eq!(attenuation_of(&parsed, 0), f32::INFINITY, "{literal}");
            }
        }

        #[test]
        fn string_spellings_are_rejected() {
            // `null` is the ONLY spelling of infinity. The string sentinels
            // are never produced, the engine refused them before #10267 too,
            // and scene JSON crosses the remix / published-play trust
            // boundary, so none of them may load.
            for literal in ["\"Infinity\"", "\"-Infinity\"", "\"NaN\""] {
                let error = parse_scene_file(&default_scene_json_with(literal))
                    .expect_err(&format!("attenuationDistance {literal} must be rejected"));
                assert!(error.starts_with("Invalid scene file:"), "{error}");
            }
        }

        // --- Byte-for-byte pins on the scene TEXT ---
        //
        // The export path is `serde_json::to_string(&scene_file)` and nothing
        // else. A `Value` round trip in between would widen every f32 to its
        // f64 digits (`0.35` → `0.3499999940395355`) and re-sort keys, which
        // is a silent change to every saved scene. These tests pin the text.

        fn pinned_scene(attenuation_distance: f32) -> SceneFile {
            let mut snapshot = entity("root", None);
            snapshot.transform.position = [0.1, 0.35, 0.7];
            let mut material = MaterialData::default();
            material.metallic = 0.35;
            material.attenuation_distance = attenuation_distance;
            snapshot.material_data = Some(material);
            build_scene_file(
                "Recovery",
                ProjectType::default(),
                &EnvironmentSettings::default(),
                &GlobalAmbientLight::default(),
                &InputMap::default(),
                HashMap::new(),
                &PostProcessingSettings::default(),
                &QualitySettings::default(),
                &AudioBusConfig::default(),
                vec![snapshot],
                None,
                None,
            )
        }

        /// The scene text from `"entities":` to the end. `inputBindings.actions`
        /// is a `HashMap`, so two serializations of the SAME scene can order
        /// that section differently — nothing in the format promises map
        /// order, and it is not what this pin is about. The entity section is
        /// a `Vec` of derived structs and is byte-stable.
        fn entities_tail(json: &str) -> &str {
            let start = json
                .find("\"entities\":")
                .expect("scene text must carry entities");
            &json[start..]
        }

        #[test]
        fn finite_material_scene_text_keeps_f32_digits_and_round_trips_byte_for_byte() {
            let scene = pinned_scene(4.5);
            let json = serde_json::to_string(&scene).expect("serialize scene");
            assert!(json.contains("\"metallic\":0.35,"), "{json}");
            assert!(json.contains("\"position\":[0.1,0.35,0.7]"), "{json}");
            assert!(json.contains("\"attenuationDistance\":4.5"), "{json}");
            assert!(
                !json.contains("0.3499999940395355"),
                "f64-widened digits leaked: {json}"
            );

            let parsed = parse_scene_file(&json).expect("the pinned scene must load");
            assert_eq!(attenuation_of(&parsed, 0), 4.5);
            let reserialized = serde_json::to_string(&parsed).expect("re-serialize");
            assert_eq!(
                entities_tail(&reserialized),
                entities_tail(&json),
                "load → save must be byte-identical for the entity section"
            );
        }

        #[test]
        fn default_material_scene_text_writes_null_and_round_trips_byte_for_byte() {
            let scene = pinned_scene(f32::INFINITY);
            let json = serde_json::to_string(&scene).expect("serialize scene");
            assert!(json.contains(NULL_FIELD), "{json}");
            assert!(json.contains("\"metallic\":0.35,"), "{json}");
            assert!(
                !json.contains("Infinity"),
                "no string sentinel on the wire: {json}"
            );

            let parsed = parse_scene_file(&json).expect("the default material must load");
            assert_eq!(attenuation_of(&parsed, 0), f32::INFINITY);
            let reserialized = serde_json::to_string(&parsed).expect("re-serialize");
            assert_eq!(
                entities_tail(&reserialized),
                entities_tail(&json),
                "load → save must be byte-identical for the entity section"
            );
        }

        #[test]
        fn bridge_scene_export_serializes_with_the_derived_serializer() {
            // `bridge/` is wasm32-only and cannot be unit-tested natively, so
            // the export call site is pinned textually: exactly one
            // EXECUTABLE (non-comment) line hands `scene_file` to
            // `serde_json::to_string`, and nothing in the file routes it
            // through a `Value` or a scene-specific serializer.
            let source = include_str!("../bridge/scene_io.rs");
            let executable: Vec<&str> = source
                .lines()
                .map(str::trim_start)
                .filter(|line| !line.starts_with("//"))
                .collect();
            let direct = executable
                .iter()
                .filter(|line| line.contains("serde_json::to_string(&scene_file)"))
                .count();
            assert_eq!(
                direct, 1,
                "apply_scene_export must serialize the scene exactly once, directly"
            );
            for forbidden in ["to_value(&scene_file)", "serialize_scene_file"] {
                assert!(
                    !executable.iter().any(|line| line.contains(forbidden)),
                    "scene_io.rs must not route the export through {forbidden}"
                );
            }
        }

        #[test]
        fn sparse_mixed_materials_across_multiple_entities_round_trip_independently() {
            // Entity 0 has no material_data; 1 has a finite value; 2 is a
            // default (null on the wire); 3 is zero. Each must come back on
            // its own entity, with a `null` neighbour never bleeding over.
            let mut without_material = entity("no-material", None);
            without_material.material_data = None;

            let mut finite = entity("finite", Some("no-material"));
            let mut finite_material = MaterialData::default();
            finite_material.attenuation_distance = 10.0;
            finite.material_data = Some(finite_material);

            let mut default = entity("default", Some("no-material"));
            default.material_data = Some(MaterialData::default());

            let mut zero = entity("zero", Some("no-material"));
            let mut zero_material = MaterialData::default();
            zero_material.attenuation_distance = 0.0;
            zero.material_data = Some(zero_material);

            let scene_file = build_scene_file(
                "Recovery",
                ProjectType::default(),
                &EnvironmentSettings::default(),
                &GlobalAmbientLight::default(),
                &InputMap::default(),
                HashMap::new(),
                &PostProcessingSettings::default(),
                &QualitySettings::default(),
                &AudioBusConfig::default(),
                vec![without_material, finite, default, zero],
                None,
                None,
            );

            let json = serde_json::to_string(&scene_file)
                .expect("serialize a scene with sparse, mixed materials");
            assert_eq!(json.matches(NULL_FIELD).count(), 1, "{json}");
            let parsed =
                parse_scene_file(&json).expect("a scene with sparse, mixed materials must load");

            assert!(
                parsed.entities[0].material_data.is_none(),
                "an entity with no material_data must stay that way"
            );
            assert_eq!(attenuation_of(&parsed, 1), 10.0);
            assert_eq!(attenuation_of(&parsed, 2), f32::INFINITY);
            assert_eq!(attenuation_of(&parsed, 3), 0.0);
        }
    }
}

/// Save/load round trip for a keyframe animation clip (PF-935 / #8887).
///
/// The Bevy 0.19 readiness audit flagged animation as the one save/load path
/// with no coverage, because 0.19 changed how `AnimationTargetId` is computed
/// and "serialized data containing `AnimationTargetId` values" must be
/// recalculated. A `.forge` scene carries none: `AnimationClipData` addresses
/// its channels by our own `PropertyTarget` enum, and glTF skeletal clips are
/// rebuilt from the re-imported asset on every load. What CAN silently lose a
/// clip is this module's serde shape plus `spawn_from_snapshot`, so the test
/// drives the real load path (the call `bridge::scene_io` makes, with the same
/// `ResyncReport::Silent`) and then plays the restored clip.
#[cfg(test)]
mod animation_round_trip_tests {
    use super::*;
    use crate::core::animation_clip::{
        AnimationClipData, Interpolation, PlayMode, PropertyTarget,
    };
    use crate::core::component_resync::ResyncReport;
    use crate::core::entity_factory::spawn_from_snapshot;
    use crate::core::entity_id::EntityId;
    use crate::core::history::TransformSnapshot;
    use crate::core::material::MaterialData;
    use crate::core::pending_commands::EntityType;

    /// Every field is set OFF its `Default` so a restore that inserted a blank
    /// `AnimationClipData::default()` cannot satisfy the equality below.
    fn authored_clip() -> AnimationClipData {
        let mut clip = AnimationClipData::default();
        clip.add_keyframe(PropertyTarget::PositionY, 0.0, 0.0, Interpolation::Linear)
            .unwrap();
        clip.add_keyframe(PropertyTarget::PositionY, 1.0, 10.0, Interpolation::Linear)
            .unwrap();
        clip.add_keyframe(PropertyTarget::MaterialMetallic, 0.0, 0.2, Interpolation::EaseIn)
            .unwrap();
        clip.add_keyframe(PropertyTarget::MaterialMetallic, 2.0, 0.8, Interpolation::Step)
            .unwrap();
        clip.duration = 3.0;
        clip.play_mode = PlayMode::PingPong;
        clip.speed = 1.5;
        clip.autoplay = false;
        clip
    }

    fn save_and_load(clip: &AnimationClipData) -> AnimationClipData {
        let mut snapshot = EntitySnapshot::new(
            "animated".into(),
            EntityType::Cube,
            "Animated".into(),
            TransformSnapshot {
                position: [0.0; 3],
                rotation: [0.0, 0.0, 0.0, 1.0],
                scale: [1.0; 3],
            },
        );
        // No `material_data`: a default `MaterialData` carries
        // `attenuation_distance: f32::INFINITY`, which serde_json writes as `null`
        // and then refuses to read back — a separate, pre-existing save/load
        // defect reported alongside #8887, not something this test is about.
        snapshot.animation_clip_data = Some(clip.clone());

        // Save: the same builder and serializer the export path uses.
        let json = serde_json::to_string(&build_scene_file(
            "Animated",
            ProjectType::default(),
            &EnvironmentSettings::default(),
            &GlobalAmbientLight::default(),
            &InputMap::default(),
            HashMap::new(),
            &PostProcessingSettings::default(),
            &QualitySettings::default(),
            &AudioBusConfig::default(),
            vec![snapshot],
            None,
            None,
        ))
        .unwrap();

        // Load: parse, then rebuild the entity exactly as `bridge::scene_io` does.
        let scene = parse_scene_file(&json).unwrap();
        assert_eq!(scene.entities.len(), 1);
        let loaded = scene.entities[0].clone();
        let mut world = World::new();
        world.insert_resource(Assets::<Mesh>::default());
        world.insert_resource(Assets::<StandardMaterial>::default());
        let mut schedule = Schedule::default();
        schedule.add_systems(
            move |mut commands: Commands,
                  mut meshes: ResMut<Assets<Mesh>>,
                  mut materials: ResMut<Assets<StandardMaterial>>| {
                spawn_from_snapshot(
                    &mut commands,
                    &mut meshes,
                    &mut materials,
                    &loaded,
                    ResyncReport::Silent,
                );
            },
        );
        schedule.run(&mut world);

        let mut restored = world.query::<(&EntityId, &AnimationClipData)>();
        let hits: Vec<_> = restored
            .iter(&world)
            .map(|(id, clip)| (id.0.clone(), clip.clone()))
            .collect();
        assert_eq!(
            hits.len(),
            1,
            "exactly one entity must come back carrying the clip, got {}",
            hits.len()
        );
        assert_eq!(hits[0].0, "animated");
        hits[0].1.clone()
    }

    #[test]
    fn a_saved_clip_is_restored_field_for_field() {
        let authored = authored_clip();
        let restored = save_and_load(&authored);

        // Full-shape comparison through the DERIVED `Debug`: `AnimationClipData`
        // has no `PartialEq`, a hand-written field list would stop covering the
        // next field added, and comparing two serde encodings would be blind to
        // exactly the defect under test — a field serde drops is dropped from
        // both sides of that comparison alike (verified by mutation).
        assert_eq!(format!("{restored:?}"), format!("{authored:?}"));
        // Non-vacuity: the fixture must actually carry tracks and keyframes, or
        // the equality above would hold for two empty clips.
        assert_eq!(restored.tracks.len(), 2);
        assert_eq!(
            restored.tracks.iter().map(|t| t.keyframes.len()).sum::<usize>(),
            4
        );
        assert_eq!(restored.play_mode, PlayMode::PingPong);
    }

    #[test]
    fn a_restored_clip_plays_back_identically_to_the_authored_one() {
        let mut authored = authored_clip();
        let mut restored = save_and_load(&authored);

        for clip in [&mut authored, &mut restored] {
            clip.preview("play", None).unwrap();
            assert!(clip.playing, "preview(\"play\") must start playback");
        }

        // Step both clips through the same frames, including a PingPong bounce
        // off the 3s end, and compare what each writes into the entity.
        let mut sampled_any_motion = false;
        for frame in 0..40 {
            authored.advance(0.1);
            restored.advance(0.1);
            assert_eq!(restored.current_time, authored.current_time, "frame {frame}");

            let (mut t_a, mut t_r) = (Transform::default(), Transform::default());
            let (mut m_a, mut m_r) = (MaterialData::default(), MaterialData::default());
            authored.sample(&mut t_a, Some(&mut m_a), None);
            restored.sample(&mut t_r, Some(&mut m_r), None);
            assert_eq!(t_r.translation, t_a.translation, "frame {frame}");
            assert_eq!(m_r.metallic, m_a.metallic, "frame {frame}");
            sampled_any_motion |= t_r.translation.y > 0.0;
        }
        // Non-vacuity: the channel must actually have moved, or two frozen
        // clips would compare equal on every frame.
        assert!(sampled_any_motion, "the restored clip never animated position.y");

        // One absolute value, so "both halves agree" cannot mean "both are
        // wrong the same way": 0.5s at speed 1.5 is 0.75s, i.e. y = 7.5.
        let mut probe = save_and_load(&authored_clip());
        probe.preview("play", None).unwrap();
        probe.advance(0.5);
        let mut transform = Transform::default();
        probe.sample(&mut transform, None, None);
        assert!((transform.translation.y - 7.5).abs() < 1e-5, "{}", transform.translation.y);
    }
}

/// #10227: the project's dimension (`ProjectType`) lives in the scene file, in
/// `metadata.projectType`, so it rides every path a scene takes — save,
/// publication snapshot, R2 bundle, remix, fork and export — and `load_scene`
/// restores it. Before this the resource was set only by the live
/// `set_project_type` command, so a 2D game reopened or published came back in
/// the engine's default 3D mode with no 2D camera and invisible sprites.
///
/// The field is ABSENT-AWARE (review board round 1 on #10358). `None` — a
/// scene saved before the field existed, a second scene created by an older
/// editor, a legacy import, an auto-save recovery — leaves the engine's
/// `ProjectType` resource alone, so a key-less scene inherits the session's
/// dimension instead of flipping a 2D project to 3D; a fresh engine starts at
/// 3D, which is how a cold open of such a scene still comes up 3D. `Some`
/// applies the stated type. The export always writes `Some(current)`.
#[cfg(test)]
mod project_type_persistence_tests {
    use super::*;

    fn scene_json(project_type: ProjectType) -> String {
        serde_json::to_string(&build_scene_file(
            "Dimension",
            project_type,
            &EnvironmentSettings::default(),
            &GlobalAmbientLight::default(),
            &InputMap::default(),
            HashMap::new(),
            &PostProcessingSettings::default(),
            &QualitySettings::default(),
            &AudioBusConfig::default(),
            Vec::new(),
            None,
            None,
        ))
        .expect("serialize scene")
    }

    #[test]
    fn build_scene_file_writes_the_live_type_into_metadata_and_load_reads_it_back() {
        for (project_type, spelling) in [(ProjectType::TwoD, "2d"), (ProjectType::ThreeD, "3d")] {
            let json = scene_json(project_type);
            // The TEXT, not just the parsed value: the web exporters and the
            // `/play` page read this key straight out of the JSON.
            assert!(
                json.contains(&format!("\"projectType\":\"{spelling}\"")),
                "{json}"
            );
            let value: serde_json::Value = serde_json::from_str(&json).unwrap();
            assert_eq!(value["metadata"]["projectType"], spelling, "it lives under metadata");
            let parsed = parse_scene_file(&json).expect("a scene with a project type must load");
            // `Some`, always: the export states the type, so a reopen APPLIES
            // it rather than inheriting whatever the session happens to be in.
            assert_eq!(parsed.metadata.project_type, Some(project_type));
        }
    }

    #[test]
    fn a_scene_saved_before_the_field_existed_carries_no_type_and_inherits_the_session() {
        // Every `.forge` file, publication snapshot and R2 bundle written
        // before #10227 — the key is simply absent, at every supported
        // formatVersion. Spelled by REMOVING the key from a real export rather
        // than hand-writing a file, so the fixture cannot drift from the format.
        //
        // `None`, NOT `Some(ThreeD)`: the loader passes it through and the
        // drain leaves the live resource alone (`ProjectType::apply_request`),
        // so a 2D session that opens this scene stays 2D. Only a fresh engine,
        // which starts at `ProjectType::default()` (3D), comes up 3D with it.
        // Reading absence as `Some(ThreeD)` is what flipped a 2D project to 3D
        // on every legacy load — the review board's major on #10358.
        for version in 1..=3 {
            let mut value: serde_json::Value = serde_json::from_str(&scene_json(ProjectType::TwoD)).unwrap();
            value["formatVersion"] = version.into();
            assert!(
                value["metadata"].as_object_mut().unwrap().remove("projectType").is_some(),
                "the fixture must have carried the key for its removal to mean anything"
            );
            let parsed = parse_scene_file(&value.to_string())
                .unwrap_or_else(|e| panic!("a legacy scene at version {version} must still load: {e}"));
            assert_eq!(parsed.metadata.project_type, None, "version {version}");
            // What the drain does with it, against each session the scene can
            // be opened in — the same call `apply_project_type_changes` makes.
            assert_eq!(
                ProjectType::TwoD.apply_request(parsed.metadata.project_type),
                (ProjectType::TwoD, false),
                "version {version}: a 2D session keeps 2D"
            );
            assert_eq!(
                ProjectType::default().apply_request(parsed.metadata.project_type),
                (ProjectType::ThreeD, false),
                "version {version}: a fresh engine stays at its 3D default"
            );
        }
    }

    #[test]
    fn an_explicit_null_reads_as_absent() {
        // No writer emits `null`, but a hand-edited file or a JS producer
        // could. Option semantics: it is the absence of a statement, not a
        // malformed one, so it inherits like a missing key.
        let json = scene_json(ProjectType::TwoD).replace("\"projectType\":\"2d\"", "\"projectType\":null");
        assert!(json.contains("\"projectType\":null"), "replacement must have happened: {json}");
        assert_eq!(parse_scene_file(&json).expect("null is absence").metadata.project_type, None);
    }

    #[test]
    fn a_metadata_with_no_type_serializes_without_the_key() {
        // `skip_serializing_if`: `None` round-trips as ABSENCE, never as an
        // explicit `null`, so what a producer cannot state it does not write.
        // The export path never builds this (`build_scene_file` always writes
        // `Some`); this pins the wire shape for every other producer.
        let mut scene_file = parse_scene_file(&scene_json(ProjectType::TwoD)).unwrap();
        scene_file.metadata.project_type = None;
        let json = serde_json::to_string(&scene_file).unwrap();
        assert!(!json.contains("projectType"), "{json}");
        assert_eq!(parse_scene_file(&json).unwrap().metadata.project_type, None);
    }

    #[test]
    fn the_field_needs_no_format_version_bump() {
        // An optional key, like `completionMode`: every engine binary already
        // deployed refuses a formatVersion outside 1..=3, so a bump would make
        // new saves unreadable until a WASM rebuild shipped. The key is
        // accepted at every supported version instead.
        for version in 1..=3 {
            let mut value: serde_json::Value = serde_json::from_str(&scene_json(ProjectType::TwoD)).unwrap();
            value["formatVersion"] = version.into();
            let parsed = parse_scene_file(&value.to_string()).unwrap();
            assert_eq!(parsed.metadata.project_type, Some(ProjectType::TwoD), "version {version}");
        }
        let current: serde_json::Value = serde_json::from_str(&scene_json(ProjectType::TwoD)).unwrap();
        assert_eq!(current["formatVersion"], 3, "the writer still emits version 3");
    }

    #[test]
    fn a_value_outside_the_vocabulary_refuses_the_whole_scene() {
        // Scene JSON crosses the remix / published-play trust boundary. An
        // unknown dimension is malformed input, refused with serde's own text
        // naming the key and the accepted spellings — the same strictness every
        // other enum in the file (entityType, anchor, …) already has. `null` is
        // not in this list: it is absence (`an_explicit_null_reads_as_absent`).
        for bad in ["\"4d\"", "\"2D\"", "\"TwoD\"", "2", "true", "{}", "[]"] {
            let json = scene_json(ProjectType::TwoD).replace("\"projectType\":\"2d\"", &format!("\"projectType\":{bad}"));
            assert!(json.contains(&format!("\"projectType\":{bad}")), "replacement must have happened: {json}");
            let error = parse_scene_file(&json).expect_err(&format!("projectType {bad} must be refused"));
            assert!(error.starts_with("Invalid scene file:"), "{error}");
        }
    }

    // --- Bridge wiring pins -------------------------------------------------
    //
    // The bridge is wasm32-only and cannot be reached by native `cargo test`
    // (`lib.rs` gates the module), so the systems that make the field DO
    // anything are pinned textually, the way `pending/query.rs` pins its
    // deferred-query systems. The RULE itself (`ProjectType::apply_request`)
    // is pure and unit-tested in `project_type.rs`; these pins hold the drain
    // to calling it and to reporting the result once per request. Each pin
    // demands an EXECUTABLE occurrence — a line that is not a comment — inside
    // the one block that must carry it (lessons-learned #16), and fails closed
    // when it cannot find the function or the block.

    const BRIDGE_SCENE_IO: &str = include_str!("../bridge/scene_io.rs");
    const BRIDGE_SPRITE: &str = include_str!("../bridge/sprite.rs");
    const BRIDGE_EVENTS: &str = include_str!("../bridge/events.rs");
    const BRIDGE_MOD: &str = include_str!("../bridge/mod.rs");

    /// The body of `fn <name>(`, from its signature to the first `}` at column
    /// zero. Panics when the function is not there: a renamed system must fail
    /// this suite, not pass it vacuously.
    ///
    /// The delimiter is rustfmt's: a function's closing brace is the only `}`
    /// at column 0, so the first `"\n}\n"` after the signature ends the
    /// function. A file that is not rustfmt-clean could put a `}` at column 0
    /// INSIDE a function, and the extract would then stop early and inspect a
    /// fragment — so the braces of the extract are counted over its executable
    /// lines and must balance, which a premature cut cannot satisfy. String
    /// literals are not parsed: a brace-bearing literal inside one of the
    /// pinned functions would have to be balanced too, and none of them has
    /// one today (`format!`-style `{}` pairs are balanced by construction).
    fn fn_body<'a>(source: &'a str, file: &str, name: &str) -> &'a str {
        let needle = format!("fn {name}(");
        let start = source
            .find(&needle)
            .unwrap_or_else(|| panic!("{needle} not found in {file}"));
        let rest = &source[start..];
        let end = rest
            .match_indices("\n}\n")
            .next()
            .map(|(i, _)| i + 3)
            .unwrap_or_else(|| panic!("could not delimit {needle} in {file}"));
        let body = &rest[..end];
        let (open, close) = brace_counts(body);
        assert_eq!(
            open, close,
            "{needle} in {file}: the extract has {open} opening and {close} closing braces — a `}}` at column 0 inside the function cut it short"
        );
        body
    }

    /// Lines of `body` that are code: not blank, not a `//` comment.
    fn executable_lines(body: &str) -> impl Iterator<Item = &str> {
        body.lines()
            .map(str::trim_start)
            .filter(|line| !line.is_empty() && !line.starts_with("//"))
    }

    fn count_executable(body: &str, needle: &str) -> usize {
        executable_lines(body).filter(|line| line.contains(needle)).count()
    }

    /// `{` and `}` on the executable lines of `body`.
    fn brace_counts(body: &str) -> (usize, usize) {
        executable_lines(body).fold((0, 0), |(open, close), line| {
            (open + line.matches('{').count(), close + line.matches('}').count())
        })
    }

    /// The block opened by the first EXECUTABLE line of `body` containing
    /// `opener`, from that line through its matching close brace. A hoisted
    /// statement — moved from inside the block to after it — is outside the
    /// returned text, so a count over it goes to zero. Panics when the opener
    /// is absent or the block never closes.
    fn block_body<'a>(body: &'a str, opener: &str) -> &'a str {
        let mut offset = 0usize;
        let mut start = None;
        let mut depth = 0i32;
        for line in body.split_inclusive('\n') {
            let code = line.trim_start();
            let executable = !code.is_empty() && !code.starts_with("//");
            if start.is_none() {
                if executable && code.contains(opener) {
                    start = Some(offset);
                } else {
                    offset += line.len();
                    continue;
                }
            }
            if executable {
                depth += line.matches('{').count() as i32;
                depth -= line.matches('}').count() as i32;
            }
            offset += line.len();
            if depth == 0 {
                return &body[start.unwrap()..offset];
            }
        }
        match start {
            Some(_) => panic!("unterminated block {opener:?} in: {body}"),
            None => panic!("no executable line contains {opener:?} in: {body}"),
        }
    }

    /// The `.add_systems(Update, <system>…)` call that registers `system` in
    /// `bridge/mod.rs`, from `add_systems(` through its matching `)`. Panics
    /// when the system is registered zero or several times, or only inside a
    /// comment.
    fn registration_of(system: &str) -> &'static str {
        let needle = format!("add_systems(Update, {system}");
        let mut matches = BRIDGE_MOD.match_indices(&needle).map(|(i, _)| i);
        let start = matches.next().unwrap_or_else(|| panic!("{needle} not found in bridge/mod.rs"));
        assert!(matches.next().is_none(), "{needle} appears more than once in bridge/mod.rs");
        let line_start = BRIDGE_MOD[..start].rfind('\n').map_or(0, |i| i + 1);
        assert!(
            !BRIDGE_MOD[line_start..start].trim_start().starts_with("//"),
            "{needle} is only mentioned in a comment"
        );
        let open = start + "add_systems".len();
        let bytes = BRIDGE_MOD.as_bytes();
        let mut depth = 0i32;
        for (off, b) in bytes[open..].iter().enumerate() {
            match b {
                b'(' => depth += 1,
                b')' => {
                    depth -= 1;
                    if depth == 0 {
                        return &BRIDGE_MOD[start..open + off + 1];
                    }
                }
                _ => {}
            }
        }
        panic!("unbalanced add_systems( for {system} in bridge/mod.rs")
    }

    #[test]
    fn apply_scene_load_hands_the_files_type_to_the_queue_untouched() {
        // The load system is at Bevy's 16-parameter cap, so it cannot take
        // `ResMut<ProjectType>`; it hands the saved type to the queue
        // `apply_project_type_changes` drains — which is also what creates the
        // 2D camera. Exactly one request, from the parsed file, as a direct
        // `.push(`: the shape `pending/runtime_drains.rs` recognises as a
        // runtime producer (a `queue_*` helper call is invisible to that scan).
        let body = fn_body(BRIDGE_SCENE_IO, "bridge/scene_io.rs", "apply_scene_load");
        assert_eq!(count_executable(body, "set_project_type_requests.push("), 1, "{body}");
        assert_eq!(count_executable(body, "queue_set_project_type("), 0, "the helper hides the producer from the drain scan");
        // The file's `Option` travels AS IT STANDS. `Some` is applied and
        // `None` inherited by the DRAIN (`ProjectType::apply_request`), so the
        // loader must not default, unwrap or substitute it — a `.unwrap_or(..)`
        // here is the review board's regression in one token.
        let carried: Vec<&str> = executable_lines(body)
            .filter(|line| line.contains("scene_file.metadata.project_type"))
            .collect();
        assert_eq!(
            carried,
            vec!["project_type: scene_file.metadata.project_type,"],
            "the request must carry the FILE's Option, un-defaulted"
        );
    }

    #[test]
    fn apply_scene_export_writes_the_live_resource_not_a_default() {
        let body = fn_body(BRIDGE_SCENE_IO, "bridge/scene_io.rs", "apply_scene_export");
        assert_eq!(count_executable(body, "Res<ProjectType>"), 1, "{body}");
        assert_eq!(count_executable(body, "*project_type,"), 1, "the resource goes into build_scene_file, which writes it as Some");
        assert_eq!(count_executable(body, "ProjectType::default()"), 0);
        assert_eq!(count_executable(body, "ProjectType::ThreeD"), 0);
        assert_eq!(count_executable(body, "ProjectType::TwoD"), 0);
    }

    #[test]
    fn apply_project_type_changes_resolves_each_request_and_reports_the_resource_inside_the_loop() {
        // `PROJECT_TYPE_CHANGED` is how `spriteSlice.projectType` follows the
        // engine instead of only the AI handlers (#10227). The rule is
        // `ProjectType::apply_request` (unit-tested natively); the drain must
        // call it with the request's Option, store what it resolved, and emit
        // ONCE PER REQUEST — inside the loop, a hoist to after it fails here —
        // carrying the RESOURCE, not the request: for `None` that is the
        // unchanged current type, which is the whole point of the report, and
        // it is what lets a store that drifted converge on the engine.
        let body = fn_body(BRIDGE_SPRITE, "bridge/sprite.rs", "apply_project_type_changes");
        let the_loop = block_body(body, "for request in pending.set_project_type_requests.drain(..) {");
        assert_eq!(count_executable(the_loop, "apply_request(request.project_type)"), 1, "{the_loop}");
        assert_eq!(count_executable(the_loop, "*project_type = resolved;"), 1, "{the_loop}");
        assert_eq!(count_executable(the_loop, "emit_project_type_changed(*project_type)"), 1, "{the_loop}");
        assert_eq!(count_executable(body, "emit_project_type_changed("), 1, "exactly one emit in the system, and it is the one inside the loop");
        assert_eq!(count_executable(body, "emit_project_type_changed(resolved)"), 0, "the request's value is not the report");
        assert_eq!(count_executable(body, "continue"), 0, "no request is dropped on the floor");
        let emit = fn_body(BRIDGE_EVENTS, "bridge/events.rs", "emit_project_type_changed");
        assert_eq!(count_executable(emit, "\"PROJECT_TYPE_CHANGED\""), 1, "{emit}");
        assert_eq!(count_executable(emit, "wire_name()"), 1, "the payload spells the type as the web store does");
    }

    #[test]
    fn the_type_drain_runs_after_the_load_and_before_the_export() {
        // Without the edges Bevy orders the three systems freely, and the web
        // side depends on both: `PROJECT_TYPE_CHANGED` must describe the scene
        // that was just loaded, and the export `checkpointRecovery.matchesExpected`
        // compares against the loaded scene must carry that scene's type, not
        // the type of the scene it replaced.
        let drain = registration_of("sprite::apply_project_type_changes");
        assert!(drain.contains(".after(scene_io::apply_scene_load)"), "{drain}");
        let export = registration_of("scene_io::apply_scene_export");
        assert!(export.contains(".after(sprite::apply_project_type_changes)"), "{export}");
        // The edge names a system that is really registered.
        registration_of("scene_io::apply_scene_load");
    }

    #[test]
    fn the_pin_helpers_refuse_a_commented_out_line_a_missing_function_a_truncated_body_and_a_hoisted_emit() {
        // The extractors are the one place this module can report a false
        // pass, so each is asserted on a synthetic corpus (lessons-learned #16).
        let corpus = "fn target(\n) {\n    // queue_set_project_type(gone);\n    live();\n}\n\nfn other() {\n    queue_set_project_type(real);\n}\n";
        let body = fn_body(corpus, "corpus", "target");
        assert_eq!(count_executable(body, "queue_set_project_type("), 0);
        assert_eq!(count_executable(body, "live()"), 1);
        assert_eq!(count_executable(fn_body(corpus, "corpus", "other"), "queue_set_project_type("), 1);
        assert!(std::panic::catch_unwind(|| fn_body(corpus, "corpus", "absent")).is_err());

        // A `}` at column 0 inside a function: the extract stops early and its
        // braces no longer balance, so the helper panics instead of inspecting
        // a fragment that could pass or fail a pin for the wrong reason.
        let truncated = "fn cut() {\n    if x {\n}\n    live();\n}\n";
        assert!(std::panic::catch_unwind(|| fn_body(truncated, "corpus", "cut")).is_err());

        // `block_body`: a statement inside the loop counts; the same statement
        // hoisted to after the loop does not; a commented opener is not the block.
        let opener = "for r in q.drain(..) {";
        let inside = "fn s() {\n    for r in q.drain(..) {\n        if let Some(t) = r {\n            apply(t);\n        }\n        emit(*p);\n    }\n}\n";
        let hoisted = "fn s() {\n    for r in q.drain(..) {\n        if let Some(t) = r {\n            apply(t);\n        }\n    }\n    emit(*p);\n}\n";
        let commented = "fn s() {\n    // for r in q.drain(..) {\n    for r in q.drain(..) {\n        emit(*p);\n    }\n}\n";
        assert_eq!(count_executable(block_body(fn_body(inside, "corpus", "s"), opener), "emit(*p)"), 1);
        assert_eq!(count_executable(block_body(fn_body(hoisted, "corpus", "s"), opener), "emit(*p)"), 0);
        assert_eq!(count_executable(block_body(fn_body(commented, "corpus", "s"), opener), "emit(*p)"), 1);
        assert!(std::panic::catch_unwind(|| block_body(fn_body(inside, "corpus", "s"), "for nothing in here {")).is_err());
    }
}

#[cfg(test)]
mod camera_2d_persistence_tests {
    //! The 2D view is part of the scene (#10464): a game framed at 48 pixels to
    //! a unit used to reopen, and publish, at one.
    use super::*;
    use crate::core::camera_2d::CameraBounds;

    fn scene_of(project_type: ProjectType, camera_2d: Option<Camera2dData>) -> String {
        let mut file = build_scene_file(
            "View",
            project_type,
            &EnvironmentSettings::default(),
            &GlobalAmbientLight::default(),
            &InputMap::default(),
            HashMap::new(),
            &PostProcessingSettings::default(),
            &QualitySettings::default(),
            &AudioBusConfig::default(),
            vec![],
            None,
            None,
        );
        file.state_2d_view(camera_2d.as_ref());
        serde_json::to_string(&file).unwrap()
    }

    fn scene(camera_2d: Option<Camera2dData>) -> String {
        scene_of(ProjectType::TwoD, camera_2d)
    }

    #[test]
    fn the_view_survives_save_and_load() {
        let view = Camera2dData {
            zoom: 48.0,
            pixel_perfect: true,
            bounds: Some(CameraBounds { min_x: -20.0, max_x: 20.0, min_y: 0.0, max_y: 9.0 }),
        };
        let loaded = parse_scene_file(&scene(Some(view.clone()))).unwrap();
        assert_eq!(loaded.camera_2d, Some(view));
        assert_eq!(loaded.view_2d_update().unwrap().zoom, Some(48.0));
    }

    /// The limits of a scene file reach the view unchecked. Reversed ones ended the
    /// engine at every Play, for visitors of a published game too (#10464).
    #[test]
    fn limits_from_a_scene_file_never_end_the_engine() {
        use crate::core::camera_2d::{apply_camera_2d_updates, Managed2dCamera};
        use crate::core::pending_commands::PendingCommands;

        let written = scene(Some(Camera2dData {
            bounds: Some(CameraBounds { min_x: 1.5, max_x: 2.5, min_y: 3.5, max_y: 4.5 }),
            ..Default::default()
        }));
        let mut app = App::new();
        app.init_resource::<PendingCommands>().insert_resource(ProjectType::TwoD).add_systems(Update, apply_camera_2d_updates);
        let camera = app.world_mut().spawn((Managed2dCamera, Camera2dData::default())).id();
        let mut opened = |limits: [&str; 4]| {
            let mut json = written.clone();
            for (from, to) in ["1.5", "2.5", "3.5", "4.5"].into_iter().zip(limits) {
                assert_eq!(json.matches(&format!(":{from}")).count(), 1, "inert fixture: {json}");
                json = json.replace(&format!(":{from}"), &format!(":{to}"));
            }
            let update = parse_scene_file(&json).unwrap().view_2d_update().unwrap();
            app.world_mut().resource_mut::<PendingCommands>().camera_2d_data_updates.push(update);
            app.update();
            app.world().get::<Camera2dData>(camera).unwrap().bounds.clone()
        };

        assert_eq!(
            opened(["20.0", "-20.0", "9.0", "0.0"]),
            Some(CameraBounds { min_x: -20.0, max_x: 20.0, min_y: 0.0, max_y: 9.0 })
        );
        // A number in JSON, and infinite in the engine.
        assert_eq!(opened(["0.0", "1e300", "0.0", "9.0"]), None);
    }

    #[test]
    fn a_3d_scene_neither_saves_a_view_nor_touches_the_2d_camera_when_opened() {
        let json = scene_of(ProjectType::ThreeD, Some(Camera2dData { zoom: 48.0, ..Default::default() }));
        assert!(!json.contains("camera2d"), "{json}");
        assert!(parse_scene_file(&json).unwrap().view_2d_update().is_none());
    }

    #[test]
    fn a_scene_without_a_view_neither_writes_one_nor_fails_to_load() {
        let json = scene(None);
        assert!(!json.contains("camera2d"), "{json}");
        let loaded = parse_scene_file(&json).unwrap();
        assert_eq!(loaded.camera_2d, None);
        // Opened after a zoomed-in scene, it must not keep that zoom.
        assert_eq!(loaded.view_2d_update().unwrap().zoom, Some(1.0));
    }
}
