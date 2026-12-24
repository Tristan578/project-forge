//! 2D sprite rendering and animation components.

use bevy::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// Resource holding the runtime sorting layer configuration.
/// Populated via the `set_sorting_layers` command.
/// Layers are ordered from index 0 (back) to N-1 (front).
#[derive(Resource, Default, Clone)]
pub struct SortingLayerConfig {
    pub layers: Vec<String>,
}

/// Sprite data component for 2D entities.
#[derive(Component, Clone, Debug, Serialize, Deserialize)]
pub struct SpriteData {
    /// Asset ID of the texture to render
    pub texture_asset_id: Option<String>,
    /// Color tint to apply to the sprite (RGBA, 0-1 range)
    #[serde(deserialize_with = "super::finite::color_or_one")]
    pub color_tint: [f32; 4],
    /// Flip sprite horizontally
    pub flip_x: bool,
    /// Flip sprite vertically
    pub flip_y: bool,
    /// Custom size in world units (None = use texture dimensions)
    #[serde(default, deserialize_with = "super::finite::size_or_none")]
    pub custom_size: Option<[f32; 2]>,
    /// Sorting layer name for draw order
    pub sorting_layer: String,
    /// Order within the sorting layer (higher = drawn on top)
    pub sorting_order: i32,
    /// Anchor point of the sprite
    pub anchor: SpriteAnchor,
}

/// Anchor point for sprite rendering.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub enum SpriteAnchor {
    Center,
    TopLeft,
    TopCenter,
    TopRight,
    MiddleLeft,
    MiddleRight,
    BottomLeft,
    BottomCenter,
    BottomRight,
}

impl Default for SpriteData {
    fn default() -> Self {
        Self {
            texture_asset_id: None,
            color_tint: [1.0, 1.0, 1.0, 1.0],
            flip_x: false,
            flip_y: false,
            custom_size: None,
            sorting_layer: "Default".to_string(),
            sorting_order: 0,
            anchor: SpriteAnchor::Center,
        }
    }
}

/// Marker component indicating sprite rendering is enabled.
#[derive(Component)]
pub struct SpriteEnabled;

/// Calculate Z-position from sorting layer and order.
/// Used to convert 2D layering into 3D Z depth for rendering.
///
/// If `config` is provided and non-empty, the layer index in that list is used
/// (each layer spans 100 Z units). Falls back to hardcoded layers otherwise.
pub fn z_from_sorting(data: &SpriteData) -> f32 {
    z_from_sorting_with_config(data, None)
}

/// Calculate Z-position with an optional runtime SortingLayerConfig.
pub fn z_from_sorting_with_config(data: &SpriteData, config: Option<&SortingLayerConfig>) -> f32 {
    let layer_base = if let Some(cfg) = config {
        if !cfg.layers.is_empty() {
            // Look up in the configured layers list
            if let Some(idx) = cfg.layers.iter().position(|l| l == &data.sorting_layer) {
                idx as f32 * 100.0
            } else {
                // Unknown layer: place after all configured layers
                cfg.layers.len() as f32 * 100.0
            }
        } else {
            z_layer_base_hardcoded(&data.sorting_layer)
        }
    } else {
        z_layer_base_hardcoded(&data.sorting_layer)
    };
    layer_base + (data.sorting_order as f32 * 0.01)
}

/// Hardcoded fallback layer Z bases.
fn z_layer_base_hardcoded(layer: &str) -> f32 {
    match layer {
        "Background" => 0.0,
        "Default" => 100.0,
        "Foreground" => 200.0,
        "UI" => 300.0,
        _ => 100.0,
    }
}

// ========== Sprite Sheet & Animation ==========

/// How a sprite sheet is sliced into frames.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SliceMode {
    /// Grid-based slicing: uniform rows/columns.
    Grid {
        columns: u32,
        rows: u32,
        #[serde(deserialize_with = "super::finite::pair_or_zero")]
        tile_size: [f32; 2],
        #[serde(deserialize_with = "super::finite::pair_or_zero")]
        padding: [f32; 2],
        #[serde(deserialize_with = "super::finite::pair_or_zero")]
        offset: [f32; 2],
    },
    /// Manual region-based slicing.
    Manual {
        regions: Vec<FrameRect>,
    },
}

/// A rectangular region within a sprite sheet.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct FrameRect {
    pub index: usize,
    #[serde(deserialize_with = "super::finite::or_zero")]
    pub x: f32,
    #[serde(deserialize_with = "super::finite::or_zero")]
    pub y: f32,
    #[serde(deserialize_with = "super::finite::or_zero")]
    pub width: f32,
    #[serde(deserialize_with = "super::finite::or_zero")]
    pub height: f32,
}

/// Sprite sheet data: describes how a texture is divided into animation frames.
#[derive(Component, Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SpriteSheetData {
    /// Asset ID of the sprite sheet texture.
    pub asset_id: String,
    /// How the sheet is sliced.
    pub slice_mode: SliceMode,
    /// Computed frame rectangles (populated from slice_mode).
    pub frames: Vec<FrameRect>,
    /// Named animation clips defined on this sheet.
    pub clips: HashMap<String, SpriteAnimClip>,
}

/// Frame duration mode for an animation clip.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum FrameDuration {
    /// All frames share the same duration (in seconds).
    Uniform {
        #[serde(deserialize_with = "super::finite::frame_seconds")]
        duration: f32,
    },
    /// Each frame has its own duration (in seconds).
    PerFrame {
        #[serde(deserialize_with = "super::finite::frame_seconds_list")]
        durations: Vec<f32>,
    },
}

/// A named animation clip within a sprite sheet.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SpriteAnimClip {
    /// Clip name.
    pub name: String,
    /// Frame indices into the sprite sheet's frame list.
    pub frames: Vec<usize>,
    /// Duration of each frame.
    pub frame_durations: FrameDuration,
    /// Whether the clip loops.
    pub looping: bool,
    /// Whether the clip ping-pongs (plays forward then backward).
    pub ping_pong: bool,
}

/// Sprite animator component: what the creator set up for an entity's animation.
///
/// Playback never writes here. The frame on screen lives in
/// [`SpriteAnimationPlayback`], so a scene saved while a clip is previewing holds
/// the authored values, and loading it and saving it again gives the same file.
#[derive(Component, Clone, Debug, PartialEq, Serialize, Deserialize)]
#[require(SpriteAnimationPlayback)]
pub struct SpriteAnimatorData {
    /// The entity_id (or asset_id) of the sprite sheet this animator references.
    pub sprite_sheet_id: String,
    /// Clip to play (None = none).
    pub current_clip: Option<String>,
    /// Position in the clip's frame list to start from.
    pub frame_index: usize,
    /// Whether the clip plays.
    pub playing: bool,
    /// Playback speed multiplier (1.0 = normal).
    #[serde(deserialize_with = "super::finite::or_one")]
    pub speed: f32,
}

impl Default for SpriteAnimatorData {
    fn default() -> Self {
        Self {
            sprite_sheet_id: String::new(),
            current_clip: None,
            frame_index: 0,
            playing: false,
            speed: 1.0,
        }
    }
}

/// Where an animator's playback is now. Runtime only: never saved, and started
/// again from [`SpriteAnimatorData`] whenever that changes.
#[derive(Component, Clone, Debug, Default)]
pub struct SpriteAnimationPlayback {
    /// Clip being played. A state machine can change it.
    pub clip: Option<String>,
    /// Current position in the clip's frame list.
    pub frame: usize,
    pub playing: bool,
    /// Time since the last frame change, in seconds.
    pub elapsed: f32,
    /// Direction for ping-pong: true = forward, false = backward.
    pub forward: bool,
    /// The settings this playback was started from.
    pub started_from: Option<SpriteAnimatorData>,
}

// ========== Animation State Machine ==========

/// A parameter value for the state machine.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum AnimParam {
    Bool { value: bool },
    Float {
        #[serde(deserialize_with = "super::finite::or_zero")]
        value: f32,
    },
    Trigger { value: bool },
}

/// Comparison operator for float conditions.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum FloatOp {
    Greater,
    Less,
    Equal,
}

/// Condition for a state transition.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum TransitionCondition {
    /// Always transitions (after clip finishes or immediately).
    Always,
    /// Transitions when a bool parameter matches.
    ParamBool { name: String, value: bool },
    /// Transitions when a float parameter satisfies a comparison.
    ParamFloat {
        name: String,
        op: FloatOp,
        #[serde(deserialize_with = "super::finite::or_zero")]
        threshold: f32,
    },
    /// Transitions when a trigger parameter is set (auto-resets).
    ParamTrigger { name: String },
}

/// A transition between two states in the animation state machine.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct StateTransition {
    pub from_state: String,
    pub to_state: String,
    pub condition: TransitionCondition,
    /// Transition blend duration in seconds (0 = instant).
    #[serde(deserialize_with = "super::finite::or_zero")]
    pub duration: f32,
}

/// Animation state machine component: the states, transitions and starting values
/// the creator set up. Running it changes [`AnimationStateMachineRuntime`] only.
#[derive(Component, Clone, Debug, PartialEq, Serialize, Deserialize)]
#[require(AnimationStateMachineRuntime)]
pub struct AnimationStateMachineData {
    /// Map of state name -> clip name.
    pub states: HashMap<String, String>,
    /// Transitions between states.
    pub transitions: Vec<StateTransition>,
    /// State the machine starts in.
    pub current_state: String,
    /// Named parameters that drive transitions.
    pub parameters: HashMap<String, AnimParam>,
}

impl Default for AnimationStateMachineData {
    fn default() -> Self {
        Self {
            states: HashMap::new(),
            transitions: Vec::new(),
            current_state: String::new(),
            parameters: HashMap::new(),
        }
    }
}

/// Where a state machine is now. Runtime only, like [`SpriteAnimationPlayback`].
#[derive(Component, Clone, Debug, Default)]
pub struct AnimationStateMachineRuntime {
    pub state: String,
    pub parameters: HashMap<String, AnimParam>,
}
