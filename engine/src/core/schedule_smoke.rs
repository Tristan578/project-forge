//! Native-App schedule smoke test (PF-9452).
//!
//! `win_condition_tests` in `game_components.rs` proves one system, in
//! isolation, has no B0002-class resource-access conflict (`Res<T>` +
//! `ResMut<T>` of the same resource in one schedule). It says nothing about
//! conflicts that only appear once every system in the real, fully-registered
//! `Update` schedule is present together — which is exactly how the
//! `system_win_condition` regression (#8661/PF-837) shipped to production:
//! the isolated test was green, but the real app panicked at Edit->Play.
//!
//! This module builds the closest thing to the real production `App` that a
//! native (non-wasm32) test can construct — using the actual `Plugin::build`
//! implementations below, not restatements of them — and runs one real
//! `Update` tick. Bevy's B0002 detection is static: it walks the declared
//! `SystemParam` access of every system at `Schedule::initialize` time,
//! independent of `run_if` conditions or of whether the resource is even
//! present in the `World` at runtime. So a single `app.update()` with every
//! system registered is sufficient to catch a conflict regardless of
//! `EngineMode` — we don't need to drive Play/Edit transitions here.
//!
//! `App::new()` supplies almost nothing (`MainSchedulePlugin`, type
//! registry, `AppExit`) — every one of the plugins below was added because
//! removing it produced a real "resource does not exist" / "message not
//! initialized" panic when this test was written, not by guessing:
//! `TaskPoolPlugin`/`FrameCountPlugin`/`TimePlugin`/`TransformPlugin`/
//! `AssetPlugin`/input/`GizmoPlugin` for baseline engine services;
//! `PickingPlugin`+`InteractionPlugin`+`MeshPickingPlugin` because
//! `ForgeGizmoPlugin` wraps `transform-gizmo-bevy`, whose systems read
//! `PointerHits`/`RayMap`/`HoverMap` (normally supplied by `DefaultPlugins`'
//! picking group); `WorldSerializationPlugin` (Bevy 0.19's rename of
//! `ScenePlugin`) so `bevy_rapier`'s async-scene-collider system finds the
//! `WorldInstanceSpawner` it reads, as it would under `DefaultPlugins`. None of this pulls in
//! a renderer or window — confirmed by this test actually passing headless.
//!
//! Test-only: never compiled into the wasm build (see `parity_util`'s doc
//! comment for the same pattern), and nothing outside `#[cfg(test)]` may
//! depend on it.

#![cfg(test)]

use bevy::app::{App, TaskPoolPlugin};
use bevy::asset::AssetPlugin;
use bevy::diagnostic::FrameCountPlugin;
use bevy::gizmos::GizmoPlugin;
// `core::input::InputPlugin` / `core::material::MaterialPlugin` shadow Bevy's
// own `InputPlugin` / generic `MaterialPlugin<M>` — alias both sides so the
// import list stays unambiguous instead of relying on `bevy::prelude`'s glob
// silently losing the collision.
use bevy::input::InputPlugin as BevyInputPlugin;
use bevy::pbr::StandardMaterial;
use bevy::picking::mesh_picking::MeshPickingPlugin;
use bevy::picking::{InteractionPlugin, PickingPlugin};
use bevy::prelude::*;
use bevy::world_serialization::WorldSerializationPlugin;
use bevy::time::TimePlugin;

use super::animation::AnimationPlugin;
use super::animation_clip::AnimationClipPlugin;
use super::asset_manager::{AssetRegistry, TextureHandleMap};
use super::audio::AudioBusConfig;
use super::camera::CameraControlPlugin;
use super::custom_wgsl::{CustomShaderRegistry, CustomWgslPlugin};
use super::engine_mode::{EngineMode, SceneSnapshot};
use super::environment::{EnvironmentPlugin, SkyboxHandles};
use super::game_camera::GameCameraPlugin;
use super::game_components::GameComponentsPlugin;
// Editor-only, matching the gate on the `add_plugins` call below.
#[cfg(not(feature = "runtime"))]
use super::gizmo::ForgeGizmoPlugin;
use super::history::HistoryStack;
use super::input::InputPlugin as ForgeInputPlugin;
use super::lighting::LightingPlugin;
use super::lod::{PerformanceMetrics, SimplificationBackend};
use super::material::MaterialPlugin as ForgeMaterialPlugin;
use super::observability::ObservabilityPlugin;
use super::pending::PendingCommands;
use super::physics::PhysicsPlugin;
use super::physics_2d_sim::Physics2dPlugin;
use super::post_processing::PostProcessingPlugin;
use super::project_type::ProjectType;
use super::quality::QualitySettings;
use super::render_errors::RenderErrorReportingPlugin;
use super::scene_file::SceneName;
use super::scene_graph::SceneGraphCache;
use super::selection::{Selection, SelectionChangedEvent};
use super::shader_effects::ShaderEffectsPlugin;
use super::simulation_clock::SimulationClockPlugin;
// Editor-only, matching the gate on the `add_plugins` call below.
#[cfg(not(feature = "runtime"))]
use super::snap::SnapPlugin;
use super::sprite::SortingLayerConfig;
use super::terrain::TerrainChangeEvents;
use super::tilemap::Grid2dConfig;

/// The production plugin roster, read from the real source rather than
/// restated as a number.
///
/// `bridge/mod.rs` is `#[cfg(target_arch = "wasm32")]`-gated at the crate root,
/// so it is never *compiled* into this native test — but `include_str!` reads
/// the file regardless of cfg. That is what lets the exhaustiveness assertion
/// below compare against what production actually registers today instead of
/// against a hand-maintained count that agrees with itself by construction.
const BRIDGE_SRC: &str = include_str!("../bridge/mod.rs");

/// `BRIDGE_SRC` with whole-line `//` comments removed.
///
/// Load-bearing for every scan that keys on a registration literal:
/// `bridge/mod.rs` explains each system set in prose directly ABOVE the
/// registration it describes, so an unstripped scan finds
/// `.in_set(Physics2dWriteSet)` (or `.chain()`) inside a comment and attributes
/// it to whichever registration happens to sit nearby.
fn bridge_code_without_comments() -> String {
    BRIDGE_SRC
        .lines()
        .filter(|line| !line.trim_start().starts_with("//"))
        .collect::<Vec<_>>()
        .join("\n")
}

/// The single `add_systems(...)` registration in `code` that mentions every one
/// of `names`, panicking with a diagnosis if no one group holds them all.
///
/// Returning the GROUP rather than answering a whole-file `contains` is what
/// keeps these assertions unambiguous. `bridge/mod.rs` now has more than one
/// tuple spelled `.chain().in_set(Physics2dWriteSet)`, so a whole-file literal
/// check is satisfied by any of them and stops being a statement about the
/// registration the test names.
///
/// `code` must already be comment-stripped (see `bridge_code_without_comments`).
fn add_systems_group_containing<'a>(code: &'a str, names: &[String], what: &str) -> &'a str {
    let groups: Vec<&str> = code
        .split(".add_systems(")
        .skip(1)
        .filter(|chunk| names.iter().all(|name| chunk.contains(name.as_str())))
        .collect();

    assert_eq!(
        groups.len(),
        1,
        "expected exactly one `add_systems` registration in bridge/mod.rs holding all \
         of the {what} ({names:?}); found {}. Zero means they have been split across \
         groups, which removes every ordering edge between them; more than one means \
         this scan can no longer tell which registration it is asserting about.",
        groups.len(),
    );

    groups[0]
}

/// Plugins `bridge::init_engine` registers that belong to Bevy or a dependency.
/// They carry none of our `core::*` systems, so they are not what this module's
/// coverage is measured against. `DefaultPlugins` is absent on purpose: it is
/// registered as a builder chain (`DefaultPlugins.set(...)`), not a bare path,
/// so the parser below never sees it as a candidate at all.
const THIRD_PARTY_PLUGINS: &[&str] = &["MeshPickingPlugin", "HanabiPlugin"];

/// The first-party plugins `build_full_app` registers for real, spelled the way
/// `bridge/mod.rs` spells them (this module imports two of them under aliases —
/// `ForgeMaterialPlugin`, `ForgeInputPlugin` — because `core::material` and
/// `core::input` shadow Bevy's own types).
const REGISTERED_PLUGINS: &[&str] = &[
    "AnimationClipPlugin",
    "AnimationPlugin",
    "CameraControlPlugin",
    "CustomWgslPlugin",
    "EnvironmentPlugin",
    "ForgeGizmoPlugin",
    "GameCameraPlugin",
    "GameComponentsPlugin",
    "InputPlugin",
    "LightingPlugin",
    "MaterialPlugin",
    "ModeOrderPlugin",
    "ObservabilityPlugin",
    "Physics2dPlugin",
    "PhysicsPlugin",
    "PostProcessingPlugin",
    "RenderErrorReportingPlugin",
    "ShaderEffectsPlugin",
    "SimulationClockPlugin",
    "SnapPlugin",
];

/// Plugins this native test cannot register, with the one-line reason each.
/// Every plugin NOT listed here is registered for real below — this list is
/// the full, explicit account of what native coverage does not reach.
const UNREGISTERED_PLUGINS: &[(&str, &str)] = &[
    (
        "bridge::SelectionPlugin",
        "lives in `bridge/`, which is `#[cfg(target_arch = \"wasm32\")]`-gated \
         at the crate root (engine/src/lib.rs) and does not exist in a native build",
    ),
];

/// Every first-party plugin `bridge/mod.rs` registers, by bare name.
///
/// Deliberately conservative: it counts only `add_plugins(<path>)` where the
/// argument is a single bare path expression, which is the only form the file
/// uses. A tuple registration would slip past it silently and make the
/// exhaustiveness check under-count, so that form is rejected outright rather
/// than quietly tolerated.
fn production_first_party_plugins() -> Vec<String> {
    assert!(
        !BRIDGE_SRC.contains("add_plugins(("),
        "bridge/mod.rs now registers a plugin TUPLE. This parser only understands \
         one plugin per `add_plugins` call and would silently under-count, which \
         would turn the exhaustiveness assertion below into a test that passes \
         because it looked at nothing. Extend the parser first."
    );

    let mut found: Vec<String> = Vec::new();
    for chunk in BRIDGE_SRC.split("add_plugins(").skip(1) {
        let Some(end) = chunk.find(')') else { continue };
        let arg = chunk[..end].trim();
        // Only a bare path is a registration we can attribute. Builder chains
        // (`DefaultPlugins.set(..)`) and struct literals contain characters
        // this rejects, so they are skipped rather than misread.
        if arg.is_empty() || !arg.chars().all(|c| c.is_alphanumeric() || c == '_' || c == ':') {
            continue;
        }
        let name = arg.rsplit("::").next().unwrap_or(arg);
        if THIRD_PARTY_PLUGINS.contains(&name) {
            continue;
        }
        found.push(name.to_string());
    }
    found.sort();
    found.dedup();
    found
}

/// Fails when production gains or loses a plugin without this module following.
///
/// This is the assertion that has to be non-vacuous: the regression it guards
/// (#8661/PF-837) shipped precisely because the production app changed while a
/// test kept measuring an older shape. It therefore compares plugin *names*
/// parsed out of `bridge/mod.rs` against the union of what `build_full_app`
/// registers and what `UNREGISTERED_PLUGINS` excuses — never a count against a
/// count.
#[test]
fn assert_exclusion_list_is_exhaustive() {
    let production = production_first_party_plugins();
    assert!(
        !production.is_empty(),
        "parsed zero plugins out of bridge/mod.rs — the registration shape changed \
         and this check is now measuring nothing"
    );

    let mut accounted: Vec<&str> = REGISTERED_PLUGINS.to_vec();
    accounted.extend(
        UNREGISTERED_PLUGINS
            .iter()
            .map(|(name, _)| name.rsplit("::").next().unwrap_or(name)),
    );

    let unaccounted: Vec<&String> = production
        .iter()
        .filter(|p| !accounted.contains(&p.as_str()))
        .collect();
    assert!(
        unaccounted.is_empty(),
        "bridge/mod.rs registers {unaccounted:?}, which this test neither builds \
         into `build_full_app` nor excuses in UNREGISTERED_PLUGINS. Its schedule \
         is therefore NOT the production schedule. Add the plugin to \
         `build_full_app` (preferred) or record why it cannot be reached natively."
    );

    let stale: Vec<&&str> = accounted
        .iter()
        .filter(|a| !production.iter().any(|p| p == *a))
        .collect();
    assert!(
        stale.is_empty(),
        "this test still accounts for {stale:?}, which bridge/mod.rs no longer \
         registers. Drop them so the coverage claim stays true."
    );
}

/// Builds an `App` carrying every substrate resource/plugin the 16 registered
/// `core::*` plugins need to build and run without a "resource does not
/// exist" panic — a different (and uninteresting, for this test) panic class
/// from the B0002 conflicts under test. Mirrors `bridge::init_engine`'s and
/// `bridge::SelectionPlugin::build`'s registrations; nothing here is invented.
pub(super) fn build_full_app() -> App {
    let mut app = App::new();

    // Runtime substrate `App::new()` doesn't provide (see bevy_app::App::default):
    // task pool, frame counting, Time<T> (Res<Time> is read widely), transform
    // propagation (TransformSystems::Propagate, used as an ordering anchor by
    // bevy_panorbit_camera), asset storage (Assets<T> for meshes/materials/shaders),
    // keyboard/mouse input (ButtonInput<T>, read by capture_input and camera
    // systems), and gizmos (Gizmos system param, read by snap::render_grid_overlay).
    app.add_plugins((
        TaskPoolPlugin::default(),
        FrameCountPlugin,
        TimePlugin,
        TransformPlugin,
        AssetPlugin::default(),
        BevyInputPlugin::default(),
        GizmoPlugin,
        // `ForgeGizmoPlugin` wraps `transform-gizmo-bevy`, whose picking
        // integration reads `PointerHits`/`RayMap` — normally supplied by
        // `DefaultPlugins`' picking group, which we don't have here.
        PickingPlugin,
        InteractionPlugin,
        MeshPickingPlugin,
        // bevy_rapier's async-collider-from-scene system reads the
        // `WorldInstanceSpawner` (0.19's `SceneSpawner`); normally supplied by
        // `DefaultPlugins`.
        WorldSerializationPlugin,
    ));

    // Some plugins reach into `Assets<T>` directly (custom_wgsl, shader_effects
    // via `resource_mut::<Assets<Shader>>()`; material.rs's `sync_material_data`
    // via `ResMut<Assets<StandardMaterial>>`) instead of depending on a plugin
    // that registers them — `init_asset` is the generic, render-pipeline-free
    // way to satisfy that (see `bevy_asset::AssetApp`).
    app.init_asset::<Shader>();
    app.init_asset::<Mesh>();
    app.init_asset::<StandardMaterial>();
    // Bevy 0.19's `GizmoPlugin` adds `SkinnedMeshBoundsGizmoPlugin`, whose
    // `draw_skinned_mesh_bounds` reads `Res<Assets<SkinnedMeshInverseBindposes>>`.
    // `bevy_mesh::MeshPlugin` registers it under `DefaultPlugins`; this harness
    // registers `Mesh` by hand, so it registers the bind poses by hand too.
    app.init_asset::<bevy::mesh::skinning::SkinnedMeshInverseBindposes>();

    // Mirrors `bridge::SelectionPlugin::build`'s resource-init list minus the
    // bridge-private resources (`scripts::PlayTickCache`, `core_systems::PickBuffer`)
    // that only bridge-only systems (excluded above) ever touch.
    app.init_resource::<Selection>()
        .init_resource::<SceneGraphCache>()
        .init_resource::<PendingCommands>()
        .init_resource::<HistoryStack>()
        .init_resource::<EngineMode>()
        .init_resource::<SceneSnapshot>()
        .init_resource::<SceneName>()
        .init_resource::<AssetRegistry>()
        .init_resource::<TextureHandleMap>()
        .init_resource::<AudioBusConfig>()
        .init_resource::<QualitySettings>()
        .init_resource::<SkyboxHandles>()
        .init_resource::<ProjectType>()
        .init_resource::<Grid2dConfig>()
        .init_resource::<PerformanceMetrics>()
        .init_resource::<SimplificationBackend>()
        .init_resource::<CustomShaderRegistry>()
        .init_resource::<SortingLayerConfig>()
        .init_resource::<TerrainChangeEvents>()
        .add_message::<SelectionChangedEvent>();

    // Registered right after `DefaultPlugins` in `bridge::init_engine`. It
    // adds resources only (the render-error handler and its tracker); its
    // drain system lives in the wasm32-only bridge.
    app.add_plugins(RenderErrorReportingPlugin);

    // The `core::*` plugins that own `fn build` (sixteen here, plus the two
    // editor-only ones below). Registration order mirrors
    // `bridge::init_engine` so `.after(...)`/`.before(...)` edges resolve
    // against the same set of already-declared systems/sets.
    //
    // `SimulationClockPlugin` (#10007) is registered on its own: Bevy
    // implements `Plugins` for tuples of at most fifteen, and the tuple below
    // is already full. Its only ordering edge is `.before(TimeSystems)`, which
    // `TimePlugin` above has already declared, so the position is immaterial.
    app.add_plugins(SimulationClockPlugin);
    app.add_plugins(super::engine_mode::ModeOrderPlugin);
    app.add_plugins((
        AnimationPlugin,
        ForgeMaterialPlugin,
        LightingPlugin,
        EnvironmentPlugin,
        PostProcessingPlugin,
        ForgeInputPlugin,
        PhysicsPlugin,
        Physics2dPlugin,
        AnimationClipPlugin,
        ShaderEffectsPlugin,
        CustomWgslPlugin,
        CameraControlPlugin,
        GameCameraPlugin,
        GameComponentsPlugin,
        ObservabilityPlugin,
    ));

    // Editor-only plugins, gated exactly as `bridge::init_engine` gates them.
    #[cfg(not(feature = "runtime"))]
    app.add_plugins((ForgeGizmoPlugin, SnapPlugin));

    app
}

/// The core assertion: constructing the real app and ticking it once must
/// not panic. A B0002 conflict panics inside `app.update()` (schedule
/// initialization happens on first run), before any of our own assertions
/// even execute — so "the test function returns" IS the pass condition.
#[test]
fn full_schedule_has_no_b0002_conflicts() {
    let mut app = build_full_app();
    app.update();
}

/// The live test (`e2e/engine/selectAndDelete.spec.ts`) reads the browser's selection, which a
/// delete empties by itself. This is the engine's, in the real app (#10735). A published game has no
/// selection.
#[cfg(not(feature = "runtime"))]
#[test]
fn the_app_forgets_a_selected_object_that_is_deleted() {
    use super::{entity_id::EntityId, selection::Selection};

    let mut app = build_full_app();
    let object = app.world_mut().spawn(EntityId("gone".into())).id();
    app.world_mut().resource_mut::<Selection>().add(object, "gone".into());
    app.world_mut().despawn(object);
    app.update();
    assert!(app.world().resource::<Selection>().entities.is_empty());
}

/// Every bridge system that drains a `*_resyncs` queue must be ordered after
/// the undo/redo arms that fill it.
///
/// The arms in `core/entity_factory.rs` are pure Rust and cannot emit, so they
/// push onto a `PendingCommands` resync queue and depend on a bridge system
/// draining it *in the same frame*. Those drains sit in plain, non-`.chain()`ed
/// `Update` tuples, where Bevy is free to schedule the drain ahead of the arm —
/// and which side wins reshuffles whenever any unrelated system is added
/// (this is the same ambiguity that took the live engine smoke gate red on
/// #9493). `ResyncDrainSet.after(EditorApplySet)` is the constraint that
/// removes the ambiguity; this test is what keeps it attached.
///
/// The drain roster is DERIVED from `bridge/` source, not listed here, so a
/// future resync queue with a new drain system is caught on the commit that
/// adds it rather than being silently exempt. The directory is read at test
/// runtime because `include_str!` cannot enumerate a directory; a missing or
/// unreadable `bridge/` fails the test loudly rather than vacuously passing.
#[test]
fn every_resync_drain_is_ordered_after_the_undo_arms() {
    let bridge_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/bridge");
    let entries = std::fs::read_dir(&bridge_dir)
        .unwrap_or_else(|e| panic!("cannot read {}: {e}", bridge_dir.display()));

    let mut drains: Vec<String> = Vec::new();
    for entry in entries {
        let path = entry.expect("unreadable dir entry").path();
        if path.extension().and_then(|e| e.to_str()) != Some("rs") {
            continue;
        }
        let src = std::fs::read_to_string(&path)
            .unwrap_or_else(|e| panic!("cannot read {}: {e}", path.display()));
        let mut current_fn: Option<String> = None;
        for line in src.lines() {
            // Matches `fn`, `pub fn`, and `pub(super) fn` / `pub(crate) fn` —
            // the drains use more than one visibility, and a parser that knew
            // only `pub fn` skipped straight past `apply_reverb_zone_commands`.
            let trimmed = line.trim_start();
            let after_vis = trimmed
                .strip_prefix("pub")
                .map(|rest| rest.trim_start_matches(|c| c != 'f' && c != '\n'))
                .unwrap_or(trimmed);
            if let Some(rest) = after_vis.strip_prefix("fn ") {
                current_fn = rest.split('(').next().map(|n| n.trim().to_string());
            }
            if line.contains("_resyncs.drain(") {
                let name = current_fn.clone().unwrap_or_else(|| {
                    panic!("{}: a `_resyncs.drain(` with no enclosing `pub fn`", path.display())
                });
                if !drains.contains(&name) {
                    drains.push(name);
                }
            }
        }
    }

    // A parser that finds nothing would make every assertion below vacuous.
    // Two drains exist today (skeleton2d, reverb zones); fewer means the scan
    // broke, not that the hazard went away.
    assert!(
        drains.len() >= 2,
        "found only {} resync drain(s) in {} — the scan is broken, not the code",
        drains.len(),
        bridge_dir.display(),
    );

    for name in &drains {
        assert!(
            BRIDGE_SRC.contains(&format!("{name}.in_set(ResyncDrainSet)")),
            "`{name}` drains a resync queue but is not registered with \
             `.in_set(ResyncDrainSet)` in bridge/mod.rs. Without it Bevy may run \
             the drain before `apply_undo_requests` fills the queue, and the \
             editor mirror silently lags one frame behind every undo.",
        );
    }

    assert!(
        BRIDGE_SRC.contains("ResyncDrainSet.after(EditorApplySet)"),
        "bridge/mod.rs no longer orders `ResyncDrainSet` after `EditorApplySet`, \
         so membership in the set constrains nothing.",
    );
}

/// Every report about the selected object must come after the browser was told which
/// object that is (#10665).
///
/// The browser empties the Inspector when it hears of a new selection, so a report that
/// came first would be lost: the object would show no physics though it has some. The
/// reports therefore listen to `SelectionReported`, which only `emit_selection_events`
/// writes, and they stand after it in the same chained tuple.
///
/// The roster is every `fn emit_*_on_selection` in `bridge/`.
#[test]
fn every_selection_report_follows_the_selection_event() {
    let bridge_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/bridge");
    let first = BRIDGE_SRC
        .find("core_systems::emit_selection_events,")
        .expect("`emit_selection_events` is not registered in a tuple in bridge/mod.rs");
    let end = first + BRIDGE_SRC[first..].find(").chain().in_set(EditorEmitSet)")
        .expect("the selection tuple is no longer chained in `EditorEmitSet`");
    let tuple = &BRIDGE_SRC[first..end];
    assert!(!tuple.contains(".add_systems("), "the slice runs past its own registration:\n{tuple}");

    let mut found = 0;
    for entry in std::fs::read_dir(&bridge_dir).expect("cannot read src/bridge") {
        let src = std::fs::read_to_string(entry.expect("unreadable dir entry").path()).expect("unreadable source");
        for function in src.split("pub(super) fn ").skip(1) {
            let name = function.split('(').next().unwrap_or_default();
            if !(name.starts_with("emit_") && name.ends_with("_on_selection")) {
                continue;
            }
            found += 1;
            let parameters = function.split("\n) {").next().unwrap_or_default();
            assert!(parameters.contains("MessageReader<SelectionReported>"),
                "`{name}` must listen to `SelectionReported`, not `SelectionChangedEvent`");
            assert!(tuple.contains(&format!("::{name},")),
                "`{name}` must stand after `emit_selection_events` in the chained tuple");
        }
    }
    assert!(found >= 14, "found only {found} selection reports: the scan is broken");
}

/// The scene-graph emit must be ordered after the scene-graph build.
///
/// `build_scene_graph` (core) rebuilds `SceneGraphCache::data` and raises
/// `dirty`; `emit_scene_graph_updates` (bridge) emits when dirty. They are
/// registered in two SEPARATE `add_systems(PostUpdate, ...)` calls, and
/// `.chain()` constrains only the tuple it is attached to — so without an
/// explicit edge between the groups Bevy may run the emit first and hand the
/// editor the PREVIOUS frame's graph. Which way it falls is decided by the
/// topological sort, i.e. it can flip when an unrelated system is registered
/// anywhere in the schedule. That is the same ambiguity class that took the
/// engine smoke gate red on #9493, and it is why this edge gets a test rather
/// than a comment (#9509).
///
/// The emit group is LOCATED by parsing, not hardcoded by line, so moving the
/// registration keeps the test honest instead of quietly matching nothing. Both
/// legal shapes are accepted: an explicit `.after(...)` edge on the emit group,
/// or the two systems chained inside one tuple with the build first.
#[test]
fn scene_graph_emit_is_ordered_after_the_build() {
    const BUILD: &str = "scene_graph::build_scene_graph";
    const EMIT: &str = "core_systems::emit_scene_graph_updates";

    // Cut the `add_systems(PostUpdate, ...)` registration that contains the
    // emit, up to the `;` that ends the statement, so `.after(...)` attached
    // after the closing paren is inside the slice.
    let emit_at = BRIDGE_SRC
        .find(EMIT)
        .unwrap_or_else(|| panic!("`{EMIT}` is not registered in bridge/mod.rs at all"));
    let stmt_start = BRIDGE_SRC[..emit_at]
        .rfind(".add_systems(")
        .expect("no `.add_systems(` precedes the scene-graph emit");
    let stmt_len = BRIDGE_SRC[stmt_start..]
        .find(';')
        .expect("the scene-graph emit's add_systems call is never terminated");
    let stmt = &BRIDGE_SRC[stmt_start..stmt_start + stmt_len];

    // Fail closed: a parse that produced a slice too small to hold either shape
    // would make the assertion below pass on nothing.
    assert!(
        stmt.contains(EMIT) && stmt.contains("PostUpdate"),
        "the parsed registration does not look like the PostUpdate emit group — \
         extend this parser rather than relaxing the assertion. Got:\n{stmt}",
    );

    let explicit_edge = stmt.contains(&format!("after({BUILD})"));
    let chained_together = stmt.contains(BUILD)
        && stmt.contains(".chain()")
        && stmt.find(BUILD) < stmt.find(EMIT);

    assert!(
        explicit_edge || chained_together,
        "`emit_scene_graph_updates` is no longer ordered after `build_scene_graph`.\n\
         `.chain()` orders only within its own tuple, and these two are registered in \
         separate `add_systems(PostUpdate, ...)` calls, so dropping the edge leaves them \
         AMBIGUOUS: Bevy may emit the previous frame's scene graph, and which way it falls \
         flips when any unrelated system is registered (#9493 / #9509).\n\
         Restore `.after({BUILD})` on the emit group, or chain both systems into one tuple \
         with the build first. Registration found:\n{stmt}",
    );
}

/// Nothing takes the scene graph in a published game, so nothing would clear the mark that it
/// changed, and it would be built again in every frame (#10628). And the browser waits for a
/// graph after each load, which `send_graph_of_next_scene` has sent.
#[test]
fn the_scene_graph_is_only_built_in_the_editor() {
    let source = bridge_code_without_comments();
    let editor = source
        .rfind("#[cfg(not(feature = \"runtime\"))]\n        {")
        .expect("bridge/mod.rs has no editor-only block");
    for system in ["scene_graph::build_scene_graph)", "scene_graph::send_graph_of_next_scene"] {
        let first = source.find(system).unwrap_or_else(|| panic!("`{system}` is not registered"));
        assert!(first > editor, "`{system}` is registered outside of the editor-only block");
    }
}

/// A move must run after every system that makes objects under a chosen id (#10629). Without
/// the edge Bevy may run it first, and it is refused: the object is not there yet.
#[test]
fn moves_in_the_hierarchy_follow_the_systems_that_make_objects() {
    let code = bridge_code_without_comments();
    let at = code.find("core::reparent::apply_reparent_requests").expect("registered");
    let registration = code[at..].split(".add_systems(").next().unwrap();
    // Each system that asks `is_valid_override_id` takes an id from its caller.
    let mut makers = 0;
    for (module, source) in [
        ("entity_factory", include_str!("entity_factory.rs")),
        ("sprite", include_str!("../bridge/sprite.rs")),
        ("procedural", include_str!("../bridge/procedural.rs")),
        ("mesh_ops", include_str!("../bridge/mesh_ops.rs")),
        ("scene_io", include_str!("../bridge/scene_io.rs")),
    ] {
        let production = source.split("#[cfg(test)]").next().unwrap();
        for function in production.split("\npub").skip(1) {
            let Some(name) = function.split("fn apply_").nth(1).and_then(|rest| rest.split('(').next()) else { continue };
            if function.contains("is_valid_override_id(id) =>") {
                makers += 1;
                let edge = format!(".after({module}::apply_{name})");
                assert!(registration.contains(&edge), "missing {edge} in:\n{registration}");
            }
        }
    }
    assert!(makers >= 2, "found only {makers} systems that take an id");
}

/// The 2D physics command systems must run before the mode change.
///
/// `apply_physics2d_toggles` and `apply_physics2d_updates` are `.chain()`ed so
/// that enabling and configuring a body in the same frame is deterministic. But
/// `bridge::core_systems::apply_mode_change_requests` reads the SAME
/// `Physics2dData` / `Physics2dEnabled` for the snapshot of Play, and writes them
/// back on Stop. Without an edge between them, a mode change in the frame of a 2D
/// physics edit is the coin flip the `.chain()` was added to remove (PF-1172 / #9274).
///
/// #9274 chose the other order, to keep an edit that is sent in the frame of Stop.
/// But the engine cannot tell it from a command of the game, which then stayed in
/// the authored scene (#10616), and an edit sent with Play missed the snapshot, so
/// Stop undid it (#10641).
///
/// The 2D writer roster is DERIVED from `bridge/physics.rs` rather than listed
/// here, so a future `apply_physics2d_*` system that writes these components and
/// forgets the set is caught on the commit that adds it. Membership is only half
/// the guarantee — a set nobody orders constrains nothing — so the edge itself is
/// asserted too.
#[test]
fn physics2d_writers_run_before_the_mode_change() {
    assert!(
        bridge_code_without_comments().contains("configure_sets(Update, Physics2dWriteSet.in_set(PlayCommandSet))"),
        "`Physics2dWriteSet` left `PlayCommandSet`, whose edge puts it before \
         `ModeRestoreSet`. A mode change can again race a 2D physics edit of the same frame.",
    );

    assert!(
        BRIDGE_SRC.contains("core_systems::apply_mode_change_requests.in_set(ModeRestoreSet)"),
        "`apply_mode_change_requests` left `ModeRestoreSet`. It is the snapshot restore \
         the 2D physics writers are ordered against; without membership the edge above \
         orders nothing.",
    );

    // Derive the writer roster from the source rather than hardcoding it.
    let physics_src = {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/bridge/physics.rs");
        std::fs::read_to_string(&path)
            .unwrap_or_else(|e| panic!("cannot read {}: {e}", path.display()))
    };

    // A writer is a `apply_physics2d_*` system whose body inserts one of the two
    // components. The joint/force/raycast 2D systems are deliberately NOT here:
    // they touch different components and have no stake in this precedence.
    let mut writers: Vec<String> = Vec::new();
    let mut current_fn: Option<String> = None;
    for line in physics_src.lines() {
        let trimmed = line.trim_start();
        let after_vis = trimmed
            .strip_prefix("pub")
            .map(|rest| rest.trim_start_matches(|c| c != 'f' && c != '\n'))
            .unwrap_or(trimmed);
        if let Some(rest) = after_vis.strip_prefix("fn ") {
            current_fn = rest.split('(').next().map(|n| n.trim().to_string());
        }
        let inserts_2d_body = line.contains(".insert(Physics2dData")
            || line.contains(".insert(Physics2dEnabled")
            || line.contains(".insert(new_physics");
        if inserts_2d_body {
            if let Some(name) = current_fn.clone() {
                if name.starts_with("apply_physics2d") && !writers.contains(&name) {
                    writers.push(name);
                }
            }
        }
    }

    // Fail closed. Two writers exist today; finding fewer means the scan broke,
    // not that the hazard went away — and an empty roster would make the loop
    // below assert nothing at all.
    assert!(
        writers.len() >= 2,
        "found only {} `apply_physics2d_*` component writer(s) in bridge/physics.rs — \
         the scan is broken, not the code. Found: {writers:?}",
        writers.len(),
    );

    for name in &writers {
        assert!(
            BRIDGE_SRC.contains(name),
            "`{name}` writes Physics2dData/Physics2dEnabled but is not registered in \
             bridge/mod.rs at all.",
        );
    }

    // Both known writers are registered as one chained tuple carrying the set, so
    // assert the tuple rather than each name: `.in_set()` applies to the whole
    // group. A new writer registered OUTSIDE that tuple would be caught by the
    // roster loop above only if it is also missing from mod.rs, so pin the shape.
    //
    // Scoped to THIS registration, not asserted as a whole-file literal. The 2D
    // joint tuple is now `.chain().in_set(Physics2dWriteSet)` too, so a
    // `BRIDGE_SRC.contains(...)` check is satisfied by the joint group and would
    // stay green with the set deleted from the writer group entirely.
    let bridge_code = bridge_code_without_comments();
    let writer_group = add_systems_group_containing(&bridge_code, &writers, "2D physics writers");

    assert!(
        writer_group.contains(".chain().in_set(Physics2dWriteSet)"),
        "the 2D physics writer tuple no longer carries `.chain().in_set(Physics2dWriteSet)`. \
         Writers found in bridge/physics.rs: {writers:?}. Each must be inside a group \
         that joins the set, or the mode-restore ordering does not apply to it — and the \
         `.chain()` is what makes `apply_physics2d_updates` merge onto the default \
         `apply_physics2d_toggles` inserted rather than the reverse.",
    );
}

/// The three 2D **joint** appliers must carry `Physics2dWriteSet` membership AND
/// be chained in create -> update -> remove order.
///
/// Sibling to `physics2d_writers_run_before_the_mode_change` rather than
/// an extension of it: that test's roster is deliberately scoped to the systems
/// writing `Physics2dData`/`Physics2dEnabled` ("the joint/force/raycast 2D
/// systems are deliberately NOT here"), so it never looked at this tuple at all.
/// It must be looked at: `apply_mode_change_requests` inserts and removes
/// `PhysicsJoint2d` on a Play->Edit restore, so an unordered joint applier
/// re-opens exactly the race #9550 closed — and `apply_update_joint2d_requests`
/// loses that race SILENTLY, because it reads `Query<&mut PhysicsJoint2d>`
/// directly and simply matches nothing.
///
/// Both tests now scope their `.chain().in_set(Physics2dWriteSet)` check to the
/// `add_systems` group holding their own roster. They used to be able to share a
/// whole-file literal because only one registration carried that spelling; two
/// do today, so a whole-file `contains` would let either test pass on the other
/// test's registration.
///
/// The roster is DERIVED from `bridge/physics.rs` by function NAME, not by
/// which component a body mentions: `apply_create_joint2d_requests` inserts
/// `request.joint_data.clone()` and never names `PhysicsJoint2d` at all, so a
/// body scan would find two of the three and report the third as absent rather
/// than unregistered.
#[test]
fn joint2d_appliers_carry_the_physics2d_write_set() {
    let physics_src = {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/bridge/physics.rs");
        std::fs::read_to_string(&path)
            .unwrap_or_else(|e| panic!("cannot read {}: {e}", path.display()))
    };

    let mut appliers: Vec<String> = Vec::new();
    for line in physics_src.lines() {
        let trimmed = line.trim_start();
        let after_vis = trimmed
            .strip_prefix("pub(super) ")
            .or_else(|| trimmed.strip_prefix("pub "))
            .unwrap_or(trimmed);
        if let Some(rest) = after_vis.strip_prefix("fn ") {
            if let Some(name) = rest.split('(').next().map(|n| n.trim().to_string()) {
                if name.starts_with("apply_") && name.contains("joint2d") {
                    if !appliers.contains(&name) {
                        appliers.push(name);
                    }
                }
            }
        }
    }

    // Fail closed. Create/update/remove exist today; finding fewer means the scan
    // broke, not that the hazard went away — and an empty roster would make the
    // loop below assert nothing at all (lesson #9).
    assert!(
        appliers.len() >= 3,
        "found only {} `apply_*joint2d*` system(s) in bridge/physics.rs — the scan is \
         broken, not the code. Found: {appliers:?}",
        appliers.len(),
    );

    // Membership is computed from the source, not asserted as a literal: more
    // than one registration is now spelled `.chain().in_set(Physics2dWriteSet)`,
    // so a whole-file literal is satisfied by whichever one happens to survive
    // and stops being a statement about this tuple.
    let bridge_code = bridge_code_without_comments();

    let members: String = bridge_code
        .split(".add_systems(")
        .filter(|chunk| chunk.contains(".in_set(Physics2dWriteSet)"))
        .collect::<Vec<_>>()
        .join("\n");

    assert!(
        !members.is_empty(),
        "no `add_systems` registration in bridge/mod.rs carries \
         `.in_set(Physics2dWriteSet)` once comments are stripped — either the set is \
         gone entirely or this scan no longer matches the registration syntax.",
    );

    for name in &appliers {
        assert!(
            BRIDGE_SRC.contains(name),
            "`{name}` applies 2D joint commands but is not registered in bridge/mod.rs \
             at all.",
        );
        assert!(
            members.contains(name),
            "`{name}` is registered in bridge/mod.rs OUTSIDE any group carrying \
             `.in_set(Physics2dWriteSet)`, so its order against `ModeRestoreSet` \
             is not fixed. It writes `PhysicsJoint2d`, which \
             `apply_mode_change_requests` inserts and removes on a Play->Edit restore, so \
             a Stop landing in the same frame as a 2D joint command resolves by \
             topological accident. 2D joint systems found: {appliers:?}.",
        );
    }

    // Membership in the set orders the three against the RESTORE. It says nothing
    // about how they order against each other, and they must:
    // `apply_create_joint2d_requests` inserts `PhysicsJoint2d` through deferred
    // `Commands`, while `apply_update_joint2d_requests` reads
    // `Query<(&EntityId, &mut PhysicsJoint2d)>` immediately. Bevy inserts an
    // `ApplyDeferred` at every EXPLICIT ordering edge and at none otherwise, so a
    // bare tuple loses a same-frame `create_joint_2d` + `set_joint_2d` pair
    // SILENTLY — the update matches nothing and still returns Ok.
    let joint_group = add_systems_group_containing(&bridge_code, &appliers, "2D joint appliers");

    assert!(
        joint_group.contains(".chain()"),
        "the 2D joint applier tuple in bridge/mod.rs carries no `.chain()`. Bevy gives an \
         unchained tuple NO ordering edge, and therefore no `ApplyDeferred` flush, between \
         its members: `apply_create_joint2d_requests` inserts `PhysicsJoint2d` through \
         deferred `Commands` and `apply_update_joint2d_requests` reads it through an \
         immediate `Query<&mut PhysicsJoint2d>`, so a `create_joint_2d` and a \
         `set_joint_2d` in the same frame lose the update. That resolution is \
         stable-but-unspecified, so it will not surface by repeating a test run — it \
         flips when any unrelated system is added. Group found: {joint_group:?}",
    );

    // The edge alone is not enough — `.chain()` orders the tuple exactly as
    // written, so the written order is the behaviour. The update must see what the
    // create inserted, and the remove must act on the state the update left.
    let expected_order = [
        "apply_create_joint2d_requests",
        "apply_update_joint2d_requests",
        "apply_remove_joint2d_requests",
    ];
    let positions: Vec<(&str, usize)> = expected_order
        .iter()
        .map(|name| {
            let at = joint_group.find(name).unwrap_or_else(|| {
                panic!(
                    "`{name}` is not in the chained 2D joint group. The roster scan above \
                     accepts any `apply_*joint2d*` name, so this means create/update/remove \
                     have been renamed and this order assertion needs updating with them. \
                     Group found: {joint_group:?}"
                )
            });
            (*name, at)
        })
        .collect();

    assert!(
        positions.windows(2).all(|w| w[0].1 < w[1].1),
        "the chained 2D joint appliers are registered in the wrong order. `.chain()` \
         orders them exactly as written, so it must read create -> update -> remove: the \
         update reads the `PhysicsJoint2d` the create inserts, and the remove must act on \
         the state the update left. Found (name, byte offset): {positions:?}",
    );
}

/// The three **3D** joint appliers must be chained in create -> update -> remove
/// order, for the identical reason as the 2D three.
///
/// `apply_create_joint_requests` takes `Commands` and inserts `JointData`
/// deferred; `apply_update_joint_requests` takes
/// `Query<(&EntityId, &mut crate::core::physics::JointData)>` and reads it
/// immediately. A bare tuple gives Bevy no ordering edge, therefore no
/// `ApplyDeferred` flush, so a `create_joint` and a `set_joint` dispatched in the
/// same frame lose the update — which returns Ok having matched nothing.
///
/// No `Physics2dWriteSet` half here: the 3D restore arm in
/// `apply_mode_change_requests` does not insert or remove `JointData`, so the
/// mode-restore race the 2D set exists to close has no 3D counterpart. Only the
/// intra-tuple edge is asserted.
///
/// This is NOT the deliberately-unchained 3D case. That one is
/// `apply_physics_updates` / `apply_physics_toggles`, which
/// `executors/engineDispatch.ts` splits across two frames with an explicit
/// `waitForEngineFrame` precisely because they carry no edge; see
/// `.claude/rules/gotchas-engine.md`. Do not chain that pair to match this one.
#[test]
fn joint3d_appliers_are_chained_in_create_update_remove_order() {
    let physics_src = {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/bridge/physics.rs");
        std::fs::read_to_string(&path)
            .unwrap_or_else(|e| panic!("cannot read {}: {e}", path.display()))
    };

    // Roster from the source, so a fourth 3D joint applier joins the assertion
    // instead of being silently outside it. `joint2d` names are excluded because
    // they are their own tuple with its own test above.
    let mut appliers: Vec<String> = Vec::new();
    for line in physics_src.lines() {
        let trimmed = line.trim_start();
        let after_vis = trimmed
            .strip_prefix("pub(super) ")
            .or_else(|| trimmed.strip_prefix("pub "))
            .unwrap_or(trimmed);
        if let Some(rest) = after_vis.strip_prefix("fn ") {
            if let Some(name) = rest.split('(').next().map(|n| n.trim().to_string()) {
                if name.starts_with("apply_") && name.contains("joint") && !name.contains("joint2d")
                {
                    if !appliers.contains(&name) {
                        appliers.push(name);
                    }
                }
            }
        }
    }

    // Fail closed (lesson #9): create/update/remove exist today, so fewer than
    // three means the scan broke rather than the hazard going away — and an empty
    // roster would make `add_systems_group_containing` match every group.
    assert!(
        appliers.len() >= 3,
        "found only {} `apply_*joint*` (non-2D) system(s) in bridge/physics.rs — the scan \
         is broken, not the code. Found: {appliers:?}",
        appliers.len(),
    );

    let bridge_code = bridge_code_without_comments();
    let joint_group = add_systems_group_containing(&bridge_code, &appliers, "3D joint appliers");

    assert!(
        joint_group.contains(".chain()"),
        "the 3D joint applier tuple in bridge/mod.rs carries no `.chain()`. Bevy gives an \
         unchained tuple NO ordering edge, and therefore no `ApplyDeferred` flush, between \
         its members: `apply_create_joint_requests` inserts `JointData` through deferred \
         `Commands` and `apply_update_joint_requests` reads it through an immediate \
         `Query<&mut JointData>`, so a `create_joint` and a `set_joint` in the same frame \
         lose the update. That resolution is stable-but-unspecified, so it will not \
         surface by repeating a test run — it flips when any unrelated system is added. \
         Group found: {joint_group:?}",
    );

    let expected_order = [
        "apply_create_joint_requests",
        "apply_update_joint_requests",
        "apply_remove_joint_requests",
    ];
    let positions: Vec<(&str, usize)> = expected_order
        .iter()
        .map(|name| {
            let at = joint_group.find(name).unwrap_or_else(|| {
                panic!(
                    "`{name}` is not in the chained 3D joint group. The roster scan above \
                     accepts any non-2D `apply_*joint*` name, so this means \
                     create/update/remove have been renamed and this order assertion needs \
                     updating with them. Group found: {joint_group:?}"
                )
            });
            (*name, at)
        })
        .collect();

    assert!(
        positions.windows(2).all(|w| w[0].1 < w[1].1),
        "the chained 3D joint appliers are registered in the wrong order. `.chain()` \
         orders them exactly as written, so it must read create -> update -> remove: the \
         update reads the `JointData` the create inserts, and the remove must act on the \
         state the update left. Found (name, byte offset): {positions:?}",
    );
}

/// The skybox appliers must be registered as ONE chained group, creators first.
///
/// `apply_set_skybox_requests` and `apply_custom_skybox_requests` insert
/// `bevy::light::Skybox` through deferred `Commands`;
/// `apply_update_skybox_requests` and `apply_environment_updates` mutate it
/// through an immediate `Query<&mut Skybox>`. Bevy gives a bare tuple no ordering
/// edge and therefore no `ApplyDeferred` flush, and shared `EditorApplySet`
/// membership is not an edge either — a set orders its members against OTHER
/// sets, never against each other. So before this was chained, a same-frame
/// `set_skybox` + `update_skybox` silently lost the brightness: the mutator
/// matched nothing while `EnvironmentSettings` still updated and still emitted,
/// leaving the inspector reading the new value over a stale render until the next
/// `set_skybox`. That resolution is stable-but-unspecified, so it does not
/// surface by repeating a test run — it flips when any unrelated system is added.
///
/// Same hazard family as `joint3d_appliers_are_chained_in_create_update_remove_order`.
#[test]
fn skybox_appliers_are_chained_with_the_creators_before_the_mutators() {
    let material_src = {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/bridge/material.rs");
        std::fs::read_to_string(&path)
            .unwrap_or_else(|e| panic!("cannot read {}: {e}", path.display()))
    };

    // Roster from the source, so a fifth skybox applier joins the assertion
    // instead of being silently outside it. NB these are `pub(super) fn`: a scan
    // matching only `pub fn` returns an empty roster and reads as "nothing found"
    // rather than as a broken parser.
    let mut appliers: Vec<String> = Vec::new();
    for line in material_src.lines() {
        let trimmed = line.trim_start();
        let after_vis = trimmed
            .strip_prefix("pub(super) ")
            .or_else(|| trimmed.strip_prefix("pub "))
            .unwrap_or(trimmed);
        if let Some(rest) = after_vis.strip_prefix("fn ") {
            if let Some(name) = rest.split('(').next().map(|n| n.trim().to_string()) {
                if name.starts_with("apply_") && name.contains("skybox") && !appliers.contains(&name)
                {
                    appliers.push(name);
                }
            }
        }
    }

    // Fail closed (lesson #9): set/custom/update/remove all exist today, so fewer
    // than four means the scan broke rather than the hazard going away — and an
    // empty roster would make `add_systems_group_containing` match every group.
    assert!(
        appliers.len() >= 4,
        "found only {} `apply_*skybox*` system(s) in bridge/material.rs — the scan is \
         broken, not the code. Found: {appliers:?}",
        appliers.len(),
    );

    let bridge_code = bridge_code_without_comments();
    let skybox_group = add_systems_group_containing(&bridge_code, &appliers, "skybox appliers");

    assert!(
        skybox_group.contains(".chain()"),
        "the skybox applier tuple in bridge/mod.rs carries no `.chain()`. Membership in \
         `EditorApplySet` is NOT an ordering edge between the tuple's own members, so \
         without `.chain()` Bevy inserts no `ApplyDeferred` between the deferred \
         `Commands::insert` of the setters and the immediate `Query<&mut Skybox>` of the \
         updaters: a `set_skybox` and an `update_skybox` in the same frame lose the \
         brightness, and `EnvironmentSettings` still emits the new value so the UI reads \
         correct over a stale render. Group found: {skybox_group:?}",
    );

    let expected_order = [
        "apply_set_skybox_requests",
        "apply_custom_skybox_requests",
        "apply_update_skybox_requests",
        "apply_environment_updates",
        "apply_remove_skybox_requests",
    ];
    let positions: Vec<(&str, usize)> = expected_order
        .iter()
        .map(|name| {
            let at = skybox_group.find(name).unwrap_or_else(|| {
                panic!(
                    "`{name}` is not in the chained skybox group. `apply_environment_updates` \
                     belongs there because it writes `skybox.brightness` too — outside the \
                     chain it is the same lost-mutation bug under a different command. The \
                     roster scan above accepts any `apply_*skybox*` name, so a miss here \
                     means one of these was renamed or moved and this order assertion needs \
                     updating with it. Group found: {skybox_group:?}"
                )
            });
            (*name, at)
        })
        .collect();

    assert!(
        positions.windows(2).all(|w| w[0].1 < w[1].1),
        "the chained skybox appliers are registered in the wrong order. `.chain()` orders \
         them exactly as written, so every system that INSERTS `Skybox` must precede every \
         system that mutates it, and the remove must come last so it acts on the state the \
         mutators left. Found (name, byte offset): {positions:?}",
    );
}

/// What a script sent in the frame of Stop must not outlive the restore (#10579).
///
/// The edge itself is in `GameCameraPlugin`, where native tests run it. These
/// systems live in or are registered by the wasm32-only bridge, so their
/// membership can only be read from the source.
#[test]
fn script_commands_are_applied_before_the_mode_restore() {
    let code = bridge_code_without_comments();
    for system in [
        "entity_factory::apply_spawn_requests",
        "entity_factory::apply_delete_requests",
        "entity_factory::apply_material_updates",
        "core_systems::apply_pending_transforms",
        "core_systems::apply_pending_visibility",
        "audio::apply_audio_updates",
        "audio::apply_audio_bus_changes",
        "particles::apply_particle_toggles",
        "particles::apply_particle_updates",
        "sprite::apply_paint_tile_requests",
        "sprite::apply_erase_tile_requests",
        "sprite::apply_fill_tiles_requests",
        "sprite::apply_set_tile_collision_shape_requests",
        "skeleton2d::apply_skeleton2d_creates",
        "skeleton2d::apply_bone2d_adds",
        "skeleton2d::apply_bone2d_removes",
        "skeleton2d::apply_bone2d_updates",
        "skeleton2d::apply_skeletal_animation2d_plays",
        "skeleton2d::apply_skeleton2d_skin_sets",
    ] {
        let registered: Vec<&str> = code
            .split(".add_systems(")
            .skip(1)
            // Not where it only anchors another system.
            .filter(|group| {
                let mut parts = group.split(system);
                let before = parts.next().unwrap_or_default();
                parts.next().is_some() && !before.ends_with(".before(") && !before.ends_with(".after(")
            })
            .collect();
        assert_eq!(registered.len(), 1, "`{system}` has {} registrations", registered.len());
        let group = registered[0];
        let own = format!("{system}.in_set(PlayCommandSet)");
        let compact: String = group.split_whitespace().collect();
        assert!(
            compact.contains(&own) || compact.contains(").in_set(PlayCommandSet)"),
            "`{system}` is not in `PlayCommandSet`, so a script command that is queued in \
             the frame of Stop can be applied to the authored scene",
        );
    }
}

/// Undo skips an object that is still there, so a delete must be flushed first.
#[test]
fn deletes_are_applied_before_undo() {
    let code: String = bridge_code_without_comments().split_whitespace().collect();
    assert!(code.contains(
        "entity_factory::apply_delete_requests.in_set(PlayCommandSet).before(entity_factory::apply_undo_requests)"
    ));
}

/// Physics that is switched on and changed in one frame keeps the change: the toggle adds
/// the data that the update writes to (#10666).
#[test]
fn physics_is_switched_on_before_it_is_changed() {
    let code: String = bridge_code_without_comments().split_whitespace().collect();
    assert!(code.contains(
        "physics::apply_physics_toggles,physics::apply_physics_updates,).chain().in_set(PlayCommandSet)"
    ));
}

/// Without it, the steps of a running game stay in the history after Stop (#10608).
#[test]
fn the_history_follows_the_engine_mode() {
    assert!(bridge_code_without_comments().contains(".add_systems(First, core::history::follow_engine_mode)"));
    // A scene that is loaded during Play must not make the history forget the game.
    let scene_io = include_str!("../bridge/scene_io.rs");
    assert!(!scene_io.contains("*history = "), "use `HistoryStack::clear`");
    assert_eq!(scene_io.lines().filter(|line| line.trim() == "history.clear();").count(), 2);
}

/// The body of `name` in `bridge/<file>`, without comments and white space.
fn bridge_system_body(file: &str, name: &str) -> String {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/bridge").join(file);
    let source = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("cannot read {}: {e}", path.display()));
    super::parity_util::block_of(&source, &format!("fn {name}(")).split_whitespace().collect()
}

/// A save while a game runs must hold the author's scene (#10615). Every save,
/// recovery copy, publish and export is an answer of this one system.
#[test]
fn an_export_during_play_takes_the_authored_scene() {
    let body = bridge_system_body("scene_io.rs", "apply_scene_export");
    assert!(body.contains("snapshot.authored(*mode,mode_changed,requests.iter().any(|request|request.editing))"), "apply_scene_export does not look at the engine mode");
    // The live objects and buses may only be read on the other branch.
    for live in ["entity_query.iter()", "&*bus_config"] {
        assert_eq!(body.matches(live).count(), 1, "`{live}` must be read once in apply_scene_export");
    }
    assert!(body.contains("authored.is_none().then(||entity_query.iter())"), "live objects are read during Play");
    assert!(body.contains("authored.map_or(&*bus_config,|scene|&scene.audio_buses)"), "live buses are read during Play");
}

/// After all of `Update`, so that a save holds every edit of its frame, also one sent
/// just before it (#10628). `the_type_drain_runs_after_the_load_and_before_the_export` pins
/// the place. A save together with Stop or Play therefore finds the new mode and a scene that
/// was just put back or that has run for a frame, and must take the author's scene (#10615).
#[test]
fn an_export_together_with_a_mode_change_takes_the_authored_scene() {
    let body = bridge_system_body("scene_io.rs", "apply_scene_export");
    // A resource that was just added counts as changed. No game has run then.
    assert!(body.contains("letmode_changed=mode.is_changed()&&!mode.is_added();"), "apply_scene_export does not see a mode change");
    let code: String = bridge_code_without_comments().split_whitespace().collect();
    assert!(code.contains("scene_io::apply_scene_load.before(audio::apply_audio_bus_changes).before(ModeRestoreSet)"));
    assert!(code.contains("scene_io::apply_new_scene.before(audio::apply_audio_bus_changes).before(ModeRestoreSet)"));
}

/// Stop would otherwise put the last scene back over the new one, and a save
/// would store the objects of the one with the settings of the other.
#[test]
fn a_scene_opened_during_play_becomes_the_authored_scene() {
    for system in ["apply_scene_load", "apply_new_scene"] {
        let body = bridge_system_body("scene_io.rs", system);
        assert!(body.contains("*snapshot=SceneSnapshot::of_opened_scene("), "`{system}` keeps the old snapshot");
    }
}

/// A Stop and a Play can be drained together. The restore is still queued then, so
/// a new snapshot would hold what the game left.
#[test]
fn a_restart_in_one_frame_keeps_the_snapshot_and_stop_restores_the_buses() {
    let body = bridge_system_body("core_systems.rs", "apply_mode_change_requests");
    assert!(body.contains("if!restored{"));
    assert!(body.contains("*bus_config=snapshot.audio_buses.clone();"));
}

/// Stop must have the last word (#10641). A play system that runs after the restore
/// changes the authored scene, and one whose spawn is still queued leaves its object
/// behind, because the restore did not see it.
#[test]
fn no_play_system_changes_the_scene_after_the_restore() {
    use super::engine_mode::{AnimationStepSet, ModeRestoreSet, PlayCommandSet, PlaySystemSet};

    #[derive(Resource)]
    struct Probe {
        stop: bool,
        spawned: u32,
        value: u32,
    }
    #[derive(Component)]
    struct MadeByTheGame;

    fn game(mut probe: ResMut<Probe>, mut commands: Commands) {
        probe.value += 1;
        probe.spawned += 1;
        commands.spawn(MadeByTheGame);
    }
    fn stop(mut probe: ResMut<Probe>, mut mode: ResMut<EngineMode>, made: Query<Entity, With<MadeByTheGame>>, mut commands: Commands) {
        if probe.stop {
            probe.value = 0;
            made.iter().for_each(|entity| commands.entity(entity).despawn());
            *mode = EngineMode::Edit;
        }
    }

    // Without an edge, the order of registration decides.
    let sets = [0, 1, 2].into_iter().flat_map(|set| [(set, true), (set, false)]);
    for (set, stop_first) in sets {
        let mut app = build_full_app();
        app.insert_resource(EngineMode::Play).insert_resource(Probe { stop: false, spawned: 0, value: 0 });
        if stop_first {
            app.add_systems(Update, stop.in_set(ModeRestoreSet));
        }
        match set {
            0 => app.add_systems(Update, game.in_set(PlaySystemSet)),
            1 => app.add_systems(Update, game.in_set(PlayCommandSet)),
            _ => app.add_systems(Update, game.in_set(AnimationStepSet)),
        };
        if !stop_first {
            app.add_systems(Update, stop.in_set(ModeRestoreSet));
        }
        app.update();
        assert_eq!(app.world().resource::<Probe>().spawned, 1);
        app.world_mut().resource_mut::<Probe>().stop = true;
        app.update();
        let world = app.world_mut();
        assert_eq!(world.resource::<Probe>().spawned, 2, "inert fixture: the game must also run in the frame of Stop");
        assert_eq!(world.resource::<Probe>().value, 0, "set {set}, stop_first: {stop_first}");
        assert_eq!(world.query::<&MadeByTheGame>().iter(world).count(), 0, "set {set}, stop_first: {stop_first}");
    }
}

/// Systems of the bridge without a place around the change of mode, by the reason why
/// they need none.
const NO_PLACE_NEEDED: &[(&str, &[&str])] = &[
    (
        "reads only, or answers a query",
        &[
            "query::process_query_requests", "query::process_terrain_queries", "query::process_quality_queries",
            "query::process_reverb_zone_queries", "query::process_play_state_queries", "query::process_joint_queries",
            "query::process_joint2d_queries", "physics::handle_physics2d_query", "physics::read_collision_events",
            "physics::read_collision_events_2d", "physics::apply_raycast_queries",
            "sprite::handle_sprite_and_camera2d_queries", "sprite::handle_sprite_sheet_state_queries",
            "sprite::handle_sprite_animator_state_queries", "skeleton2d::handle_skeleton2d_query",
            "game::process_game_component_queries", "game::process_game_camera_queries",
        ],
    ),
    (
        "only sends events",
        &[
            "render_errors::emit_render_error_reports", "render_errors::emit_command_error_reports", "scripts::emit_play_tick_system", "game::emit_game_events_system",
            "game::emit_character_grounded_system", "game::emit_character_controller_diagnostics_system",
            "query::emit_quality_on_change", "skeleton2d::emit_skeletal_animation2d_changes", "audio::apply_audio_playback",
            "performance::collect_performance_metrics", "edit_mode::emit_edit_mode_selection",
            "sprite::report_sheet_left_whole",
            "core_systems::emit_scene_graph_updates", "core_systems::emit_history_updates",
            "animation::poll_animation_state", "core_systems::process_pick_buffer", "core_systems::emit_selection_events",
            "core_systems::emit_transform_on_selection", "material::emit_material_on_selection",
            "material::emit_light_on_selection", "physics::emit_physics_on_selection", "physics::emit_joint_on_selection",
            "scripts::emit_script_on_selection", "audio::emit_audio_on_selection", "audio::emit_reverb_zone_on_selection",
            "particles::emit_particle_on_selection", "material::emit_shader_on_selection",
            "animation::emit_animation_on_selection", "animation::emit_animation_clip_on_selection",
            "game::emit_game_camera_on_selection", "skeleton2d::emit_skeleton2d_on_selection",
            "sprite::emit_sprite_on_selection", "sprite::emit_tilemap_on_selection",
            "observability_bridge::begin_transform_apply_timing", "observability_bridge::end_transform_apply_timing",
            "observability_bridge::begin_physics_timing", "observability_bridge::end_physics_timing",
        ],
    ),
    (
        "derives what is drawn from the authored components, and writes none of them",
        &[
            "visibility::sync_visibility", "material::sync_extended_material_data", "material::sync_custom_wgsl_uniforms",
            "material::sync_forge_shader_time", "sprite::sync_tilemap_rendering",
            "sprite::sync_camera_2d_rendering", "skeleton2d::init_skinned_meshes_2d", "skeleton2d::render_skeleton_bones",
            "sprite::render_2d_grid", "performance::regenerate_missing_lod_meshes", "particles::sync_hanabi_effects",
            "scene_graph::build_scene_graph", "scene_graph::send_graph_of_next_scene",
        ],
    ),
    (
        "runs at the end of the frame, and takes the scene of the author when the mode has changed in it",
        &["scene_io::apply_scene_export"],
    ),
    (
        "writes the depth of a sprite, and leaves a `JustRestored` one alone",
        &["sprite::sync_sprite_rendering"],
    ),
    (
        "writes the depth of sprites only when the author changes the sorting layers",
        &["sprite::sync_sprite_z_with_sorting_config"],
    ),
    (
        "changes a setting of the project or of the view, which Stop keeps",
        &[
            "physics::apply_debug_physics_toggle", "physics::apply_debug_physics2d_toggle",
            "query::apply_quality_presets", "material::apply_custom_wgsl_source_updates", "sprite::apply_set_grid_2d_requests",
            "sprite::apply_project_type_changes", "sprite::apply_camera_2d_updates",
        ],
    ),
    (
        "is not in the snapshot, so Stop does not undo it wherever it runs. A script can send it: #10693",
        &["physics::apply_gravity2d_updates"],
    ),
    (
        "works on the parts and players of an imported model, which are not saved",
        &["scene_io::apply_gltf_scene_spawn", "animation::register_gltf_animations", "animation::apply_animation_requests"],
    ),
    (
        "puts back the bytes of a stored file, which the snapshot does not hold and Stop keeps",
        &["scene_io::apply_asset_restores"],
    ),
    ("works on the vertex editor, which is closed during Play", &["edit_mode::apply_edit_mode_requests"]),
];

/// The modifiers (`.in_set(..)`, `.before(..)`) on the system that ends at `at`, and on
/// every tuple around it.
fn modifiers_around(code: &[u8], mut at: usize) -> String {
    let mut found = String::new();
    loop {
        // The chain of `.name(args)` that starts here.
        while code.get(at) == Some(&b'.') {
            let start = at;
            while code[at] != b'(' {
                at += 1;
            }
            let mut depth = 0;
            loop {
                depth += match code[at] { b'(' => 1, b')' => -1, _ => 0 };
                at += 1;
                if depth == 0 {
                    break;
                }
            }
            found.push_str(std::str::from_utf8(&code[start..at]).unwrap());
        }
        // On to the end of the tuple around it.
        let mut depth = 0;
        loop {
            match code.get(at) {
                None | Some(b';') => return found,
                Some(b'(') => depth += 1,
                Some(b')') if depth == 0 => break,
                Some(b')') => depth -= 1,
                _ => {}
            }
            at += 1;
        }
        at += 1;
        // `.add_systems(..)` ended: what follows is the next registration.
        if code[at..].starts_with(b".add_") || code[at..].starts_with(b".configure_") || code[at..].starts_with(b".init_") {
            return found;
        }
    }
}

/// A system that writes the scene, and has no order against the change of mode, runs
/// before or after it as it happens. Before Play its edit then misses the snapshot, and
/// at Stop it changes the restored scene (#10641, #10658). So a new system of the bridge
/// must have a place, or a reason to have none.
#[test]
fn every_bridge_system_has_a_place_around_the_mode_change() {
    const PLACES: &[&str] = &[
        "PlayCommandSet", "Physics2dWriteSet", "EditorApplySet", "PlaySystemSet", "AnimationStepSet", "ModeRestoreSet",
        "ModeFollowSet", "ComponentResyncSet",
    ];
    let code: String = bridge_code_without_comments()
        .lines()
        .filter(|line| !line.trim_start().starts_with("#["))
        .collect::<String>()
        .split_whitespace()
        .collect();
    let excused: Vec<&str> = NO_PLACE_NEEDED.iter().flat_map(|(_, systems)| systems.iter().copied()).collect();
    let is_name = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == ':';

    let (mut placed, mut unplaced) = (Vec::new(), Vec::new());
    for schedule in ["Update,", "PostUpdate,"] {
        for (start, _) in code.match_indices(&format!(".add_systems({schedule}")) {
            let from = start + ".add_systems(".len() + schedule.len();
            let mut depth = 1;
            let end = from + code[from..].find(|c| {
                depth += match c { '(' => 1, ')' => -1, _ => 0 };
                depth == 0
            }).expect("add_systems has no end");
            let mut at = from;
            while at < end {
                let name: String = code[at..end].chars().take_while(|c| is_name(*c)).collect();
                // The end of a type name, as in `PhysicsSet::SyncBackend`.
                let in_a_type = code[..at].ends_with(|c: char| c.is_ascii_alphanumeric());
                let anchor = in_a_type || ["before(", "after(", "in_set(", "run_if("].iter().any(|m| code[..at].ends_with(m));
                if name.contains("::") && !anchor {
                    let system = name.trim_start_matches("crate::").trim_start_matches("core::").to_string();
                    // `sprite_animation_systems()` returns its systems, and the modifiers follow the call.
                    let call = if code[at + name.len()..].starts_with("()") { 2 } else { 0 };
                    let modifiers = modifiers_around(code.as_bytes(), at + name.len() + call);
                    if PLACES.iter().any(|set| modifiers.contains(&format!("({set})"))) {
                        placed.push(system);
                    } else {
                        unplaced.push(system);
                    }
                }
                at += name.len().max(1);
            }
        }
    }
    assert!(placed.len() > 60, "only {} systems have a place: the scan is broken", placed.len());

    let missing: Vec<_> = unplaced.iter().filter(|name| !excused.contains(&name.as_str())).collect();
    assert!(missing.is_empty(), "no place around the change of mode, and no reason in NO_PLACE_NEEDED: {missing:?}");
    let stale: Vec<_> = excused.iter().filter(|name| !unplaced.iter().any(|found| found == *name)).collect();
    assert!(stale.is_empty(), "NO_PLACE_NEEDED names systems that have a place now, or are gone: {stale:?}");
}

/// The systems in `NO_PLACE_NEEDED` can run before the restore, which removes what the
/// game made. A plain `insert` on such an object ends a debug build when it is applied (a
/// release build for the web skips it and reports it: `core::command_errors`), and
/// a child that is spawned for it stays in the scene without a parent.
#[test]
fn a_system_without_a_place_expects_that_its_object_is_gone() {
    let mut checked = 0;
    for system in NO_PLACE_NEEDED.iter().flat_map(|(_, systems)| systems.iter()) {
        let (module, name) = system.split_once("::").unwrap();
        let read = |folder: &str| {
            std::fs::read_to_string(format!("{}/src/{folder}/{module}.rs", env!("CARGO_MANIFEST_DIR"))).unwrap_or_default()
        };
        let source = [read("bridge"), read("core")].join("\n").replace("\r\n", "\n");
        let start = source.find(&format!("fn {name}(")).unwrap_or_else(|| panic!("no source for {system}"));
        // `switch_cameras_for` works on the cameras of the editor, which nothing removes.
        let body = source[start..].split("\n}\n").next().unwrap().replace("switch_cameras_for(resolved, &mut commands,", "");
        for (at, _) in body.match_indices("commands") {
            let before = body[..at].trim_end();
            assert!(
                !before.ends_with('=') && !before.ends_with("&mut"),
                "{system} keeps the commands of an object, or passes them on. Use them at once: this test reads one statement at a time",
            );
        }
        for part in body.split("commands").skip(1) {
            let part = part.split(';').next().unwrap();
            if !part.trim_start().starts_with(".entity(") {
                assert!(!part.contains("ChildOf("), "{system} spawns a child for an object that can be gone");
                continue;
            }
            checked += 1;
            // What is in `queue_silenced` runs only if the object is there.
            let direct = part.split(".queue_silenced(").next().unwrap();
            for method in [".insert(", ".add_child(", ".with_child(", "ChildOf("] {
                assert!(!direct.contains(method), "{system}: use try_insert or queue_silenced, not {method}");
            }
        }
    }
    assert!(checked > 15, "only {checked} commands found: the scan is broken");
}

/// Scripts change sprite animation every frame. A change that is still queued when the
/// game stops must be applied before the restore, or it would outlive the game.
/// `PlayCommandSet` has that order from `ModeOrderPlugin`.
#[test]
fn sprite_animation_writers_are_ordered_before_the_mode_restore() {
    // Without spaces, so that the layout of the registration does not matter.
    let bridge: String = bridge_code_without_comments().split_whitespace().collect();

    let source = include_str!("../bridge/sprite.rs");
    let writers: Vec<&str> = source
        .split("fn apply_")
        .skip(1)
        .filter_map(|rest| rest.split('(').next())
        .filter(|name| {
            ["sprite_sheet_", "sprite_animator_", "animation_"].iter().any(|family| name.starts_with(family))
        })
        .collect();
    assert!(writers.len() >= 7, "found only {writers:?}");
    for writer in writers {
        let registered = bridge
            .split("add_systems(")
            .find(|call| call.contains(&format!("sprite::apply_{writer}")) && !call.starts_with("Update,core::"))
            .unwrap_or_else(|| panic!("apply_{writer} is not registered"));
        assert!(registered.contains(".in_set(PlayCommandSet)"), "apply_{writer} left the set");
    }
}
