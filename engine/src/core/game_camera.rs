//! Game camera system — provides camera modes for Play mode.
//!
//! Six camera modes: ThirdPersonFollow, FirstPerson, SideScroller,
//! TopDown, Fixed, and Orbital. Only the engine's own camera draws, so during Play it takes
//! the place that the active game camera asks for. The object that holds the game camera
//! stays where the game puts it (#10824).

use bevy::prelude::*;
use bevy_panorbit_camera::PanOrbitCamera;
use bevy_rapier3d::prelude::{QueryFilter, ReadRapierContext};
use serde::{Deserialize, Serialize};

use super::component_resync::ComponentResync;
use super::engine_mode::{ComponentResyncSet, EngineMode, ModeRestoreSet, PlayCommandSet, PlaySystemSet, ResyncDrainSet};
use super::entity_factory::log_safe_id;
use super::entity_id::EntityId;
use super::history::{HistoryStack, UndoableAction};
use super::pending_commands::PendingCommands;

/// Marker component indicating this is the active game camera entity.
/// Only one entity should have this at a time.
#[derive(Component, Reflect, Default, Clone, Debug, Serialize, Deserialize)]
#[reflect(Component)]
pub struct ActiveGameCamera;

/// Game camera configuration.
/// Attached to any entity with a Camera component.
#[derive(Component, Reflect, Clone, Debug, Serialize, Deserialize)]
#[reflect(Component)]
pub struct GameCameraData {
    pub mode: GameCameraMode,
    /// EntityId of the entity to follow/look at (if applicable).
    pub target_entity: Option<String>,
    /// Camera shake state (runtime-only, not serialized in EntitySnapshot).
    #[serde(skip)]
    pub shake_intensity: f32,
    #[serde(skip)]
    pub shake_duration: f32,
    #[serde(skip)]
    pub shake_timer: f32,
}

impl Default for GameCameraData {
    fn default() -> Self {
        Self {
            mode: GameCameraMode::ThirdPersonFollow {
                offset: Vec3::new(0.0, 2.0, 5.0),
                damping: 5.0,
                min_distance: 2.0,
                max_distance: DEFAULT_MAX_DISTANCE,
                look_at_target: true,
                collision_avoidance: true,
            },
            target_entity: None,
            shake_intensity: 0.0,
            shake_duration: 0.0,
            shake_timer: 0.0,
        }
    }
}

impl GameCameraData {
    /// Build the component for an authored `set_game_camera`, carrying the
    /// entity's runtime state across from what it already had.
    ///
    /// `set_game_camera` is an absolute set of the AUTHORED configuration — the
    /// mode and its parameters, and the follow target. The three shake fields
    /// sitting alongside them are not authored at all: `camera_shake` writes
    /// them and `update_camera_shake` counts them down. Rebuilding the component
    /// with `..Default::default()` zeroed all three, so any `set_game_camera`
    /// that arrived mid-shake cancelled the shake with no error and no trace —
    /// and a cutscene camera keyframe, which is stepped frame by frame, cancels
    /// it on every frame for the length of the move.
    pub fn configured(
        existing: Option<&GameCameraData>,
        mode: GameCameraMode,
        target_entity: Option<String>,
    ) -> Self {
        Self {
            mode,
            target_entity,
            shake_intensity: existing.map_or(0.0, |d| d.shake_intensity),
            shake_duration: existing.map_or(0.0, |d| d.shake_duration),
            shake_timer: existing.map_or(0.0, |d| d.shake_timer),
        }
    }
}

// `PartialEq` is what lets the flat-wire round trip be asserted directly (see `flat_wire_tests`).
// Every field is a plain `f32`/`bool`/`Vec3`, and the f32 -> JSON -> f32 direction is lossless, so
// mode equality is an exact check. (The reverse is not: a literal like `1.9` does not survive f64 ->
// f32 unchanged, which is why the tests compare wire values at f32 precision rather than by bytes.)
#[derive(Reflect, Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum GameCameraMode {
    /// Third-person follow camera with collision avoidance.
    ThirdPersonFollow {
        /// Camera offset relative to target (local space).
        offset: Vec3,
        /// Damping factor for smooth follow (higher = smoother, slower).
        damping: f32,
        /// Minimum distance from target (collision clamp).
        min_distance: f32,
        /// Maximum distance from target.
        max_distance: f32,
        /// If true, camera looks at target. If false, uses target's forward direction.
        look_at_target: bool,
        /// If true, raycast to avoid clipping through walls.
        collision_avoidance: bool,
    },

    /// First-person camera with mouse look.
    FirstPerson {
        /// Eye height offset from target entity origin.
        eye_height: f32,
        /// Mouse sensitivity for look (degrees per pixel).
        mouse_sensitivity: f32,
        /// Vertical field of view (degrees).
        fov: f32,
        /// Pitch clamping (min_degrees, max_degrees).
        pitch_clamp: (f32, f32),
    },

    /// Side-scrolling camera (constrained to XY plane).
    SideScroller {
        /// Fixed Z distance from target.
        z_offset: f32,
        /// If true, follow target's Y position. If false, fixed Y.
        follow_y: bool,
        /// Optional Y bounds (min, max) for vertical following.
        y_bounds: Option<(f32, f32)>,
        /// Damping factor for smooth horizontal follow.
        damping: f32,
    },

    /// Top-down camera (orthographic or high-angle perspective).
    TopDown {
        /// Height above target.
        height: f32,
        /// Damping factor for smooth follow.
        damping: f32,
        /// If true, camera rotation matches target rotation (e.g., racing games).
        follow_rotation: bool,
    },

    /// Fixed position camera (cutscenes, security camera).
    Fixed {
        /// Optional world-space position to look at.
        look_at: Option<Vec3>,
    },

    /// Orbital camera that auto-rotates around target.
    Orbital {
        /// Orbit radius.
        radius: f32,
        /// If true, automatically rotate around target.
        auto_rotate: bool,
        /// Rotation speed (degrees per second).
        auto_rotate_speed: f32,
    },
}

/// Read an optional `f32` from a flat command payload.
///
/// An absent (or explicitly null) key takes the variant's default. A key that is present but
/// not a number is an error rather than a silent fall back — `dispatchCommand` returns void,
/// so a rejected error message is the only signal a caller who mistyped a parameter will get.
fn flat_f32(params: &serde_json::Value, key: &str, default: f32) -> Result<f32, String> {
    match params.get(key) {
        None | Some(serde_json::Value::Null) => Ok(default),
        Some(v) => {
            let n = v
                .as_f64()
                .ok_or_else(|| format!("`{}` must be a number", key))? as f32;
            // `as f32` is a SATURATING narrowing cast, so a perfectly finite JSON
            // literal like `1e39` arrives here as `f32::INFINITY`. No amount of
            // `Number.isFinite()` on the JS side can catch that — the overflow
            // happens after the wire, on this line. An infinite camera parameter
            // is never meaningful, and one that reaches a `clamp` bound panics
            // the whole WASM instance.
            if !n.is_finite() {
                return Err(format!("`{}` must be a finite number", key));
            }
            Ok(n)
        }
    }
}

/// Read an optional `bool` from a flat command payload. Same absent/wrong-type contract as [`flat_f32`].
fn flat_bool(params: &serde_json::Value, key: &str, default: bool) -> Result<bool, String> {
    match params.get(key) {
        None | Some(serde_json::Value::Null) => Ok(default),
        Some(v) => v
            .as_bool()
            .ok_or_else(|| format!("`{}` must be a boolean", key)),
    }
}

/// Read an optional fixed-length numeric array (`offset: [x, y, z]`, `pitchClamp: [min, max]`).
///
/// Returns `None` when absent so each call site can apply its own default. A wrong length is an
/// error: silently padding or truncating would let `offset: [0, 2]` configure a camera the
/// caller never asked for.
fn flat_numbers<const N: usize>(
    params: &serde_json::Value,
    key: &str,
) -> Result<Option<[f32; N]>, String> {
    let Some(v) = params.get(key) else {
        return Ok(None);
    };
    if v.is_null() {
        return Ok(None);
    }
    let arr = v
        .as_array()
        .ok_or_else(|| format!("`{}` must be an array of {} numbers", key, N))?;
    if arr.len() != N {
        return Err(format!(
            "`{}` must be an array of {} numbers, got {}",
            key,
            N,
            arr.len()
        ));
    }
    let mut out = [0.0f32; N];
    for (i, item) in arr.iter().enumerate() {
        let n = item
            .as_f64()
            .ok_or_else(|| format!("`{}[{}]` must be a number", key, i))? as f32;
        // Same saturating-cast trap as `flat_f32`, and it matters more here:
        // these arrays are the clamp bounds.
        if !n.is_finite() {
            return Err(format!("`{}[{}]` must be a finite number", key, i));
        }
        out[i] = n;
    }
    Ok(Some(out))
}

/// Read an optional `(min, max)` pair, rejecting an inverted range.
///
/// `pitchClamp` and `yBounds` are fed straight to [`f32::clamp`], which PANICS
/// when `min > max` — and a panic inside a Bevy system poisons the WASM
/// instance, so the user loses the page and any unsaved scene with it.
///
/// The wire is the only place an inversion can be recognised: downstream it is
/// two independently-valid numbers, and nothing there can tell `[89, -89]` from
/// a range the caller meant.
fn flat_range(params: &serde_json::Value, key: &str) -> Result<Option<(f32, f32)>, String> {
    let Some([min, max]) = flat_numbers::<2>(params, key)? else {
        return Ok(None);
    };
    if min > max {
        return Err(format!(
            "`{}` must be [min, max] with min <= max, got [{}, {}]",
            key, min, max
        ));
    }
    Ok(Some((min, max)))
}

/// Read a follow damping rate, rejecting a negative one.
///
/// The follow systems compute `t = follow_lerp_factor(damping, delta)` — which
/// clamps `damping * delta` to `0.0..=1.0` — and then
/// `translation.lerp(target, t)`. Before that floor existed `t` was
/// `(damping * delta).min(1.0)`, capped above but not below, so a negative
/// damping was a negative lerp factor that extrapolated AWAY from the target
/// and compounded: at 60fps with `damping = -3` the gap grew ~4.8% per frame,
/// roughly 16x per second. The floor turns that into `t = 0.0`, a camera frozen
/// where it is — survivable, but still not anything the caller asked for.
///
/// Neither outcome panics, which is exactly why a negative rate has to be
/// caught here: it produces a plausible-looking scene whose camera is dead, and
/// `dispatchCommand` returns void, so this error message is the only signal a
/// caller who typed a minus sign will ever get. (`follow_lerp_factor`'s floor
/// still matters for `.forge` scene files, which never pass through here.)
///
/// Exactly `0.0` is legal — a frozen follow, pinned by a test below. No upper
/// bound is needed because the clamp's ceiling already saturates a too-large
/// rate into "snap to the target", which is a coherent outcome rather than a
/// broken one.
fn flat_damping(params: &serde_json::Value, key: &str, default: f32) -> Result<f32, String> {
    let value = flat_f32(params, key, default)?;
    if value < 0.0 {
        return Err(format!(
            "`{}` must be zero or greater, got {} — a negative rate moves the camera away from its target",
            key, value
        ));
    }
    Ok(value)
}

/// The per-frame lerp factor for a damped follow, on `0.0..=1.0`.
///
/// [`flat_damping`] refuses a negative rate at the command boundary, but that is
/// not the only way one arrives: `.forge` scene files deserialize straight into
/// [`GameCameraData`] through the derived impl and never pass through
/// `from_flat` at all — the same gap [`clamp_ordered`] exists to cover. An
/// unclamped negative factor here extrapolates the camera away from its target
/// and compounds every frame, so the floor is what keeps a bad scene file merely
/// stiff instead of unplayable.
///
/// `NaN` needs its own branch and the infinities do not. `f32::clamp` panics
/// only on a NaN BOUND, and both bounds here are literals — so `NaN.clamp(0.0,
/// 1.0)` quietly returns `NaN`, which would poison the translation and every
/// transform derived from it. The infinities clamp correctly on their own, and
/// letting them do so keeps this continuous: `1e38` and `INFINITY` both mean
/// "snap", where projecting all non-finite input to `0.0` would have made an
/// infinite rate freeze while a merely enormous one snapped.
fn follow_lerp_factor(damping: f32, delta: f32) -> f32 {
    let t = damping * delta;
    if t.is_nan() {
        return 0.0;
    }
    t.clamp(0.0, 1.0)
}

/// Clamp with bounds that are not trusted to be ordered or finite.
///
/// [`GameCameraMode::from_flat`] rejects an inverted range at the command
/// boundary, but that is not the only way one arrives: `.forge` scene files
/// deserialize straight into the struct through the derived impl and never pass
/// through `from_flat` at all. So the consume sites order the bounds themselves
/// rather than trusting the field — a bad range should frame the shot wrongly,
/// never take the engine down.
fn clamp_ordered(value: f32, a: f32, b: f32) -> f32 {
    let (lo, hi) = (a.min(b), a.max(b));
    if !lo.is_finite() || !hi.is_finite() {
        return value;
    }
    value.clamp(lo, hi)
}

impl GameCameraMode {
    /// Every mode discriminator the flat wire form accepts, in declaration order.
    pub const FLAT_MODES: [&'static str; 6] = [
        "thirdPersonFollow",
        "firstPerson",
        "sideScroller",
        "topDown",
        "fixed",
        "orbital",
    ];

    /// Build a mode from the flat wire form: a `mode` discriminator string plus sibling params.
    ///
    /// This enum is externally tagged with struct variants, and `GameCameraData` is persisted
    /// into `.forge` scene files — so its serde representation is load-bearing and must not be
    /// retagged to match the wire. The translation lives here, at the command boundary, and
    /// [`to_flat`](Self::to_flat) is its inverse for the event and query paths.
    ///
    /// Every parameter is optional and falls back to this variant's default, so a bare
    /// `{"mode": "topDown"}` is a complete, valid payload.
    pub fn from_flat(mode: &str, params: &serde_json::Value) -> Result<Self, String> {
        match mode {
            "thirdPersonFollow" => {
                let min_distance = flat_f32(params, "minDistance", 2.0)?;
                let max_distance = flat_f32(params, "maxDistance", DEFAULT_MAX_DISTANCE)?;
                // An inverted range is meaningless in either direction.
                if min_distance > max_distance {
                    return Err(format!(
                        "`minDistance` ({}) must not exceed `maxDistance` ({})",
                        min_distance, max_distance
                    ));
                }
                Ok(Self::ThirdPersonFollow {
                    offset: flat_numbers::<3>(params, "offset")?
                        .map(Vec3::from)
                        .unwrap_or(Vec3::new(0.0, 2.0, 5.0)),
                    damping: flat_damping(params, "damping", 5.0)?,
                    min_distance,
                    max_distance,
                    look_at_target: flat_bool(params, "lookAtTarget", true)?,
                    collision_avoidance: flat_bool(params, "collisionAvoidance", true)?,
                })
            }
            "firstPerson" => Ok(Self::FirstPerson {
                eye_height: flat_f32(params, "eyeHeight", 1.7)?,
                mouse_sensitivity: flat_f32(params, "mouseSensitivity", 0.1)?,
                fov: flat_f32(params, "fov", 75.0)?,
                pitch_clamp: flat_range(params, "pitchClamp")?.unwrap_or((-89.0, 89.0)),
            }),
            "sideScroller" => Ok(Self::SideScroller {
                z_offset: flat_f32(params, "zOffset", 10.0)?,
                follow_y: flat_bool(params, "followY", true)?,
                y_bounds: flat_range(params, "yBounds")?,
                damping: flat_damping(params, "damping", 5.0)?,
            }),
            "topDown" => Ok(Self::TopDown {
                height: flat_f32(params, "height", 15.0)?,
                damping: flat_damping(params, "damping", 5.0)?,
                follow_rotation: flat_bool(params, "followRotation", false)?,
            }),
            "fixed" => Ok(Self::Fixed {
                look_at: flat_numbers::<3>(params, "lookAt")?.map(Vec3::from),
            }),
            "orbital" => Ok(Self::Orbital {
                radius: flat_f32(params, "radius", 8.0)?,
                auto_rotate: flat_bool(params, "autoRotate", true)?,
                auto_rotate_speed: flat_f32(params, "autoRotateSpeed", 15.0)?,
            }),
            other => Err(format!(
                "unknown camera mode `{}`, expected one of {}",
                other,
                Self::FLAT_MODES.join(", ")
            )),
        }
    }

    /// Flatten back to the wire form, so an event or query answer carries the same shape the
    /// caller sent. Without this the engine emits the externally-tagged enum and every JS
    /// consumer reads `mode` as an object where it expects a string.
    pub fn to_flat(&self) -> serde_json::Value {
        match self {
            Self::ThirdPersonFollow {
                offset,
                damping,
                min_distance,
                max_distance,
                look_at_target,
                collision_avoidance,
            } => serde_json::json!({
                "mode": "thirdPersonFollow",
                "offset": [offset.x, offset.y, offset.z],
                "damping": damping,
                "minDistance": min_distance,
                "maxDistance": max_distance,
                "lookAtTarget": look_at_target,
                "collisionAvoidance": collision_avoidance,
            }),
            Self::FirstPerson {
                eye_height,
                mouse_sensitivity,
                fov,
                pitch_clamp,
            } => serde_json::json!({
                "mode": "firstPerson",
                "eyeHeight": eye_height,
                "mouseSensitivity": mouse_sensitivity,
                "fov": fov,
                "pitchClamp": [pitch_clamp.0, pitch_clamp.1],
            }),
            Self::SideScroller {
                z_offset,
                follow_y,
                y_bounds,
                damping,
            } => serde_json::json!({
                "mode": "sideScroller",
                "zOffset": z_offset,
                "followY": follow_y,
                "yBounds": y_bounds.map(|b| vec![b.0, b.1]),
                "damping": damping,
            }),
            Self::TopDown {
                height,
                damping,
                follow_rotation,
            } => serde_json::json!({
                "mode": "topDown",
                "height": height,
                "damping": damping,
                "followRotation": follow_rotation,
            }),
            Self::Fixed { look_at } => serde_json::json!({
                "mode": "fixed",
                "lookAt": look_at.map(|p| vec![p.x, p.y, p.z]),
            }),
            Self::Orbital {
                radius,
                auto_rotate,
                auto_rotate_speed,
            } => serde_json::json!({
                "mode": "orbital",
                "radius": radius,
                "autoRotate": auto_rotate,
                "autoRotateSpeed": auto_rotate_speed,
            }),
        }
    }
}

/// Tracks yaw/pitch for FirstPerson mode (not serialized).
#[derive(Component, Default)]
pub struct FirstPersonState {
    pub yaw: f32,   // degrees
    pub pitch: f32, // degrees
}

/// Tracks rotation angle for Orbital mode (not serialized).
#[derive(Component, Default)]
pub struct OrbitalState {
    pub angle: f32, // radians
}

pub struct GameCameraPlugin;

impl Plugin for GameCameraPlugin {
    fn build(&self, app: &mut App) {
        app.register_type::<GameCameraData>()
            .register_type::<ActiveGameCamera>()
            .register_type::<GameCameraMode>()
            .add_systems(Update, (
                first_person_mouse_look,
                game_camera_system,
            ).chain().in_set(PlaySystemSet))
            .add_systems(Update, update_orbital_angle.in_set(PlaySystemSet))
            // A caller that replaces a camera removes it first, and activates it last.
            // Before the drain, or the browser would hear of an edit one frame late
            // and a slider would jump back to its last value.
            .add_systems(Update, (
                apply_remove_game_camera_requests,
                apply_set_game_camera_requests,
                apply_set_active_game_camera_requests,
            ).chain().in_set(PlayCommandSet).before(ResyncDrainSet))
            .configure_sets(Update, PlayCommandSet.before(ModeRestoreSet))
            .add_systems(Update, report_cameras_after_stop.after(ModeRestoreSet).before(ComponentResyncSet));

        app.init_resource::<GameView>()
            .add_systems(Update, follow_player_without_camera.after(game_camera_system).in_set(PlaySystemSet))
            .add_systems(Update, give_back_editor_view.after(ModeRestoreSet));
    }
}

/// Frames without a camera command after which the next one is a new undo step.
const CAMERA_STREAM_GAP_FRAMES: u32 = 10;

/// What `set_game_camera` needs to read off a candidate entity: its id, whatever camera
/// configuration it already has, and which mode-specific runtime states are present.
type GameCameraRow = (
    Entity,
    &'static EntityId,
    Option<&'static mut GameCameraData>,
    Has<FirstPersonState>,
    Has<OrbitalState>,
);

/// Configure the game camera of an entity.
///
/// Lives here rather than in `bridge/`, which native tests never compile. The
/// browser hears about it through [`ComponentResync`], as it does for undo.
///
/// Only edits are undo steps. What a running game does to a camera, Stop reverts.
fn apply_set_game_camera_requests(
    mut pending: ResMut<PendingCommands>,
    mut entity_query: Query<GameCameraRow>,
    mode: Res<EngineMode>,
    mut history: ResMut<HistoryStack>,
    mut idle_frames: Local<u32>,
    mut commands: Commands,
) {
    let requests: Vec<_> = pending.set_game_camera_requests.drain(..).collect();
    if requests.is_empty() {
        *idle_frames = idle_frames.saturating_add(1);
        return;
    }
    let mut in_stream = *idle_frames < CAMERA_STREAM_GAP_FRAMES;
    *idle_frames = 0;

    for request in requests {
        let Some((entity, _eid, existing, has_first_person, has_orbital)) =
            entity_query.iter_mut().find(|(_, eid, _, _, _)| eid.0 == request.entity_id)
        else {
            continue;
        };
        let old_camera = existing.as_deref().cloned();

        // Runtime shake state is carried across rather than reset — see
        // `GameCameraData::configured`.
        let camera = GameCameraData::configured(
            old_camera.as_ref(),
            request.mode.clone(),
            request.target_entity.clone(),
        );

        // Written THROUGH the query when the component is already present rather
        // than re-inserted via `Commands`: a deferred insert is applied at the
        // schedule's next sync point, which is after `apply_camera_shake_requests`
        // has mutated the live component, so a `camera_shake` issued in the same
        // frame as a `set_game_camera` was overwritten by this system's older
        // snapshot. Nothing orders the two systems (they merely serialize on
        // `PendingCommands`), so that was a silent loss in whichever order the
        // scheduler picked. Now both mutate the same component immediately and
        // neither can discard the other's write.
        match existing {
            Some(mut data) => *data = camera.clone(),
            None => {
                commands.entity(entity).insert(camera.clone());
            }
        }

        // Insert state components if needed.
        //
        // Only when they are ABSENT: both accumulate where the player is
        // looking, so re-inserting the default snaps the view back to its
        // starting angle. A camera reconfigured mid-play — or stepped frame by
        // frame through a cutscene keyframe — would otherwise have its look
        // direction reset on every dispatch.
        match &camera.mode {
            GameCameraMode::FirstPerson { .. } if !has_first_person => {
                commands.entity(entity).insert(FirstPersonState::default());
            }
            GameCameraMode::Orbital { .. } if !has_orbital => {
                commands.entity(entity).insert(OrbitalState::default());
            }
            _ => {}
        }

        let changed = old_camera
            .as_ref()
            .is_none_or(|old| old.mode != camera.mode || old.target_entity != camera.target_entity);
        if changed && mode.is_edit() {
            if !(in_stream && history.extend_camera_change(&request.entity_id, &camera)) {
                history.push(UndoableAction::GameCameraChange {
                    entity_id: request.entity_id.clone(),
                    old_camera,
                    new_camera: Some(camera.clone()),
                    removed_active: false,
                });
            }
            in_stream = true;
        }
        pending.queue_component_resync(ComponentResync::GameCamera {
            entity_id: request.entity_id,
            data: Some(camera),
        });
    }
}

/// Make one entity the active game camera, or none.
fn apply_set_active_game_camera_requests(
    mut pending: ResMut<PendingCommands>,
    entity_query: Query<(Entity, &EntityId)>,
    active_query: Query<(Entity, &EntityId), With<ActiveGameCamera>>,
    mode: Res<EngineMode>,
    mut history: ResMut<HistoryStack>,
    mut commands: Commands,
) {
    // The last one wins. Applying each would leave several cameras active,
    // because the flag is inserted after this system has run.
    let Some(request) = pending.set_active_game_camera_requests.drain(..).last() else {
        return;
    };
    let target = match &request.entity_id {
        Some(id) => match entity_query.iter().find(|(_, eid)| &eid.0 == id) {
            Some((entity, _)) => Some(entity),
            None => {
                tracing::warn!("set_active_game_camera: no entity '{}'", log_safe_id(id));
                return;
            }
        },
        None => None,
    };

    let old_id = active_query.iter().next().map(|(_, eid)| eid.0.clone());
    for (entity, _) in active_query.iter() {
        if Some(entity) != target {
            commands.entity(entity).remove::<ActiveGameCamera>();
        }
    }
    if let Some(entity) = target {
        commands.entity(entity).insert(ActiveGameCamera);
    }

    if old_id != request.entity_id && mode.is_edit() {
        history.push(UndoableAction::ActiveGameCameraChange { old_id, new_id: request.entity_id.clone() });
    }
    pending.queue_component_resync(ComponentResync::ActiveGameCamera { entity_id: request.entity_id });
}

/// A camera's configuration and the state that its modes keep.
type CameraComponents = (GameCameraData, FirstPersonState, OrbitalState);

/// Remove camera data plus every marker/state component that could keep the
/// entity driving Play mode after the editor clears its mirror (PF-1177).
fn apply_remove_game_camera_requests(
    mut pending: ResMut<PendingCommands>,
    entity_query: Query<(Entity, &EntityId, Option<&GameCameraData>, Has<ActiveGameCamera>)>,
    mode: Res<EngineMode>,
    mut history: ResMut<HistoryStack>,
    mut commands: Commands,
) {
    let requests: Vec<_> = pending.remove_game_camera_requests.drain(..).collect();
    for request in requests {
        let Some((entity, _, camera, active)) =
            entity_query.iter().find(|(_, eid, _, _)| eid.0 == request.entity_id)
        else {
            continue;
        };
        commands.entity(entity).remove::<(CameraComponents, ActiveGameCamera)>();

        if let Some(camera) = camera.filter(|_| mode.is_edit()) {
            history.push(UndoableAction::GameCameraChange {
                entity_id: request.entity_id.clone(),
                old_camera: Some(camera.clone()),
                new_camera: None,
                removed_active: active,
            });
        }
        pending.queue_component_resync(ComponentResync::GameCamera { entity_id: request.entity_id, data: None });
        if active {
            pending.queue_component_resync(ComponentResync::ActiveGameCamera { entity_id: None });
        }
    }
}

/// Tell the browser which cameras the scene has after Stop.
///
/// A script can change, add or remove cameras. The restore puts the authored ones
/// back, but the browser only heard of the script's, and the next edit in the
/// inspector would send those as the author's.
fn report_cameras_after_stop(
    mode: Res<EngineMode>,
    mut was_edit: Local<Option<bool>>,
    cameras: Query<(&EntityId, &GameCameraData)>,
    active: Query<&EntityId, With<ActiveGameCamera>>,
    mut removed: RemovedComponents<GameCameraData>,
    ids: Query<&EntityId, Without<GameCameraData>>,
    mut pending: ResMut<PendingCommands>,
) {
    let removed: Vec<Entity> = removed.read().collect();
    let stopped = mode.is_edit() && *was_edit == Some(false);
    *was_edit = Some(mode.is_edit());
    if !stopped {
        return;
    }
    for (id, camera) in &cameras {
        pending.queue_component_resync(ComponentResync::GameCamera {
            entity_id: id.0.clone(),
            data: Some(camera.clone()),
        });
    }
    for id in removed.into_iter().filter_map(|entity| ids.get(entity).ok()) {
        pending.queue_component_resync(ComponentResync::GameCamera { entity_id: id.0.clone(), data: None });
    }
    pending.queue_component_resync(ComponentResync::ActiveGameCamera {
        entity_id: active.iter().next().map(|id| id.0.clone()),
    });
}

fn entity_with_id(world: &mut World, id: &str) -> Option<Entity> {
    let mut query = world.query::<(Entity, &EntityId)>();
    query.iter(world).find(|(_, eid)| eid.0 == id).map(|(entity, _)| entity)
}

/// Give an entity this game camera, or take its camera away, for undo and redo.
/// Does not touch the active flag: see [`write_active_camera`].
pub(super) fn write_camera(world: &mut World, id: &str, camera: Option<GameCameraData>) {
    let Some(entity) = entity_with_id(world, id) else { return };
    let mut entity = world.entity_mut(entity);
    match camera {
        Some(camera) => {
            let camera = GameCameraData::configured(entity.get(), camera.mode, camera.target_entity);
            entity.insert_if_new((FirstPersonState::default(), OrbitalState::default()));
            entity.insert(camera);
        }
        None => {
            entity.remove::<CameraComponents>();
        }
    }
}

/// Make this entity the only active game camera, or none, for undo and redo.
pub(super) fn write_active_camera(world: &mut World, id: Option<&str>) {
    let holders: Vec<Entity> =
        world.query_filtered::<Entity, With<ActiveGameCamera>>().iter(world).collect();
    for entity in holders {
        world.entity_mut(entity).remove::<ActiveGameCamera>();
    }
    if let Some(entity) = id.and_then(|id| entity_with_id(world, id)) {
        world.entity_mut(entity).insert(ActiveGameCamera);
    }
}

/// Reads mouse delta commands from the pending queue and updates FirstPersonState yaw/pitch.
/// Runs in PlaySystemSet, BEFORE game_camera_system so updated values are used same frame.
fn first_person_mouse_look(
    mut pending: ResMut<PendingCommands>,
    mut query: Query<(&GameCameraData, &mut FirstPersonState), With<ActiveGameCamera>>,
) {
    // Drain all queued mouse deltas
    let deltas: Vec<_> = pending.mouse_delta_requests.drain(..).collect();
    if deltas.is_empty() {
        return;
    }

    let Ok((camera_data, mut fp_state)) = query.single_mut() else {
        return;
    };

    let (sensitivity, pitch_clamp) = match &camera_data.mode {
        GameCameraMode::FirstPerson { mouse_sensitivity, pitch_clamp, .. } => {
            (*mouse_sensitivity, *pitch_clamp)
        }
        _ => return, // Not in FirstPerson mode — ignore deltas
    };

    for delta in deltas {
        // Apply sensitivity-scaled delta to yaw and pitch (in degrees)
        // dx -> yaw (horizontal), dy -> pitch (vertical)
        fp_state.yaw -= delta.dx * sensitivity;
        fp_state.pitch -= delta.dy * sensitivity;

        // Yaw: unlimited rotation, wrap at 360 degrees
        fp_state.yaw = fp_state.yaw.rem_euclid(360.0);

        // Pitch: clamp to prevent gimbal lock
        let (min_pitch, max_pitch) = pitch_clamp;
        fp_state.pitch = clamp_ordered(fp_state.pitch, min_pitch, max_pitch);
    }
}

type EngineView<'w, 's> = Query<
    'w,
    's,
    (&'static mut Transform, Option<&'static mut PanOrbitCamera>, Option<&'static mut Projection>),
    With<super::camera::EditorCamera>,
>;

/// Show the game through its active camera. Runs during Play only.
fn game_camera_system(
    time: Res<Time>,
    mut cameras: Query<
        (Entity, &mut GameCameraData, Option<&FirstPersonState>, Option<&OrbitalState>),
        With<ActiveGameCamera>,
    >,
    objects: Query<(Entity, Option<&EntityId>, &GlobalTransform, Option<&super::game_components::GameComponents>)>,
    engine_cameras: Query<(), With<super::camera::EditorCamera>>,
    mut engine_camera: EngineView,
    mut view: ResMut<GameView>,
    physics: ReadRapierContext,
) {
    let Ok((holder, mut camera_data, first_person_state, orbital_state)) = cameras.single_mut() else {
        return; // No active game camera
    };
    let Ok((mut camera_transform, orbit, projection)) = engine_camera.single_mut() else { return };
    let is_first = view.show(Shown::Camera(holder), &camera_transform, orbit);

    let delta = time.delta_secs();

    // Update shake timer
    if camera_data.shake_timer > 0.0 {
        camera_data.shake_timer -= delta;
        if camera_data.shake_timer <= 0.0 {
            camera_data.shake_intensity = 0.0;
        }
    }

    // Where the camera's object is. For the engine's own camera, where it was before Play.
    let own_place = match objects.get(holder) {
        Ok((_, _, place, _)) if !engine_cameras.contains(holder) => place.compute_transform(),
        _ => view.before.map_or(*camera_transform, |(place, _)| place),
    };
    let is_player = |components: Option<&_>| components.is_some_and(super::character_controller::has_character_controller);
    let target = match camera_data.target_entity.as_deref() {
        Some(id) if !id.is_empty() => objects.iter().find(|(_, own, ..)| own.is_some_and(|own| own.0 == id)),
        // Without a target, the player: the camera's own object, or else the first one.
        _ => objects
            .get(holder)
            .ok()
            .filter(|(.., components)| is_player(*components))
            .or_else(|| objects.iter().find(|(.., components)| is_player(*components))),
    }
    .map(|(entity, _, place, _)| (entity, place.compute_transform()));
    let target_transform = target.map(|(_, place)| place);

    if is_first || matches!(camera_data.mode, GameCameraMode::Fixed { .. }) {
        *camera_transform = own_place;
    }
    // In place at once. A view that flies in from somewhere else hides the start of the game.
    let rate = |damping: f32| if is_first { f32::INFINITY } else { damping };
    // The first frame can take no time at all.
    let delta = if is_first { 1.0 } else { delta };

    // Clone mode to avoid borrow conflict
    let mode = camera_data.mode.clone();

    // Apply mode-specific logic
    match &mode {
        GameCameraMode::ThirdPersonFollow { offset, damping, min_distance, max_distance, look_at_target, collision_avoidance } => {
            if let Some((target, target_t)) = target {
                update_third_person(
                    &mut camera_transform,
                    &target_t,
                    *offset,
                    rate(*damping),
                    *min_distance,
                    *look_at_target,
                    delta,
                );
                // Only what stands still or is moved by a script. The view would jump with every loose thing.
                let walls = QueryFilter::exclude_dynamic().exclude_sensors().exclude_collider(target).exclude_rigid_body(target);
                limit_distance(&mut camera_transform, target_t.translation, *offset, *min_distance, *max_distance, |from, way, length| {
                    let physics = physics.single().ok().filter(|_| *collision_avoidance)?;
                    physics.cast_ray(from, way, length, true, walls).map(|(_, distance)| distance)
                });
            }
        }
        GameCameraMode::FirstPerson { eye_height, .. } => {
            if let Some(target_t) = target_transform {
                if let Some(fp_state) = first_person_state {
                    update_first_person(
                        &mut camera_transform,
                        &target_t,
                        *eye_height,
                        fp_state.yaw,
                        fp_state.pitch,
                    );
                }
            }
        }
        GameCameraMode::SideScroller { z_offset, follow_y, y_bounds, damping } => {
            if let Some(target_t) = target_transform {
                update_side_scroller(
                    &mut camera_transform,
                    &target_t,
                    *z_offset,
                    *follow_y,
                    *y_bounds,
                    rate(*damping),
                    delta,
                );
            }
        }
        GameCameraMode::TopDown { height, damping, follow_rotation } => {
            if let Some(target_t) = target_transform {
                update_top_down(
                    &mut camera_transform,
                    &target_t,
                    *height,
                    rate(*damping),
                    *follow_rotation,
                    delta,
                );
            }
        }
        GameCameraMode::Fixed { look_at } => {
            if let Some(look_at_pos) = look_at {
                camera_transform.look_at(*look_at_pos, Vec3::Y);
            }
        }
        GameCameraMode::Orbital { radius, .. } => {
            if let Some(target_t) = target_transform {
                if let Some(orbital_state) = orbital_state {
                    update_orbital(
                        &mut camera_transform,
                        &target_t,
                        *radius,
                        orbital_state.angle,
                    );
                }
            }
        }
    }

    let fov = match mode {
        GameCameraMode::FirstPerson { fov, .. } => Some(fov),
        _ => None,
    };
    view.set_fov(projection, fov);

    // Apply camera shake (additive offset)
    if camera_data.shake_intensity > 0.0 {
        let elapsed = time.elapsed_secs();
        let decay = camera_data.shake_timer / camera_data.shake_duration.max(0.001);
        let intensity = camera_data.shake_intensity * decay;
        let shake_offset = Vec3::new(
            (elapsed * 20.0).sin() * intensity,
            (elapsed * 25.0).cos() * intensity,
            (elapsed * 30.0).sin() * intensity * 0.5,
        );
        camera_transform.translation += shake_offset;
    }
}

/// Behind and above the player, on the positive Z side. A character moves along the world's
/// axes, so from here the right key goes right and the up key goes away from the viewer.
const PLAYER_VIEW_OFFSET: Vec3 = Vec3::new(0.0, 6.0, 9.0);

/// What the engine's own camera shows during a game.
#[derive(Clone, Copy, PartialEq)]
enum Shown {
    /// This object, because no game camera is active.
    Player(Entity),
    /// What the game camera on this object asks for.
    Camera(Entity),
}

#[derive(Resource, Default)]
struct GameView {
    shown: Option<Shown>,
    /// The author's view from before Play, for Stop.
    before: Option<(Transform, Option<PanOrbitCamera>)>,
    /// The author's field of view from before Play, in radians.
    own_fov: Option<f32>,
}

impl GameView {
    /// Take the engine's camera for the game. Returns whether it showed something else before.
    fn show(&mut self, what: Shown, place: &Transform, orbit: Option<Mut<PanOrbitCamera>>) -> bool {
        if self.before.is_none() {
            self.before = Some((*place, orbit.as_deref().copied()));
        }
        if let Some(mut orbit) = orbit.filter(|orbit| orbit.enabled) {
            // It would turn the view back whenever the mouse is dragged.
            orbit.enabled = false;
        }
        self.shown.replace(what) != Some(what)
    }

    /// Show the game with this vertical field of view in degrees, or with the author's own.
    fn set_fov(&mut self, projection: Option<Mut<Projection>>, degrees: Option<f32>) {
        let Some(mut projection) = projection else { return };
        let Projection::Perspective(lens) = &*projection else { return };
        let own = *self.own_fov.get_or_insert(lens.fov);
        let fov = degrees.map_or(own, |degrees| degrees.clamp(1.0, 179.0).to_radians());
        if lens.fov != fov {
            let Projection::Perspective(lens) = &mut *projection else { return };
            lens.fov = fov;
        }
    }
}

/// A 3D game without an active camera shows its player, in the editor's Play too (#10692).
///
/// The view then belongs to the engine's own camera, which is not saved with a scene. It
/// follows the first object with a character controller, and stays where it is when there
/// is none.
fn follow_player_without_camera(
    time: Res<Time>,
    project_type: Option<Res<super::project_type::ProjectType>>,
    chosen: Query<(), With<ActiveGameCamera>>,
    players: Query<(Entity, &super::game_components::GameComponents, &GlobalTransform)>,
    mut engine_camera: EngineView,
    mut view: ResMut<GameView>,
) {
    let is_2d = matches!(project_type.as_deref(), Some(super::project_type::ProjectType::TwoD));
    if is_2d || !chosen.is_empty() {
        return;
    }
    let is_player = |components| super::character_controller::has_character_controller(components);
    // The same one as long as it is there. The order of a query can change during a game.
    let followed = match view.shown {
        Some(Shown::Player(entity)) => players.get(entity).ok(),
        _ => None,
    };
    let target = followed
        .filter(|(_, components, _)| is_player(components))
        .or_else(|| players.iter().find(|(_, components, _)| is_player(components)));
    let (Some((entity, _, player)), Ok((mut transform, orbit, projection))) = (target, engine_camera.single_mut()) else {
        return;
    };
    let is_first = view.show(Shown::Player(entity), &transform, orbit);
    view.set_fov(projection, None);
    let player = Transform::from_translation(player.translation());
    // In place at once. A view that flies in from somewhere else hides the start of the game.
    let (damping, delta) = if is_first { (f32::INFINITY, 1.0) } else { (5.0, time.delta_secs()) };
    update_third_person(&mut transform, &player, PLAYER_VIEW_OFFSET, damping, 2.0, true, delta);
}

/// After Stop, the author looks at the scene from where they did before Play.
fn give_back_editor_view(mode: Res<EngineMode>, mut view: ResMut<GameView>, mut engine_camera: EngineView) {
    if !mode.is_edit() || view.shown.is_none() {
        return;
    }
    // The next Play starts at its own place, and does not glide there from this one.
    view.shown = None;
    let (Some((place, controls)), Ok((mut transform, orbit, projection))) = (view.before.take(), engine_camera.single_mut()) else {
        return;
    };
    *transform = place;
    view.set_fov(projection, None);
    view.own_fov = None;
    if let (Some(controls), Some(mut orbit)) = (controls, orbit) {
        *orbit = controls;
    }
}

/// System to update OrbitalState angle (separated to avoid query conflicts).
fn update_orbital_angle(
    time: Res<Time>,
    mut query: Query<(&GameCameraData, &mut OrbitalState), With<ActiveGameCamera>>,
) {
    for (camera_data, mut orbital_state) in query.iter_mut() {
        if let GameCameraMode::Orbital { auto_rotate, auto_rotate_speed, .. } = &camera_data.mode {
            if *auto_rotate {
                orbital_state.angle += auto_rotate_speed.to_radians() * time.delta_secs();
            }
        }
    }
}

fn update_third_person(
    camera_transform: &mut Transform,
    target_transform: &Transform,
    offset: Vec3,
    damping: f32,
    min_distance: f32,
    look_at_target: bool,
    delta: f32,
) {
    // Desired position: target + local offset (rotated by target's rotation)
    let desired_pos = target_transform.translation + target_transform.rotation * offset;

    // Clamp distance
    let dir = desired_pos - target_transform.translation;
    let dist = dir.length();
    let final_pos = if dist < min_distance && dist > 0.0 {
        target_transform.translation + dir.normalize() * min_distance
    } else {
        desired_pos
    };

    // Damped follow
    let t = follow_lerp_factor(damping, delta);
    camera_transform.translation = camera_transform.translation.lerp(final_pos, t);

    // Look at target
    if look_at_target {
        camera_transform.look_at(target_transform.translation, Vec3::Y);
    }
}

/// What a camera has that nobody gave a maximum.
const DEFAULT_MAX_DISTANCE: f32 = 10.0;
/// Room between the camera and a wall, so that it does not look through the wall's edge.
const WALL_GAP: f32 = 0.2;

/// Bring the camera nearer on its line to the target, when it is too far away or behind a wall.
/// On that line, it looks at the target as before.
///
/// `wall` says how far the first wall is from a point, in a direction, within a length.
fn limit_distance(
    camera_transform: &mut Transform,
    target: Vec3,
    offset: Vec3,
    min_distance: f32,
    max_distance: f32,
    wall: impl FnOnce(Vec3, Vec3, f32) -> Option<f32>,
) {
    let Ok((way, distance)) = Dir3::new_and_length(camera_transform.translation - target) else { return };
    // The inspector sets a distance and shows no maximum, so the default must not cut that distance.
    let max = if max_distance == DEFAULT_MAX_DISTANCE { max_distance.max(offset.length()) } else { max_distance };
    let free = distance.min(max);
    // The ray starts a little away from the target, or one that stands on its origin would find its
    // ground. What it finds is shorter by as much, which leaves the gap between camera and wall.
    let nearest = wall(target + way * WALL_GAP, *way, free).map_or(free, |wall| free.min(wall.max(min_distance)));
    if nearest < distance {
        camera_transform.translation = target + way * nearest;
    }
}

fn update_first_person(
    camera_transform: &mut Transform,
    target_transform: &Transform,
    eye_height: f32,
    yaw: f32,
    pitch: f32,
) {
    // Position at target + eye height
    camera_transform.translation = target_transform.translation + Vec3::Y * eye_height;

    // Rotation from yaw/pitch
    let yaw_quat = Quat::from_rotation_y(yaw.to_radians());
    let pitch_quat = Quat::from_rotation_x(pitch.to_radians());
    camera_transform.rotation = yaw_quat * pitch_quat;
}

fn update_side_scroller(
    camera_transform: &mut Transform,
    target_transform: &Transform,
    z_offset: f32,
    follow_y: bool,
    y_bounds: Option<(f32, f32)>,
    damping: f32,
    delta: f32,
) {
    let mut desired_pos = camera_transform.translation;
    desired_pos.x = target_transform.translation.x;
    desired_pos.z = z_offset;

    if follow_y {
        let mut target_y = target_transform.translation.y;
        if let Some((min_y, max_y)) = y_bounds {
            target_y = clamp_ordered(target_y, min_y, max_y);
        }
        desired_pos.y = target_y;
    }

    let t = follow_lerp_factor(damping, delta);
    camera_transform.translation = camera_transform.translation.lerp(desired_pos, t);

    // Face forward (negative Z)
    camera_transform.look_to(Vec3::NEG_Z, Vec3::Y);
}

fn update_top_down(
    camera_transform: &mut Transform,
    target_transform: &Transform,
    height: f32,
    damping: f32,
    follow_rotation: bool,
    delta: f32,
) {
    let desired_pos = target_transform.translation + Vec3::Y * height;
    let t = follow_lerp_factor(damping, delta);
    camera_transform.translation = camera_transform.translation.lerp(desired_pos, t);

    if follow_rotation {
        camera_transform.rotation = target_transform.rotation * Quat::from_rotation_x(-std::f32::consts::FRAC_PI_2);
    } else {
        // Away from the viewer is up in the picture. The world's up is the way it looks, so
        // with that the picture was turned by any angle, and by another one later.
        camera_transform.look_at(target_transform.translation, Vec3::NEG_Z);
    }
}

fn update_orbital(
    camera_transform: &mut Transform,
    target_transform: &Transform,
    radius: f32,
    angle: f32,
) {
    let offset = Vec3::new(
        angle.cos() * radius,
        radius * 0.5, // slight elevation
        angle.sin() * radius,
    );

    camera_transform.translation = target_transform.translation + offset;
    camera_transform.look_at(target_transform.translation, Vec3::Y);
}

#[cfg(test)]
mod flat_wire_tests {
    use super::*;
    use serde_json::json;

    /// Every discriminator the command layer accepts must round-trip back to itself, or an event
    /// consumer would read a mode the caller can never re-send.
    #[test]
    fn every_mode_round_trips_through_flat_form() {
        for name in GameCameraMode::FLAT_MODES {
            let mode = GameCameraMode::from_flat(name, &json!({}))
                .unwrap_or_else(|e| panic!("`{}` must be constructible from a bare payload: {}", name, e));
            let flat = mode.to_flat();
            assert_eq!(flat["mode"], json!(name), "flattened discriminator drifted for `{}`", name);

            let back = GameCameraMode::from_flat(name, &flat)
                .unwrap_or_else(|e| panic!("`{}` failed to re-parse its own flat form: {}", name, e));
            assert_eq!(back, mode, "`{}` did not survive the round trip", name);
        }
    }

    /// Re-render a JSON value at f32 precision so a wire literal can be compared against the value
    /// that came back through an `f32` field. A JSON number is an f64, and narrowing it is lossy
    /// (`1.9` becomes `1.899999976158142`) — that is storage precision, not a lost value, so
    /// comparing at f32 is the honest check. Everything else is compared unchanged.
    fn at_f32_precision(v: &serde_json::Value) -> serde_json::Value {
        match v {
            serde_json::Value::Number(n) => n
                .as_f64()
                .and_then(|f| serde_json::Number::from_f64(f as f32 as f64))
                .map(serde_json::Value::Number)
                .unwrap_or_else(|| v.clone()),
            serde_json::Value::Array(items) => {
                serde_json::Value::Array(items.iter().map(at_f32_precision).collect())
            }
            other => other.clone(),
        }
    }

    /// Every mode-specific parameter must survive the round trip. A key the flattener omits is a
    /// value silently lost from every event and query answer.
    #[test]
    fn mode_specific_params_survive_the_round_trip() {
        let cases = [
            ("thirdPersonFollow", json!({
                "offset": [1.0, 3.0, -7.0], "damping": 4.0, "minDistance": 1.5,
                "maxDistance": 12.0, "lookAtTarget": false, "collisionAvoidance": false,
            })),
            ("firstPerson", json!({
                "eyeHeight": 1.9, "mouseSensitivity": 0.25, "fov": 90.0, "pitchClamp": [-70.0, 70.0],
            })),
            ("sideScroller", json!({
                "zOffset": 14.0, "followY": false, "yBounds": [-2.0, 8.0], "damping": 3.0,
            })),
            ("topDown", json!({"height": 22.0, "damping": 2.5, "followRotation": true})),
            ("fixed", json!({"lookAt": [4.0, 0.0, -1.0]})),
            ("orbital", json!({"radius": 11.0, "autoRotate": false, "autoRotateSpeed": 30.0})),
        ];

        for (name, params) in cases {
            let mode = GameCameraMode::from_flat(name, &params)
                .unwrap_or_else(|e| panic!("`{}` rejected its own documented params: {}", name, e));
            let flat = mode.to_flat();

            for (key, sent) in params.as_object().expect("params is an object") {
                assert_eq!(
                    at_f32_precision(&flat[key]),
                    at_f32_precision(sent),
                    "`{}` lost or altered `{}` on the way back out",
                    name,
                    key
                );
            }
            assert_eq!(
                GameCameraMode::from_flat(name, &flat).expect("re-parse"),
                mode,
                "`{}` did not survive the round trip with params",
                name
            );
        }
    }

    /// An absent parameter takes the variant default; a present-but-wrong-typed one is an error.
    /// `dispatchCommand` returns void, so this error string is the only signal a caller who
    /// mistyped a parameter will ever get — silently defaulting would configure the wrong camera.
    #[test]
    fn wrong_typed_params_are_errors_not_silent_defaults() {
        let err = GameCameraMode::from_flat("topDown", &json!({"height": "tall"})).unwrap_err();
        assert!(err.contains("height"), "error must name the offending key: {}", err);

        let err = GameCameraMode::from_flat("topDown", &json!({"followRotation": "yes"})).unwrap_err();
        assert!(err.contains("followRotation"), "error must name the offending key: {}", err);

        let err = GameCameraMode::from_flat("thirdPersonFollow", &json!({"offset": [0.0, 2.0]})).unwrap_err();
        assert!(err.contains("offset"), "error must name the offending key: {}", err);

        let err = GameCameraMode::from_flat("thirdPersonFollow", &json!({"offset": [0.0, 2.0, "z"]})).unwrap_err();
        assert!(err.contains("offset"), "error must name the offending key: {}", err);
    }

    /// An explicit null is "not supplied", so a serializer that emits every optional key as null
    /// cannot accidentally override a default.
    #[test]
    fn null_params_take_the_default() {
        let with_null = GameCameraMode::from_flat("topDown", &json!({"height": null})).unwrap();
        let absent = GameCameraMode::from_flat("topDown", &json!({})).unwrap();
        assert_eq!(with_null, absent);
    }

    /// The optional-array modes must distinguish "no bounds" from a supplied pair in both directions.
    #[test]
    fn absent_optional_arrays_flatten_to_null() {
        let side = GameCameraMode::from_flat("sideScroller", &json!({})).unwrap();
        assert_eq!(side.to_flat()["yBounds"], json!(null));

        let fixed = GameCameraMode::from_flat("fixed", &json!({})).unwrap();
        assert_eq!(fixed.to_flat()["lookAt"], json!(null));
    }

    /// The default mode a camera is created with must itself be expressible on the wire, or a
    /// freshly-spawned camera would emit a state no caller could reproduce.
    #[test]
    fn default_mode_flattens_to_a_reparseable_form() {
        let default = GameCameraData::default().mode;
        let flat = default.to_flat();
        let name = flat["mode"].as_str().expect("flattened mode is a string");
        assert!(GameCameraMode::FLAT_MODES.contains(&name), "default mode `{}` is not on the wire", name);
        assert_eq!(GameCameraMode::from_flat(name, &flat).unwrap(), default);
    }
}

/// Covers `from_flat` field-by-field: exact wire values, per-field default fallback on a
/// partial payload, the unknown-mode error contract, zero-as-a-legitimate-value, malformed
/// `offset` arrays, and that the scene-file (externally-tagged) `Deserialize` impl still
/// accepts whatever `from_flat` builds. `flat_wire_tests` above proves the flat form round
/// trips through itself; this module proves the underlying struct fields are actually
/// correct, not just self-consistent.
#[cfg(test)]
mod from_flat_tests {
    use super::*;
    use serde_json::json;

    /// `.forge` scene files persist `GameCameraMode` through its derived, externally-tagged
    /// `Serialize`/`Deserialize` impl (e.g. `{"ThirdPersonFollow": {...}}`) — a completely
    /// different code path from `from_flat`/`to_flat`. Every mode this module builds must
    /// still round-trip through THAT impl, or a camera configured via the command layer would
    /// fail to reload from a saved scene.
    fn assert_scene_file_round_trip(mode: &GameCameraMode) {
        let tagged = serde_json::to_value(mode)
            .unwrap_or_else(|e| panic!("mode must serialize to its externally-tagged form: {}", e));
        let back: GameCameraMode = serde_json::from_value(tagged.clone()).unwrap_or_else(|e| {
            panic!(
                "externally-tagged form must deserialize back through the derived impl: {} (form: {})",
                e, tagged
            )
        });
        assert_eq!(&back, mode, "scene-file round trip altered the mode");
    }

    // ---- One test per variant: exact field values from a fully-populated flat payload ----

    #[test]
    fn third_person_follow_fields_match_the_wire_values() {
        let mode = GameCameraMode::from_flat("thirdPersonFollow", &json!({
            "offset": [1.0, 2.0, 3.0],
            "damping": 4.0,
            "minDistance": 1.5,
            "maxDistance": 12.0,
            "lookAtTarget": false,
            "collisionAvoidance": false,
        })).unwrap();
        match &mode {
            GameCameraMode::ThirdPersonFollow {
                offset, damping, min_distance, max_distance, look_at_target, collision_avoidance,
            } => {
                // Distinct x/y/z values catch a component-order swap that a symmetric offset would hide.
                assert_eq!(*offset, Vec3::new(1.0, 2.0, 3.0), "offset component order drifted");
                assert_eq!(*damping, 4.0);
                assert_eq!(*min_distance, 1.5);
                assert_eq!(*max_distance, 12.0);
                assert_eq!(*look_at_target, false);
                assert_eq!(*collision_avoidance, false);
            }
            other => panic!("expected ThirdPersonFollow, got {:?}", other),
        }
        assert_scene_file_round_trip(&mode);
    }

    #[test]
    fn first_person_fields_match_the_wire_values() {
        let mode = GameCameraMode::from_flat("firstPerson", &json!({
            "eyeHeight": 1.9,
            "mouseSensitivity": 0.25,
            "fov": 90.0,
            "pitchClamp": [-70.0, 60.0],
        })).unwrap();
        match &mode {
            GameCameraMode::FirstPerson { eye_height, mouse_sensitivity, fov, pitch_clamp } => {
                assert_eq!(*eye_height, 1.9);
                assert_eq!(*mouse_sensitivity, 0.25);
                assert_eq!(*fov, 90.0);
                assert_eq!(*pitch_clamp, (-70.0, 60.0), "pitchClamp component order drifted");
            }
            other => panic!("expected FirstPerson, got {:?}", other),
        }
        assert_scene_file_round_trip(&mode);
    }

    #[test]
    fn side_scroller_fields_match_the_wire_values() {
        let mode = GameCameraMode::from_flat("sideScroller", &json!({
            "zOffset": 14.0,
            "followY": false,
            "yBounds": [-2.0, 8.0],
            "damping": 3.0,
        })).unwrap();
        match &mode {
            GameCameraMode::SideScroller { z_offset, follow_y, y_bounds, damping } => {
                assert_eq!(*z_offset, 14.0);
                assert_eq!(*follow_y, false);
                assert_eq!(*y_bounds, Some((-2.0, 8.0)), "yBounds component order drifted");
                assert_eq!(*damping, 3.0);
            }
            other => panic!("expected SideScroller, got {:?}", other),
        }
        assert_scene_file_round_trip(&mode);
    }

    #[test]
    fn top_down_fields_match_the_wire_values() {
        let mode = GameCameraMode::from_flat("topDown", &json!({
            "height": 22.0,
            "damping": 2.5,
            "followRotation": true,
        })).unwrap();
        match &mode {
            GameCameraMode::TopDown { height, damping, follow_rotation } => {
                assert_eq!(*height, 22.0);
                assert_eq!(*damping, 2.5);
                assert_eq!(*follow_rotation, true);
            }
            other => panic!("expected TopDown, got {:?}", other),
        }
        assert_scene_file_round_trip(&mode);
    }

    #[test]
    fn fixed_fields_match_the_wire_values() {
        let mode = GameCameraMode::from_flat("fixed", &json!({
            "lookAt": [4.0, 5.0, 6.0],
        })).unwrap();
        match &mode {
            GameCameraMode::Fixed { look_at } => {
                assert_eq!(*look_at, Some(Vec3::new(4.0, 5.0, 6.0)), "lookAt component order drifted");
            }
            other => panic!("expected Fixed, got {:?}", other),
        }
        assert_scene_file_round_trip(&mode);
    }

    #[test]
    fn orbital_fields_match_the_wire_values() {
        let mode = GameCameraMode::from_flat("orbital", &json!({
            "radius": 11.0,
            "autoRotate": false,
            "autoRotateSpeed": 30.0,
        })).unwrap();
        match &mode {
            GameCameraMode::Orbital { radius, auto_rotate, auto_rotate_speed } => {
                assert_eq!(*radius, 11.0);
                assert_eq!(*auto_rotate, false);
                assert_eq!(*auto_rotate_speed, 30.0);
            }
            other => panic!("expected Orbital, got {:?}", other),
        }
        assert_scene_file_round_trip(&mode);
    }

    // ---- Per-field default fallback on a PARTIAL payload ----
    //
    // This is the failure mode the whole ticket exists to kill: a payload that only sets ONE
    // field must not reset an entity's other, previously-configured fields to their defaults.
    // Each test below sets exactly one field and asserts every sibling field is still the
    // variant's documented default, not a wholesale `..Default::default()`.

    #[test]
    fn third_person_follow_partial_payload_only_overrides_the_sent_field() {
        let mode = GameCameraMode::from_flat("thirdPersonFollow", &json!({"damping": 9.0})).unwrap();
        match mode {
            GameCameraMode::ThirdPersonFollow {
                offset, damping, min_distance, max_distance, look_at_target, collision_avoidance,
            } => {
                assert_eq!(damping, 9.0, "the sent field must take the sent value");
                assert_eq!(offset, Vec3::new(0.0, 2.0, 5.0), "unset offset must not be reset");
                assert_eq!(min_distance, 2.0, "unset minDistance must not be reset");
                assert_eq!(max_distance, 10.0, "unset maxDistance must not be reset");
                assert_eq!(look_at_target, true, "unset lookAtTarget must not be reset");
                assert_eq!(collision_avoidance, true, "unset collisionAvoidance must not be reset");
            }
            other => panic!("expected ThirdPersonFollow, got {:?}", other),
        }
    }

    #[test]
    fn first_person_partial_payload_only_overrides_the_sent_field() {
        let mode = GameCameraMode::from_flat("firstPerson", &json!({"fov": 100.0})).unwrap();
        match mode {
            GameCameraMode::FirstPerson { eye_height, mouse_sensitivity, fov, pitch_clamp } => {
                assert_eq!(fov, 100.0);
                assert_eq!(eye_height, 1.7, "unset eyeHeight must not be reset");
                assert_eq!(mouse_sensitivity, 0.1, "unset mouseSensitivity must not be reset");
                assert_eq!(pitch_clamp, (-89.0, 89.0), "unset pitchClamp must not be reset");
            }
            other => panic!("expected FirstPerson, got {:?}", other),
        }
    }

    #[test]
    fn side_scroller_partial_payload_only_overrides_the_sent_field() {
        let mode = GameCameraMode::from_flat("sideScroller", &json!({"followY": false})).unwrap();
        match mode {
            GameCameraMode::SideScroller { z_offset, follow_y, y_bounds, damping } => {
                assert_eq!(follow_y, false);
                assert_eq!(z_offset, 10.0, "unset zOffset must not be reset");
                assert_eq!(y_bounds, None, "unset yBounds must not be reset");
                assert_eq!(damping, 5.0, "unset damping must not be reset");
            }
            other => panic!("expected SideScroller, got {:?}", other),
        }
    }

    #[test]
    fn top_down_partial_payload_only_overrides_the_sent_field() {
        let mode = GameCameraMode::from_flat("topDown", &json!({"damping": 1.0})).unwrap();
        match mode {
            GameCameraMode::TopDown { height, damping, follow_rotation } => {
                assert_eq!(damping, 1.0);
                assert_eq!(height, 15.0, "unset height must not be reset");
                assert_eq!(follow_rotation, false, "unset followRotation must not be reset");
            }
            other => panic!("expected TopDown, got {:?}", other),
        }
    }

    #[test]
    fn orbital_partial_payload_only_overrides_the_sent_field() {
        let mode = GameCameraMode::from_flat("orbital", &json!({"radius": 20.0})).unwrap();
        match mode {
            GameCameraMode::Orbital { radius, auto_rotate, auto_rotate_speed } => {
                assert_eq!(radius, 20.0);
                assert_eq!(auto_rotate, true, "unset autoRotate must not be reset");
                assert_eq!(auto_rotate_speed, 15.0, "unset autoRotateSpeed must not be reset");
            }
            other => panic!("expected Orbital, got {:?}", other),
        }
    }

    // ---- Unrecognized mode: an error naming the offending mode, never a silent default ----

    #[test]
    fn unrecognized_mode_is_an_error_not_a_silent_third_person_default() {
        let err = GameCameraMode::from_flat("cinematic", &json!({})).unwrap_err();
        assert!(err.contains("cinematic"), "error must name the offending mode: {}", err);
        assert!(
            GameCameraMode::FLAT_MODES.iter().any(|m| err.contains(m)),
            "error should list the valid modes so a typo is self-correcting: {}",
            err
        );
    }

    // ---- 0.0 is a legitimate value, not "absent" ----

    #[test]
    fn zero_is_preserved_not_treated_as_absent() {
        let orbital = GameCameraMode::from_flat("orbital", &json!({"autoRotateSpeed": 0.0})).unwrap();
        match orbital {
            GameCameraMode::Orbital { auto_rotate_speed, .. } => {
                assert_eq!(auto_rotate_speed, 0.0, "an exact 0.0 auto-rotate speed (no-op orbit) must survive");
            }
            other => panic!("expected Orbital, got {:?}", other),
        }

        let third_person = GameCameraMode::from_flat("thirdPersonFollow", &json!({"damping": 0.0})).unwrap();
        match third_person {
            GameCameraMode::ThirdPersonFollow { damping, .. } => {
                // Damping is a RATE PER SECOND, not a 0..1 blend factor: the follow
                // systems compute `t = follow_lerp_factor(damping, delta)`, so 0.0 yields
                // t = 0 and the camera never converges on its target — it freezes
                // where it is. That is a legitimate thing to ask for and a
                // completely different outcome from the 5.0 default, which is
                // exactly why it must not be silently treated as "absent".
                assert_eq!(damping, 0.0, "an exact 0.0 damping (frozen follow) must survive");
            }
            other => panic!("expected ThirdPersonFollow, got {:?}", other),
        }
    }

    // ---- a negative damping is refused at the wire ----

    #[test]
    fn negative_damping_is_rejected_on_every_variant_that_reads_it() {
        // `follow_lerp_factor` floors a negative rate's factor at 0.0, so the
        // camera freezes where it is (before the floor it extrapolated AWAY from
        // its target, ~16x per second at 60fps with -3). Neither is a framing
        // anyone asks for, and nothing downstream can tell it apart from a rate
        // the caller meant, so the wire is the place to refuse it.
        for mode in ["thirdPersonFollow", "sideScroller", "topDown"] {
            let err = GameCameraMode::from_flat(mode, &json!({"damping": -3.0}))
                .expect_err(&format!("{} must refuse a negative damping", mode));
            assert!(
                err.contains("damping"),
                "{}: the error must name the field the caller mistyped, got {:?}",
                mode,
                err
            );
        }
    }

    #[test]
    fn a_large_damping_is_accepted_because_the_follow_saturates_it() {
        // The floor is not a general range policy. `follow_lerp_factor`'s 1.0
        // ceiling already turns a too-large rate into "snap to the target",
        // which is coherent, so
        // refusing one would substitute this module's taste for the author's.
        let mode = GameCameraMode::from_flat("topDown", &json!({"damping": 10_000.0})).unwrap();
        match mode {
            GameCameraMode::TopDown { damping, .. } => assert_eq!(damping, 10_000.0),
            other => panic!("expected TopDown, got {:?}", other),
        }
    }

    // ---- null on a numeric field falls back to the default, never NaN ----

    #[test]
    fn explicit_null_on_a_numeric_field_falls_back_to_default_not_nan() {
        let mode = GameCameraMode::from_flat("orbital", &json!({"radius": null})).unwrap();
        match mode {
            GameCameraMode::Orbital { radius, .. } => {
                assert!(!radius.is_nan(), "null must never produce NaN");
                assert_eq!(radius, 8.0, "null must take the documented default, same as omitting the key");
            }
            other => panic!("expected Orbital, got {:?}", other),
        }
    }

    // ---- offset: malformed input is an error, never a panic ----

    #[test]
    fn malformed_offset_is_an_error_never_a_panic() {
        // Not an array at all.
        let err = GameCameraMode::from_flat("thirdPersonFollow", &json!({"offset": "north"})).unwrap_err();
        assert!(err.contains("offset"), "error must name `offset`: {}", err);

        // Wrong length (too short).
        let err = GameCameraMode::from_flat("thirdPersonFollow", &json!({"offset": [1.0]})).unwrap_err();
        assert!(err.contains("offset"), "error must name `offset`: {}", err);

        // Wrong length (too long).
        let err = GameCameraMode::from_flat("thirdPersonFollow", &json!({"offset": [1.0, 2.0, 3.0, 4.0]})).unwrap_err();
        assert!(err.contains("offset"), "error must name `offset`: {}", err);

        // A null entry inside an otherwise well-formed array.
        let err = GameCameraMode::from_flat("thirdPersonFollow", &json!({"offset": [1.0, null, 3.0]})).unwrap_err();
        assert!(err.contains("offset"), "error must name `offset`: {}", err);

        // A non-numeric entry inside an otherwise well-formed array.
        let err = GameCameraMode::from_flat("thirdPersonFollow", &json!({"offset": [1.0, true, 3.0]})).unwrap_err();
        assert!(err.contains("offset"), "error must name `offset`: {}", err);
    }

    /// `f32::clamp` panics when `min > max`, and a panic inside a Bevy system
    /// poisons the WASM instance — the user loses the page and any unsaved
    /// scene. Both clamp bounds on this enum come from caller-supplied pairs, so
    /// an inverted range has to be refused before it is ever stored.
    #[test]
    fn rejects_inverted_ranges() {
        for (mode, key, payload) in [
            ("firstPerson", "pitchClamp", json!({"pitchClamp": [89.0, -89.0]})),
            ("sideScroller", "yBounds", json!({"yBounds": [8.0, -2.0]})),
        ] {
            let err = GameCameraMode::from_flat(mode, &payload).unwrap_err();
            assert!(err.contains(key), "error must name `{}`: {}", key, err);
        }

        // Equal bounds are a degenerate but legal range — `clamp(x, 5, 5)` is 5,
        // not a panic — so this must be accepted, not swept up by the check.
        assert!(GameCameraMode::from_flat("firstPerson", &json!({"pitchClamp": [5.0, 5.0]})).is_ok());

        // Not a clamp today, but the same nonsense, and rejected on the same terms.
        let err = GameCameraMode::from_flat(
            "thirdPersonFollow",
            &json!({"minDistance": 12.0, "maxDistance": 3.0}),
        )
        .unwrap_err();
        assert!(err.contains("minDistance"), "error must name the pair: {}", err);
    }

    /// `as f32` is a saturating cast, so a FINITE JSON number can arrive as
    /// `f32::INFINITY`. This is the half no JS-side `Number.isFinite()` can
    /// cover: the value is finite right up until it crosses into `f32`.
    #[test]
    fn rejects_values_that_saturate_to_infinity() {
        let err = GameCameraMode::from_flat("topDown", &json!({"height": 1e39})).unwrap_err();
        assert!(err.contains("finite"), "error must say finite: {}", err);

        // Inside an array the stakes are higher — these are the clamp bounds, and
        // `[1e39, -1e39]` narrows to `(inf, -inf)`, which is ordered on the JS
        // side and inverted by the time it is an `f32`.
        let err =
            GameCameraMode::from_flat("firstPerson", &json!({"pitchClamp": [1e39, -1e39]})).unwrap_err();
        assert!(err.contains("finite"), "error must say finite: {}", err);
    }

    /// `from_flat` guards the command path, but `.forge` scene files deserialize
    /// through the derived impl and never touch it — so the consume sites must
    /// survive a bad range on their own.
    #[test]
    fn clamp_ordered_never_panics_on_bad_bounds() {
        // Inverted: ordered, then applied.
        assert_eq!(clamp_ordered(50.0, 89.0, -89.0), 50.0);
        assert_eq!(clamp_ordered(200.0, 89.0, -89.0), 89.0);
        assert_eq!(clamp_ordered(-200.0, 89.0, -89.0), -89.0);
        // Ordinary bounds still behave exactly like `clamp`.
        assert_eq!(clamp_ordered(200.0, -89.0, 89.0), 89.0);
        // Unusable bounds frame the shot wrongly rather than taking the engine down.
        assert_eq!(clamp_ordered(7.0, f32::NAN, f32::NAN), 7.0);
        assert_eq!(clamp_ordered(7.0, f32::INFINITY, f32::NEG_INFINITY), 7.0);
    }

    /// Same gap, same reasoning: `flat_damping` guards the command path, and a
    /// `.forge` file reaches `damping` without passing through it.
    #[test]
    fn follow_lerp_factor_stays_on_the_unit_interval() {
        // The ordinary case is untouched — 5.0 at 60fps is the shipped default.
        assert!((follow_lerp_factor(5.0, 1.0 / 60.0) - 5.0 / 60.0).abs() < 1e-6);
        // A frozen follow is a legitimate authored outcome and must stay exact.
        assert_eq!(follow_lerp_factor(0.0, 1.0 / 60.0), 0.0);
        // Above 1.0 still saturates to "snap", as it always did.
        assert_eq!(follow_lerp_factor(10_000.0, 1.0 / 60.0), 1.0);
        // The fix: a negative factor would extrapolate away from the target and
        // compound every frame. Floored to a frozen camera the author can see.
        assert_eq!(follow_lerp_factor(-3.0, 1.0 / 60.0), 0.0);
        // No magnitude of negative rate may reverse the follow, and the bound
        // that was already here has to hold for a long frame after a stall as
        // well as for a large rate — the product is what saturates, so both
        // factors need their own case.
        assert_eq!(follow_lerp_factor(-1e9, 1.0), 0.0);
        assert_eq!(follow_lerp_factor(5.0, 10.0), 1.0);
        // NaN must not reach `lerp`: `clamp` panics only on a NaN BOUND, so with
        // literal bounds it returns NaN quietly, and a NaN translation poisons
        // every transform derived from it.
        assert_eq!(follow_lerp_factor(f32::NAN, 1.0 / 60.0), 0.0);
        // `INFINITY * 0.0` is NaN — a paused frame with an infinite rate.
        assert_eq!(follow_lerp_factor(f32::INFINITY, 0.0), 0.0);
        // The infinities clamp on their own, and are left to: an infinite rate
        // has to mean the same thing as an enormous one, or the function is
        // discontinuous exactly where nobody would look for it.
        assert_eq!(follow_lerp_factor(f32::INFINITY, 1.0 / 60.0), 1.0);
        assert_eq!(follow_lerp_factor(f32::NEG_INFINITY, 1.0 / 60.0), 0.0);
        assert_eq!(follow_lerp_factor(1e38, 1.0 / 60.0), 1.0);
    }

    /// Distance from `camera` to where a follow mode wants it to be.
    fn gap(camera: &Transform, desired: Vec3) -> f32 {
        (camera.translation - desired).length()
    }

    // The three tests below exist because testing `follow_lerp_factor` alone does
    // not pin the fix: revert just the three call sites to
    // `let t = (damping * delta).min(1.0);` and every other test in this file
    // still passes. Each consume site is a separate `let t = …`, so each needs its
    // own assertion that it is the guarded one.
    //
    // A negative rate is asserted as an EXACT freeze rather than "moved less":
    // `lerp(a, b, 0.0)` is `a` bit-for-bit, and a frozen camera is the authored
    // outcome the floor chooses deliberately (see `follow_lerp_factor`). The
    // companion gap assertion is what states the defect — the old factor pushed
    // the camera the wrong way and compounded it every frame.

    #[test]
    fn third_person_never_extrapolates_away_from_the_target() {
        let target = Transform::from_translation(Vec3::new(10.0, 0.0, 0.0));
        let offset = Vec3::new(0.0, 5.0, 10.0);
        let desired = target.translation + offset;
        let mut camera = Transform::from_translation(Vec3::ZERO);
        let before = gap(&camera, desired);

        update_third_person(
            &mut camera,
            &target,
            offset,
            -3.0,
            0.0,
            true,
            1.0 / 60.0,
        );

        assert_eq!(camera.translation, Vec3::ZERO);
        assert!(gap(&camera, desired) <= before);
    }

    #[test]
    fn side_scroller_never_extrapolates_away_from_the_target() {
        let target = Transform::from_translation(Vec3::new(10.0, 3.0, 0.0));
        let desired = Vec3::new(10.0, 3.0, 12.0);
        let mut camera = Transform::from_translation(Vec3::ZERO);
        let before = gap(&camera, desired);

        update_side_scroller(&mut camera, &target, 12.0, true, None, -3.0, 1.0 / 60.0);

        assert_eq!(camera.translation, Vec3::ZERO);
        assert!(gap(&camera, desired) <= before);
    }

    #[test]
    fn top_down_never_extrapolates_away_from_the_target() {
        let target = Transform::from_translation(Vec3::new(10.0, 0.0, 0.0));
        let desired = target.translation + Vec3::Y * 20.0;
        let mut camera = Transform::from_translation(Vec3::ZERO);
        let before = gap(&camera, desired);

        update_top_down(&mut camera, &target, 20.0, -3.0, false, 1.0 / 60.0);

        assert_eq!(camera.translation, Vec3::ZERO);
        assert!(gap(&camera, desired) <= before);
    }
}

/// `set_game_camera` rebuilds the whole component from the request, so anything on it that the
/// request does not carry has to be preserved deliberately. These cover the two things that are
/// NOT authored: the shake fields, and (in the bridge) the accumulated look state.
#[cfg(test)]
mod configured_tests {
    use super::*;

    fn shaking() -> GameCameraData {
        GameCameraData {
            shake_intensity: 0.4,
            shake_duration: 1.5,
            shake_timer: 0.9,
            ..Default::default()
        }
    }

    #[test]
    fn keeps_a_running_shake_across_a_reconfiguration() {
        let existing = shaking();
        let next = GameCameraData::configured(
            Some(&existing),
            GameCameraMode::TopDown { height: 30.0, damping: 5.0, follow_rotation: false },
            Some("player".to_string()),
        );

        assert_eq!(next.shake_intensity, 0.4);
        assert_eq!(next.shake_duration, 1.5);
        assert_eq!(next.shake_timer, 0.9);
    }

    #[test]
    fn takes_mode_and_target_from_the_request() {
        let existing = shaking();
        let next = GameCameraData::configured(
            Some(&existing),
            GameCameraMode::TopDown { height: 30.0, damping: 5.0, follow_rotation: false },
            Some("player".to_string()),
        );

        assert_eq!(next.mode, GameCameraMode::TopDown { height: 30.0, damping: 5.0, follow_rotation: false });
        assert_eq!(next.target_entity.as_deref(), Some("player"));
    }

    #[test]
    fn a_cleared_target_clears_it() {
        let existing = GameCameraData {
            target_entity: Some("player".to_string()),
            ..Default::default()
        };
        let next = GameCameraData::configured(
            Some(&existing),
            GameCameraMode::TopDown { height: 30.0, damping: 5.0, follow_rotation: false },
            None,
        );

        assert_eq!(next.target_entity, None);
    }

    #[test]
    fn a_camera_with_no_prior_component_starts_unshaken() {
        let next = GameCameraData::configured(
            None,
            GameCameraMode::TopDown { height: 30.0, damping: 5.0, follow_rotation: false },
            None,
        );

        assert_eq!(next.shake_intensity, 0.0);
        assert_eq!(next.shake_duration, 0.0);
        assert_eq!(next.shake_timer, 0.0);
    }
}

#[cfg(test)]
mod removal_tests {
    use super::*;
    use crate::core::pending_commands::RemoveGameCameraRequest;

    fn run_removal(world: &mut World) {
        let mut schedule = Schedule::default();
        schedule.add_systems(apply_remove_game_camera_requests);
        schedule.run(world);
    }

    #[test]
    fn removal_clears_configuration_active_marker_and_mode_state() {
        let mut world = World::new();
        let mut pending = PendingCommands::default();
        pending.remove_game_camera_requests.push(RemoveGameCameraRequest {
            entity_id: "camera-1".into(),
        });
        world.insert_resource(pending);
        world.insert_resource(EngineMode::Edit);
        world.insert_resource(HistoryStack::default());
        let entity = world.spawn((
            EntityId("camera-1".into()),
            GameCameraData::default(),
            ActiveGameCamera,
            FirstPersonState::default(),
            OrbitalState::default(),
        )).id();
        run_removal(&mut world);

        let entity = world.entity(entity);
        assert!(!entity.contains::<GameCameraData>());
        assert!(!entity.contains::<ActiveGameCamera>());
        assert!(!entity.contains::<FirstPersonState>());
        assert!(!entity.contains::<OrbitalState>());
    }

    #[test]
    fn unknown_id_is_a_safe_no_op_and_the_request_is_drained() {
        let mut world = World::new();
        let mut pending = PendingCommands::default();
        pending.remove_game_camera_requests.push(RemoveGameCameraRequest {
            entity_id: "missing".into(),
        });
        world.insert_resource(pending);
        world.insert_resource(EngineMode::Edit);
        world.insert_resource(HistoryStack::default());
        let entity = world.spawn((EntityId("camera-1".into()), GameCameraData::default())).id();
        run_removal(&mut world);

        assert!(world.entity(entity).contains::<GameCameraData>());
        assert!(world.resource::<PendingCommands>().remove_game_camera_requests.is_empty());
    }
}

/// Camera edits are undo steps, and the browser hears the state each one leaves (#10579).
#[cfg(test)]
mod history_tests {
    use super::*;
    use crate::core::component_resync::ComponentResyncKind;
    use crate::core::entity_factory::{apply_delete_requests, apply_redo_requests, apply_undo_requests};
    use crate::core::entity_id::{EntityName, EntityVisible};
    use crate::core::history::{queue_redo_from_bridge, queue_undo_from_bridge};
    use crate::core::pending_commands::{
        DeleteRequest, EntityType, RemoveGameCameraRequest, SetActiveGameCameraRequest, SetGameCameraRequest,
    };
    use crate::core::quality::QualitySettings;
    use crate::core::selection::{Selection, SelectionChangedEvent};

    struct Editor {
        app: App,
        /// What the browser's store holds after every event so far.
        mirror: (std::collections::BTreeMap<String, f32>, Option<String>),
    }

    fn top_down(height: f32) -> GameCameraMode {
        GameCameraMode::TopDown { height, damping: 5.0, follow_rotation: false }
    }

    impl Editor {
        fn new() -> Self {
            let mut app = App::new();
            app.insert_resource(PendingCommands::default())
                .insert_resource(HistoryStack::default())
                .insert_resource(EngineMode::Edit)
                .insert_resource(Selection::default())
                .insert_resource(QualitySettings::default())
                .insert_resource(Assets::<Mesh>::default())
                .insert_resource(Assets::<StandardMaterial>::default())
                .add_message::<SelectionChangedEvent>()
                .add_systems(Update, (
                    apply_remove_game_camera_requests,
                    apply_set_game_camera_requests,
                    apply_set_active_game_camera_requests,
                    apply_delete_requests,
                    apply_undo_requests,
                    apply_redo_requests,
                ).chain());
            for id in ["a", "b"] {
                app.world_mut().spawn((
                    EntityId(id.into()), EntityName(id.into()), EntityVisible(true),
                    EntityType::Cube, Transform::default(),
                ));
            }
            Self { app, mirror: Default::default() }
        }

        fn frame(&mut self) {
            {
                let mut pending = self.app.world_mut().resource_mut::<PendingCommands>();
                crate::core::pending::register_pending_commands(&mut *pending as *mut _);
            }
            self.app.update();
            crate::core::pending::unregister_pending_commands();
            let resyncs = std::mem::take(
                &mut self.app.world_mut().resource_mut::<PendingCommands>().component_resyncs,
            );
            for resync in resyncs {
                match resync {
                    ComponentResync::GameCamera { entity_id, data: Some(data) } => {
                        self.mirror.0.insert(entity_id, height_of(&data));
                    }
                    ComponentResync::GameCamera { entity_id, data: None } => {
                        self.mirror.0.remove(&entity_id);
                    }
                    ComponentResync::ActiveGameCamera { entity_id } => self.mirror.1 = entity_id,
                    _ => {}
                }
            }
            // The scene graph tells the browser which entities are gone.
            let ids = self.ids();
            self.mirror.0.retain(|id, _| ids.contains(id));
            self.mirror.1 = self.mirror.1.take().filter(|id| ids.contains(id));
        }

        fn ids(&mut self) -> Vec<String> {
            let world = self.app.world_mut();
            world.query::<&EntityId>().iter(world).map(|id| id.0.clone()).collect()
        }

        /// Run a frame, then enough idle ones that the next edit is a new step.
        fn step(&mut self, act: impl FnOnce(&mut PendingCommands)) {
            act(&mut self.app.world_mut().resource_mut::<PendingCommands>());
            self.frame();
            for _ in 0..CAMERA_STREAM_GAP_FRAMES {
                self.frame();
            }
        }

        fn set(&mut self, id: &str, height: f32) {
            let request = SetGameCameraRequest { entity_id: id.into(), mode: top_down(height), target_entity: None };
            self.step(|p| p.set_game_camera_requests.push(request));
        }

        fn activate(&mut self, id: Option<&str>) {
            let request = SetActiveGameCameraRequest { entity_id: id.map(Into::into) };
            self.step(|p| p.set_active_game_camera_requests.push(request));
        }

        fn remove(&mut self, id: &str) {
            self.step(|p| p.remove_game_camera_requests.push(RemoveGameCameraRequest { entity_id: id.into() }));
        }

        fn undo(&mut self) {
            self.step(|_| { queue_undo_from_bridge(); });
        }

        fn redo(&mut self) {
            self.step(|_| { queue_redo_from_bridge(); });
        }

        /// The engine's cameras, after checking that the browser agrees.
        #[track_caller]
        fn cameras(&mut self) -> (Vec<(String, f32)>, Option<String>) {
            let world = self.app.world_mut();
            let mut cameras: Vec<(String, f32)> = world
                .query::<(&EntityId, &GameCameraData)>()
                .iter(world)
                .map(|(id, data)| (id.0.clone(), height_of(data)))
                .collect();
            cameras.sort_by(|a, b| a.0.cmp(&b.0));
            let active: Vec<String> = world
                .query_filtered::<&EntityId, With<ActiveGameCamera>>()
                .iter(world)
                .map(|id| id.0.clone())
                .collect();
            assert!(active.len() <= 1, "several active cameras: {active:?}");
            let state = (cameras, active.first().cloned());
            let mirror = (self.mirror.0.clone().into_iter().collect::<Vec<_>>(), self.mirror.1.clone());
            assert_eq!(state, mirror, "the engine and the browser disagree");
            state
        }

        fn undo_steps(&mut self) -> usize {
            let mut steps = 0;
            while self.app.world_mut().resource_mut::<HistoryStack>().pop_undo().is_some() {
                steps += 1;
            }
            steps
        }
    }

    fn height_of(data: &GameCameraData) -> f32 {
        match data.mode {
            GameCameraMode::TopDown { height, .. } => height,
            _ => panic!("the tests use top-down cameras"),
        }
    }

    fn on(id: &str, height: f32) -> Vec<(String, f32)> {
        vec![(id.to_string(), height)]
    }

    #[test]
    fn every_camera_edit_can_be_undone_and_redone() {
        let mut editor = Editor::new();
        let mut states = vec![editor.cameras()];
        editor.set("a", 10.0);
        states.push(editor.cameras());
        editor.activate(Some("a"));
        states.push(editor.cameras());
        editor.set("a", 20.0);
        states.push(editor.cameras());
        editor.set("b", 30.0);
        states.push(editor.cameras());
        editor.activate(Some("b"));
        states.push(editor.cameras());
        editor.remove("b");
        states.push(editor.cameras());
        editor.activate(Some("a"));
        states.push(editor.cameras());
        editor.activate(None);
        states.push(editor.cameras());
        assert_eq!(states[3], (on("a", 20.0), Some("a".into())));
        assert_eq!(states[6], (on("a", 20.0), None), "removing the active camera leaves none active");

        for state in states.iter().rev().skip(1) {
            editor.undo();
            assert_eq!(&editor.cameras(), state);
        }
        for state in states.iter().skip(1) {
            editor.redo();
            assert_eq!(&editor.cameras(), state);
        }
    }

    #[test]
    fn a_deleted_camera_comes_back_active() {
        let mut editor = Editor::new();
        editor.set("a", 10.0);
        editor.activate(Some("a"));
        editor.step(|p| p.delete_requests.push(DeleteRequest { entity_ids: vec!["a".into()] }));
        assert_eq!(editor.cameras(), (vec![], None));
        editor.undo();
        assert_eq!(editor.cameras(), (on("a", 10.0), Some("a".into())));
    }

    #[test]
    fn a_deleted_camera_does_not_come_back_as_a_second_active_one() {
        let mut editor = Editor::new();
        editor.set("a", 10.0);
        editor.activate(Some("a"));
        editor.step(|p| p.delete_requests.push(DeleteRequest { entity_ids: vec!["a".into()] }));
        editor.activate(Some("b"));
        editor.undo();
        assert_eq!(editor.cameras(), (vec![], None));
        editor.undo();
        assert_eq!(editor.cameras(), (on("a", 10.0), Some("a".into())));
    }

    #[test]
    fn undoing_a_first_camera_leaves_an_earlier_active_flag_alone() {
        let mut editor = Editor::new();
        editor.activate(Some("a"));
        editor.set("a", 10.0);
        editor.undo();
        assert_eq!(editor.cameras(), (vec![], Some("a".into())));
    }

    #[test]
    fn a_stream_of_camera_commands_is_one_step_per_camera() {
        let mut editor = Editor::new();
        for i in 0..60 {
            for id in ["a", "b"] {
                let request =
                    SetGameCameraRequest { entity_id: id.into(), mode: top_down(i as f32), target_entity: None };
                editor.app.world_mut().resource_mut::<PendingCommands>().set_game_camera_requests.push(request);
            }
            editor.frame();
        }
        assert_eq!(editor.cameras().0, [("a".to_string(), 59.0), ("b".to_string(), 59.0)]);
        editor.undo();
        assert_eq!(editor.cameras().0, on("a", 59.0));
        editor.undo();
        assert_eq!(editor.cameras().0, []);
        assert_eq!(editor.undo_steps(), 0);
    }

    #[test]
    fn a_pause_starts_a_new_step_and_an_unchanged_camera_starts_none() {
        let mut editor = Editor::new();
        editor.set("a", 1.0);
        editor.set("a", 2.0);
        editor.set("a", 2.0);
        editor.activate(Some("a"));
        editor.activate(Some("a"));
        assert_eq!(editor.undo_steps(), 3);
    }

    #[test]
    fn an_edit_right_after_an_undo_is_a_step_of_its_own_and_ends_redo() {
        let mut editor = Editor::new();
        let set = |height| SetGameCameraRequest { entity_id: "a".into(), mode: top_down(height), target_entity: None };
        // All within one stream: no idle frames in between.
        editor.app.world_mut().resource_mut::<PendingCommands>().set_game_camera_requests.push(set(1.0));
        editor.frame();
        editor.app.world_mut().resource_mut::<PendingCommands>().set_active_game_camera_requests
            .push(SetActiveGameCameraRequest { entity_id: Some("a".into()) });
        editor.frame();
        queue_undo_from_bridge();
        editor.frame();
        editor.app.world_mut().resource_mut::<PendingCommands>().set_game_camera_requests.push(set(2.0));
        editor.frame();
        assert!(!editor.app.world().resource::<HistoryStack>().can_redo());
        editor.undo();
        assert_eq!(editor.cameras(), (on("a", 1.0), None));
    }

    #[test]
    fn a_running_game_adds_no_steps() {
        let mut editor = Editor::new();
        editor.app.insert_resource(EngineMode::Play);
        editor.set("a", 1.0);
        editor.activate(Some("a"));
        editor.remove("a");
        assert_eq!(editor.cameras(), (vec![], None));
        assert_eq!(editor.undo_steps(), 0);
    }

    #[test]
    fn the_last_of_two_activations_in_one_frame_wins() {
        let mut editor = Editor::new();
        editor.step(|p| {
            for id in ["a", "b"] {
                p.set_active_game_camera_requests.push(SetActiveGameCameraRequest { entity_id: Some(id.into()) });
            }
        });
        assert_eq!(editor.cameras().1.as_deref(), Some("b"));
        editor.activate(Some("no such entity"));
        assert_eq!(editor.cameras().1.as_deref(), Some("b"));
    }

    #[test]
    fn the_harness_sees_the_events() {
        // Guards the harness above: without this, a mirror that ignores every
        // event would still agree with an engine that has no cameras.
        let mut editor = Editor::new();
        editor.set("a", 10.0);
        assert_eq!(editor.mirror.0.get("a"), Some(&10.0));
        assert_eq!(
            ComponentResync::ActiveGameCamera { entity_id: None }.kind(),
            ComponentResyncKind::ActiveGameCamera,
        );
    }
}

/// What a script does to a camera ends with the game (#10579).
#[cfg(test)]
mod stop_tests {
    use super::*;
    use crate::core::pending_commands::{SetActiveGameCameraRequest, SetGameCameraRequest};

    #[derive(Resource)]
    struct StopNow(bool);

    fn camera(height: f32) -> GameCameraData {
        let mode = GameCameraMode::TopDown { height, damping: 5.0, follow_rotation: false };
        GameCameraData::configured(None, mode, None)
    }

    /// The part of `bridge::core_systems::apply_mode_change_requests` that matters
    /// here: "authored" gets its camera back and becomes active, "bare" has none.
    fn stop(
        stop: Res<StopNow>,
        mut mode: ResMut<EngineMode>,
        entities: Query<(Entity, &EntityId)>,
        mut commands: Commands,
    ) {
        if !stop.0 {
            return;
        }
        for (entity, id) in &entities {
            if id.0 == "authored" {
                commands.entity(entity).insert((camera(1.0), ActiveGameCamera));
            } else {
                commands.entity(entity).remove::<(GameCameraData, ActiveGameCamera)>();
            }
        }
        *mode = EngineMode::Edit;
    }

    /// `first` says on which side of the plugin the restore is registered, because
    /// without an edge that decides the order.
    fn playing(first: bool) -> App {
        let mut app = App::new();
        app.add_plugins(MinimalPlugins)
            .insert_resource(PendingCommands::default())
            .insert_resource(HistoryStack::default())
            .insert_resource(EngineMode::Play)
            .insert_resource(StopNow(false));
        if first {
            app.add_systems(Update, stop.in_set(ModeRestoreSet)).add_plugins(GameCameraPlugin);
        } else {
            app.add_plugins(GameCameraPlugin).add_systems(Update, stop.in_set(ModeRestoreSet));
        }
        app.world_mut().spawn((EntityId("authored".into()), Transform::default(), camera(1.0), ActiveGameCamera));
        app.world_mut().spawn((EntityId("bare".into()), Transform::default()));
        app.update();
        app
    }

    fn script_changes_cameras(app: &mut App, height: f32) {
        let mut pending = app.world_mut().resource_mut::<PendingCommands>();
        for id in ["authored", "bare"] {
            pending.set_game_camera_requests.push(SetGameCameraRequest {
                entity_id: id.into(),
                mode: camera(height).mode,
                target_entity: None,
            });
        }
        pending.set_active_game_camera_requests.push(SetActiveGameCameraRequest { entity_id: Some("bare".into()) });
    }

    #[track_caller]
    fn assert_only_authored(app: &mut App) {
        let world = app.world_mut();
        let cameras: Vec<(String, GameCameraMode, bool)> = world
            .query::<(&EntityId, &GameCameraData, Has<ActiveGameCamera>)>()
            .iter(world)
            .map(|(id, camera, active)| (id.0.clone(), camera.mode.clone(), active))
            .collect();
        assert_eq!(cameras, [("authored".to_string(), camera(1.0).mode, true)]);
        assert!(!world.resource::<HistoryStack>().can_undo(), "the script made an undo step");
    }

    #[test]
    fn a_camera_command_in_the_frame_of_stop_does_not_reach_the_authored_scene() {
        for first in [true, false] {
            let mut app = playing(first);
            script_changes_cameras(&mut app, 50.0);
            app.world_mut().resource_mut::<StopNow>().0 = true;
            app.update();
            assert_only_authored(&mut app);
        }
    }

    #[test]
    fn the_browser_hears_of_the_authored_cameras_after_stop() {
        let mut app = playing(true);
        script_changes_cameras(&mut app, 50.0);
        app.update();
        // What the browser holds, from every report in order.
        let mut heard: std::collections::BTreeMap<String, GameCameraMode> = Default::default();
        let mut active = None;
        app.world_mut().resource_mut::<StopNow>().0 = true;
        app.update();
        assert_only_authored(&mut app);
        for resync in std::mem::take(&mut app.world_mut().resource_mut::<PendingCommands>().component_resyncs) {
            match resync {
                ComponentResync::GameCamera { entity_id, data: Some(data) } => { heard.insert(entity_id, data.mode); }
                ComponentResync::GameCamera { entity_id, data: None } => { heard.remove(&entity_id); }
                ComponentResync::ActiveGameCamera { entity_id } => active = entity_id,
                other => panic!("unexpected {other:?}"),
            }
        }
        assert_eq!(heard.into_iter().collect::<Vec<_>>(), [("authored".to_string(), camera(1.0).mode)]);
        assert_eq!(active.as_deref(), Some("authored"));

        // Only once, and not for a scene that was never played.
        app.world_mut().resource_mut::<StopNow>().0 = false;
        app.update();
        assert!(app.world().resource::<PendingCommands>().component_resyncs.is_empty());
    }
}

#[cfg(test)]
mod player_view_tests {
    use super::*;
    use crate::core::camera::EditorCamera;
    use crate::core::game_components::{CharacterControllerData, GameComponentData, GameComponents};
    use crate::core::project_type::ProjectType;
    use bevy_rapier3d::prelude::{Collider, GravityScale, NoUserData, RapierPhysicsPlugin, RigidBody, Sensor};

    fn character() -> GameComponents {
        GameComponents { components: vec![GameComponentData::CharacterController(CharacterControllerData::default())] }
    }

    /// A game with an object, then two players, and the engine's camera.
    fn game() -> (App, Entity, Entity) {
        let mut app = App::new();
        app.init_resource::<GameView>()
            .add_plugins((MinimalPlugins, TransformPlugin))
            .add_systems(Update, (game_camera_system, follow_player_without_camera, update_orbital_angle).chain());
        app.insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(std::time::Duration::from_millis(16)));
        app.world_mut().spawn((GameComponents::default(), Transform::from_xyz(50.0, 0.0, 0.0)));
        let player = app.world_mut().spawn((character(), Transform::from_xyz(3.0, 1.0, -4.0))).id();
        app.world_mut().spawn((character(), Transform::from_xyz(-40.0, 0.0, 0.0)));
        let camera = app.world_mut().spawn((EditorCamera, Transform::from_xyz(5.0, 5.0, 5.0))).id();
        (app, player, camera)
    }

    fn view(app: &App, camera: Entity) -> Transform {
        *app.world().get::<Transform>(camera).unwrap()
    }

    fn run(app: &mut App, frames: u32) {
        for _ in 0..frames {
            app.update();
        }
    }

    #[test]
    fn the_view_follows_the_first_player_and_right_is_right() {
        let (mut app, player, camera) = game();
        run(&mut app, 2);
        let there = view(&app, camera);
        assert!((there.translation - Vec3::new(3.0, 7.0, 5.0)).length() < 0.01, "{}", there.translation);
        assert!(there.right().dot(Vec3::X) > 0.99, "the right key moves along +X");
        assert!(there.forward().dot(Vec3::NEG_Z) > 0.5, "the up key moves along -Z, away from the viewer");

        app.world_mut().get_mut::<Transform>(player).unwrap().translation.x = 13.0;
        run(&mut app, 2);
        assert!(view(&app, camera).translation.x < 12.0, "it follows smoothly");
        run(&mut app, 300);
        assert!((view(&app, camera).translation.x - 13.0).abs() < 0.05);
    }

    #[test]
    fn a_2d_game_and_a_game_without_a_player_keep_their_view() {
        let start = Transform::from_xyz(5.0, 5.0, 5.0);

        let (mut app, _, camera) = game();
        app.insert_resource(ProjectType::TwoD);
        run(&mut app, 5);
        assert_eq!(view(&app, camera), start);

        let (mut app, _, camera) = game();
        let world = app.world_mut();
        let players: Vec<Entity> = world.query_filtered::<Entity, With<GameComponents>>().iter(world).collect();
        for entity in players {
            world.despawn(entity);
        }
        run(&mut app, 5);
        assert_eq!(view(&app, camera), start);
    }

    /// Puts an active camera on an object of its own, or on `holder`.
    fn add_camera(app: &mut App, holder: Option<Entity>, mode: &str, target: Option<&str>) -> Entity {
        let world = app.world_mut();
        let holder = holder.unwrap_or_else(|| world.spawn(Transform::from_xyz(-3.0, 1.5, -3.0)).id());
        let camera = GameCameraData {
            mode: GameCameraMode::from_flat(mode, &serde_json::json!({ "lookAt": [0.0, 0.0, 0.0], "autoRotate": false })).unwrap(),
            target_entity: target.map(Into::into),
            ..default()
        };
        world.entity_mut(holder).insert((
            EntityId("holder".into()),
            camera,
            ActiveGameCamera,
            FirstPersonState::default(),
            OrbitalState::default(),
        ));
        holder
    }

    #[test]
    fn the_view_is_that_of_the_active_camera_in_every_mode() {
        for (mode, place, looks_at_player) in [
            ("thirdPersonFollow", Vec3::new(3.0, 3.0, 1.0), true),
            ("firstPerson", Vec3::new(3.0, 2.7, -4.0), false),
            ("sideScroller", Vec3::new(3.0, 1.0, 10.0), false),
            ("topDown", Vec3::new(3.0, 16.0, -4.0), true),
            ("fixed", Vec3::new(-3.0, 1.5, -3.0), false),
            ("orbital", Vec3::new(11.0, 5.0, -4.0), true),
        ] {
            let (mut app, player, camera) = game();
            app.world_mut().entity_mut(player).insert(EntityId("player".into()));
            let holder = add_camera(&mut app, None, mode, Some("player"));
            run(&mut app, 3);
            let there = view(&app, camera);
            assert!((there.translation - place).length() < 0.01, "{mode}: {} is not {place}", there.translation);
            if looks_at_player {
                let way = (Vec3::new(3.0, 1.0, -4.0) - there.translation).normalize();
                assert!(there.forward().dot(way) > 0.99, "{mode} looks at the player");
            }
            assert_eq!(view(&app, holder).translation, Vec3::new(-3.0, 1.5, -3.0), "{mode} leaves its object alone");
            if mode != "fixed" && mode != "orbital" {
                assert!(there.right().dot(Vec3::X) > 0.99, "{mode}: the right key goes right");
            }
        }
    }

    /// A third person camera 5.4 units behind the player, and a wall between the two.
    /// Returns the wall and the engine's camera.
    fn behind_a_wall(settings: serde_json::Value, body: impl Bundle) -> (App, Entity, Entity) {
        let (mut app, player, camera) = game();
        app.add_plugins(RapierPhysicsPlugin::<NoUserData>::default());
        app.finish();
        app.cleanup();
        // The player has a body of its own, and the ray starts in it.
        app.world_mut().entity_mut(player).insert((EntityId("player".into()), RigidBody::KinematicPositionBased, Collider::ball(0.5)));
        let wall = app.world_mut().spawn((Transform::from_xyz(3.0, 1.0, -1.0), Collider::cuboid(5.0, 5.0, 0.1), body)).id();
        let holder = add_camera(&mut app, None, "thirdPersonFollow", Some("player"));
        app.world_mut().get_mut::<GameCameraData>(holder).unwrap().mode =
            GameCameraMode::from_flat("thirdPersonFollow", &settings).unwrap();
        run(&mut app, 5);
        (app, wall, camera)
    }

    #[test]
    fn a_follow_camera_comes_in_front_of_a_wall_and_goes_back_when_the_way_is_free() {
        let free = Vec3::new(3.0, 3.0, 1.0);
        let player = Vec3::new(3.0, 1.0, -4.0);
        let default = serde_json::json!({});

        let (mut app, wall, camera) = behind_a_wall(default.clone(), RigidBody::Fixed);
        let there = view(&app, camera);
        assert!(there.translation.z < -1.1 && there.translation.z > -1.5, "in front of the wall: {}", there.translation);
        assert!(there.forward().dot((player - there.translation).normalize()) > 0.999, "it looks at the player");
        app.world_mut().despawn(wall);
        run(&mut app, 2);
        assert!(view(&app, camera).translation.z < 0.0, "it goes back smoothly");
        run(&mut app, 300);
        assert!(view(&app, camera).translation.distance(free) < 0.05);

        // Switched off, or no wall.
        for (app, _, camera) in [
            behind_a_wall(serde_json::json!({ "collisionAvoidance": false }), RigidBody::Fixed),
            behind_a_wall(default.clone(), (RigidBody::Fixed, Sensor)),
            behind_a_wall(default, (RigidBody::Dynamic, GravityScale(0.0))),
        ] {
            assert!(view(&app, camera).translation.distance(free) < 0.05, "{}", view(&app, camera).translation);
        }

        // Not nearer than the minimum.
        let (app, _, camera) = behind_a_wall(serde_json::json!({ "minDistance": 4.5 }), RigidBody::Fixed);
        assert!((view(&app, camera).translation.distance(player) - 4.5).abs() < 0.01);
    }

    #[test]
    fn a_follow_camera_stays_within_its_maximum() {
        let follow = |settings: serde_json::Value| {
            let (mut app, player, camera) = game();
            let holder = add_camera(&mut app, None, "thirdPersonFollow", None);
            app.world_mut().get_mut::<GameCameraData>(holder).unwrap().mode =
                GameCameraMode::from_flat("thirdPersonFollow", &settings).unwrap();
            run(&mut app, 3);
            let still = view(&app, camera).translation.distance(view(&app, player).translation);
            app.world_mut().get_mut::<Transform>(player).unwrap().translation.x += 100.0;
            run(&mut app, 2);
            (still, view(&app, camera).translation.distance(view(&app, player).translation))
        };
        let is = |(still, away): (f32, f32), expected: (f32, f32)| {
            assert!((still - expected.0).abs() < 0.05 && (away - expected.1).abs() < 0.05, "{still}, {away} is not {expected:?}");
        };
        is(follow(serde_json::json!({ "maxDistance": 3.0 })), (3.0, 3.0));
        is(follow(serde_json::json!({})), (29.0_f32.sqrt(), 10.0));
        // A distance beyond the default maximum, as the inspector sets it.
        is(follow(serde_json::json!({ "offset": [0.0, 0.0, 20.0] })), (20.0, 20.0));
    }

    #[test]
    fn a_first_person_camera_has_its_field_of_view_until_the_game_ends() {
        let (mut app, _, camera) = game();
        app.init_resource::<EngineMode>().add_systems(PostUpdate, give_back_editor_view);
        app.insert_resource(EngineMode::Play);
        app.world_mut().entity_mut(camera).insert(Projection::from(PerspectiveProjection { fov: 0.5, ..default() }));
        let degrees = |app: &App| match app.world().get::<Projection>(camera).unwrap() {
            Projection::Perspective(lens) => lens.fov.to_degrees(),
            _ => unreachable!(),
        };
        let own = 0.5_f32.to_degrees();
        let holder = add_camera(&mut app, None, "firstPerson", None);
        run(&mut app, 2);
        assert!((degrees(&app) - 75.0).abs() < 0.01);

        // Another mode, and the view without a camera, have the author's own.
        app.world_mut().get_mut::<GameCameraData>(holder).unwrap().mode =
            GameCameraMode::from_flat("topDown", &serde_json::json!({})).unwrap();
        run(&mut app, 1);
        assert!((degrees(&app) - own).abs() < 0.01);
        app.world_mut().get_mut::<GameCameraData>(holder).unwrap().mode =
            GameCameraMode::from_flat("firstPerson", &serde_json::json!({ "fov": 100.0 })).unwrap();
        run(&mut app, 1);
        assert!((degrees(&app) - 100.0).abs() < 0.01);
        app.world_mut().entity_mut(holder).remove::<ActiveGameCamera>();
        run(&mut app, 1);
        assert!((degrees(&app) - own).abs() < 0.01);

        app.world_mut().entity_mut(holder).insert(ActiveGameCamera);
        run(&mut app, 1);
        app.insert_resource(EngineMode::Edit);
        run(&mut app, 1);
        assert!((degrees(&app) - own).abs() < 0.01, "Stop gives it back");
    }

    #[test]
    fn a_camera_without_a_target_shows_the_player() {
        for on_player in [false, true] {
            for target in [None, Some("")] {
                let (mut app, player, camera) = game();
                add_camera(&mut app, on_player.then_some(player), "thirdPersonFollow", target);
                run(&mut app, 3);
                assert!((view(&app, camera).translation - Vec3::new(3.0, 3.0, 1.0)).length() < 0.01);
                assert_eq!(view(&app, player).translation, Vec3::new(3.0, 1.0, -4.0), "the camera does not move the player");
            }
        }
    }

    #[test]
    fn the_view_goes_to_another_camera_at_once_and_stays_when_the_target_is_gone() {
        let (mut app, player, camera) = game();
        app.world_mut().entity_mut(player).insert(EntityId("player".into()));
        let first = add_camera(&mut app, None, "thirdPersonFollow", Some("player"));
        run(&mut app, 3);
        app.world_mut().entity_mut(first).remove::<ActiveGameCamera>();
        add_camera(&mut app, None, "topDown", Some("player"));
        run(&mut app, 2);
        let above = view(&app, camera);
        assert!((above.translation - Vec3::new(3.0, 16.0, -4.0)).length() < 0.01, "{}", above.translation);

        app.world_mut().despawn(player);
        run(&mut app, 3);
        assert_eq!(view(&app, camera), above);
    }

    #[test]
    fn a_shake_ends_where_it_began() {
        let (mut app, _, camera) = game();
        let holder = add_camera(&mut app, None, "fixed", None);
        run(&mut app, 3);
        let still = view(&app, camera);
        let mut data = app.world_mut().get_mut::<GameCameraData>(holder).unwrap();
        (data.shake_intensity, data.shake_duration, data.shake_timer) = (0.5, 0.3, 0.3);
        run(&mut app, 4);
        assert_ne!(view(&app, camera), still);
        run(&mut app, 30);
        assert_eq!(view(&app, camera), still);
    }

    #[test]
    fn the_default_follow_camera_looks_along_the_way_the_player_walks() {
        let GameCameraMode::ThirdPersonFollow { offset, damping, min_distance, .. } = GameCameraData::default().mode else {
            panic!("the default mode follows");
        };
        let mut camera = Transform::default();
        update_third_person(&mut camera, &Transform::default(), offset, damping, min_distance, true, 1.0);
        assert!(camera.right().dot(Vec3::X) > 0.99);
    }
}
