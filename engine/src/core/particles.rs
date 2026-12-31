//! Particle system data types and presets.
//!
//! This module contains pure data types for particle effects. The types are
//! platform-agnostic and always compiled on both WebGL2 and WebGPU builds.
//! The bevy_hanabi integration (creating actual GPU particles) is WebGPU-only
//! and lives in the bridge layer.

use super::entity_id::find_entity;
use super::history::{HistoryStack, UndoableAction};
use super::partial_change::PartialChange;
use super::pending::{ParticleCommand, ParticlePlayback, ParticleRemoval, ParticleToggle, ParticleUpdate, PendingCommands};
use bevy::prelude::*;
use serde::{Deserialize, Serialize};

/// Blend mode for particle rendering.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ParticleBlendMode {
    Additive,
    AlphaBlend,
    Premultiply,
}

impl Default for ParticleBlendMode {
    fn default() -> Self {
        Self::AlphaBlend
    }
}

/// Emission shape (where particles spawn).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum EmissionShape {
    Point,
    Sphere { radius: f32 },
    Cone { radius: f32, height: f32 },
    Box { half_extents: [f32; 3] },
    Circle { radius: f32 },
}

impl Default for EmissionShape {
    fn default() -> Self {
        Self::Point
    }
}

/// Spawner mode: how particles are emitted over time.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum SpawnerMode {
    /// Continuous emission at a steady rate (particles per second).
    Continuous { rate: f32 },
    /// Emit a fixed count all at once, then stop.
    Burst { count: u32 },
    /// Emit a fixed count once on spawn, never again.
    Once { count: u32 },
}

impl Default for SpawnerMode {
    fn default() -> Self {
        Self::Continuous { rate: 50.0 }
    }
}

/// Orientation mode for billboard/velocity-aligned particles.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ParticleOrientation {
    Billboard,
    VelocityAligned,
    Fixed,
}

impl Default for ParticleOrientation {
    fn default() -> Self {
        Self::Billboard
    }
}

/// Named preset identifier.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ParticlePreset {
    Fire,
    Smoke,
    Sparks,
    Rain,
    Snow,
    Explosion,
    MagicSparkle,
    Dust,
    Trail,
    Custom,
}

impl Default for ParticlePreset {
    fn default() -> Self {
        Self::Custom
    }
}

impl ParticlePreset {
    pub fn from_str(s: &str) -> Option<Self> {
        match s {
            "fire" => Some(Self::Fire),
            "smoke" => Some(Self::Smoke),
            "sparks" => Some(Self::Sparks),
            "rain" => Some(Self::Rain),
            "snow" => Some(Self::Snow),
            "explosion" => Some(Self::Explosion),
            "magic_sparkle" => Some(Self::MagicSparkle),
            "dust" => Some(Self::Dust),
            "trail" => Some(Self::Trail),
            "custom" => Some(Self::Custom),
            _ => None,
        }
    }

    pub fn display_name(&self) -> &'static str {
        match self {
            Self::Fire => "Fire",
            Self::Smoke => "Smoke",
            Self::Sparks => "Sparks",
            Self::Rain => "Rain",
            Self::Snow => "Snow",
            Self::Explosion => "Explosion",
            Self::MagicSparkle => "Magic Sparkle",
            Self::Dust => "Dust",
            Self::Trail => "Trail",
            Self::Custom => "Custom",
        }
    }
}

/// A color gradient stop (position 0.0-1.0, RGBA color).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GradientStop {
    pub position: f32,
    pub color: [f32; 4],
}

/// A size keyframe (position 0.0-1.0, size value).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SizeKeyframe {
    pub position: f32,
    pub size: f32,
}

/// Particle effect configuration component.
/// Serializable, bridge-friendly representation of a particle system.
/// Always compiled on both WebGL2 and WebGPU.
#[derive(Component, Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParticleData {
    /// Which preset this was derived from (Custom if hand-edited).
    pub preset: ParticlePreset,

    // -- Spawner --
    pub spawner_mode: SpawnerMode,
    pub max_particles: u32,

    // -- Lifetime --
    pub lifetime_min: f32,
    pub lifetime_max: f32,

    // -- Emission shape --
    pub emission_shape: EmissionShape,

    // -- Initial velocity --
    pub velocity_min: [f32; 3],
    pub velocity_max: [f32; 3],

    // -- Acceleration (gravity, wind) --
    pub acceleration: [f32; 3],

    // -- Drag --
    pub linear_drag: f32,

    // -- Size over lifetime --
    pub size_start: f32,
    pub size_end: f32,
    pub size_keyframes: Vec<SizeKeyframe>,

    // -- Color over lifetime --
    pub color_gradient: Vec<GradientStop>,

    // -- Rendering --
    pub blend_mode: ParticleBlendMode,
    pub orientation: ParticleOrientation,

    // -- Misc --
    pub world_space: bool,
}

impl Default for ParticleData {
    fn default() -> Self {
        Self {
            preset: ParticlePreset::Custom,
            spawner_mode: SpawnerMode::Continuous { rate: 50.0 },
            max_particles: 1000,
            lifetime_min: 1.0,
            lifetime_max: 2.0,
            emission_shape: EmissionShape::Point,
            velocity_min: [0.0, 1.0, 0.0],
            velocity_max: [0.0, 2.0, 0.0],
            acceleration: [0.0, 0.0, 0.0],
            linear_drag: 0.0,
            size_start: 0.1,
            size_end: 0.0,
            size_keyframes: vec![],
            color_gradient: vec![
                GradientStop {
                    position: 0.0,
                    color: [1.0, 1.0, 1.0, 1.0],
                },
                GradientStop {
                    position: 1.0,
                    color: [1.0, 1.0, 1.0, 0.0],
                },
            ],
            blend_mode: ParticleBlendMode::AlphaBlend,
            orientation: ParticleOrientation::Billboard,
            world_space: true,
        }
    }
}

/// One change to the effect of an object. A preset and single values go through the same
/// queue, because their order matters: "fire, but with 500 particles".
#[derive(Debug, Clone)]
pub enum ParticleChange {
    Preset(ParticlePreset),
    Fields(PartialChange),
}

/// More would not make an effect better, and the count is allocated on the graphics card.
pub const MAX_PARTICLES: u32 = 50_000;

impl ParticleChange {
    /// The effect afterwards. An object without one starts from the default effect.
    pub fn apply_to(&self, current: Option<&ParticleData>) -> Result<ParticleData, String> {
        match self {
            Self::Preset(preset) => Ok(ParticleData::from_preset(preset)),
            Self::Fields(change) => {
                let default = ParticleData::default();
                let mut data = change.apply_to(current.unwrap_or(&default), &default)?;
                data.max_particles = data.max_particles.min(MAX_PARTICLES);
                Ok(data)
            }
        }
    }
}

/// Marker component: entity should emit particles.
/// Separate from ParticleData to allow toggling on/off without losing config.
#[derive(Component, Debug, Clone)]
pub struct ParticleEnabled;

/// Burst count used when `burst_particle` arrives without one. Matches the
/// count the particle inspector's Burst button sends
/// (`web/src/components/editor/ParticleInspector.tsx`), so an unnumbered burst
/// from the chat surface behaves like the button.
const DEFAULT_BURST_COUNT: u32 = 100;

/// Set, play, stop and remove effects in the order in which it was sent, so that the last
/// one counts (#10832). Returns what to tell the browser, in the same order: the effect, and
/// whether it plays.
///
/// Playing is the `ParticleEnabled` marker plus, for a burst, a one-shot `SpawnerMode`.
pub fn apply_particle_commands(world: &mut World) -> Vec<(String, Option<ParticleData>, bool)> {
    let pending = &mut *world.resource_mut::<PendingCommands>();
    let queued = std::mem::take(&mut pending.particle_commands);
    let mut applied = Vec::new();
    for command in queued {
        let (ParticleCommand::Update(ParticleUpdate { entity_id, .. })
        | ParticleCommand::Toggle(ParticleToggle { entity_id, .. })
        | ParticleCommand::Playback(ParticlePlayback { entity_id, .. })
        | ParticleCommand::Remove(ParticleRemoval { entity_id })) = &command;
        let Some(entity) = find_entity(world, entity_id) else { continue };
        let mut object = world.entity_mut(entity);
        let old_particle = object.get::<ParticleData>().cloned();
        let played = object.contains::<ParticleEnabled>();
        // An object can be asked to play before it has an effect, and gets the default one.
        let current = || old_particle.clone().unwrap_or_default();

        let (new_particle, plays) = match &command {
            ParticleCommand::Update(update) => match update.change.apply_to(old_particle.as_ref()) {
                // A preset and a new effect play; a change of values leaves a stopped one stopped.
                Ok(data) => (Some(data), played || old_particle.is_none() || matches!(update.change, ParticleChange::Preset(_))),
                // The command checked the types already.
                Err(error) => {
                    tracing::warn!("set_particle was not applied to {entity_id}: {error}");
                    continue;
                }
            },
            ParticleCommand::Toggle(ParticleToggle { enabled: true, .. }) => (Some(current()), true),
            ParticleCommand::Toggle(_) => (old_particle.clone(), false),
            ParticleCommand::Playback(playback) => match playback.action.as_str() {
                "play" => (Some(current()), true),
                "stop" => (old_particle.clone(), false),
                "burst" => {
                    let spawner_mode = SpawnerMode::Burst { count: playback.burst_count.unwrap_or(DEFAULT_BURST_COUNT) };
                    (Some(ParticleData { spawner_mode, ..current() }), true)
                }
                other => {
                    tracing::warn!("Unknown particle playback action: {}", other);
                    continue;
                }
            },
            ParticleCommand::Remove(_) => (None, false),
        };

        // Writing the effect starts it anew, which is only right for a change and a burst.
        let starts = match &command {
            ParticleCommand::Update(_) => true,
            ParticleCommand::Playback(playback) => playback.action == "burst",
            _ => false,
        };
        match &new_particle {
            Some(data) if starts || old_particle.is_none() => { object.insert(data.clone()); }
            Some(_) => {}
            None => { object.remove::<ParticleData>(); }
        }
        if plays {
            object.insert(ParticleEnabled);
        } else {
            object.remove::<ParticleEnabled>();
        }
        let authored = matches!(command, ParticleCommand::Update(_) | ParticleCommand::Remove(_));
        if authored {
            world.resource_mut::<HistoryStack>().push(UndoableAction::ParticleChange {
                entity_id: entity_id.clone(),
                old_particle,
                new_particle: new_particle.clone(),
                old_enabled: played,
                new_enabled: plays,
            });
        }
        applied.push((entity_id.clone(), new_particle, plays));
    }
    applied
}

// ============================================================================
// Preset Factory Functions
// ============================================================================

impl ParticleData {
    /// Fire preset: warm colors, updraft, additive blend.
    pub fn fire() -> Self {
        Self {
            preset: ParticlePreset::Fire,
            spawner_mode: SpawnerMode::Continuous { rate: 80.0 },
            max_particles: 2000,
            lifetime_min: 0.3,
            lifetime_max: 1.2,
            emission_shape: EmissionShape::Circle { radius: 0.2 },
            velocity_min: [-0.3, 1.5, -0.3],
            velocity_max: [0.3, 3.0, 0.3],
            acceleration: [0.0, 1.0, 0.0], // slight updraft
            linear_drag: 0.5,
            size_start: 0.15,
            size_end: 0.0,
            size_keyframes: vec![],
            color_gradient: vec![
                GradientStop {
                    position: 0.0,
                    color: [1.0, 0.9, 0.2, 1.0],
                }, // bright yellow
                GradientStop {
                    position: 0.3,
                    color: [1.0, 0.4, 0.05, 1.0],
                }, // orange
                GradientStop {
                    position: 0.7,
                    color: [0.8, 0.1, 0.0, 0.8],
                }, // dark red
                GradientStop {
                    position: 1.0,
                    color: [0.1, 0.1, 0.1, 0.0],
                }, // black, transparent
            ],
            blend_mode: ParticleBlendMode::Additive,
            orientation: ParticleOrientation::Billboard,
            world_space: true,
        }
    }

    /// Smoke preset: gray wisps, grows larger over time.
    pub fn smoke() -> Self {
        Self {
            preset: ParticlePreset::Smoke,
            spawner_mode: SpawnerMode::Continuous { rate: 30.0 },
            max_particles: 1500,
            lifetime_min: 2.0,
            lifetime_max: 4.0,
            emission_shape: EmissionShape::Circle { radius: 0.3 },
            velocity_min: [-0.2, 0.5, -0.2],
            velocity_max: [0.2, 1.5, 0.2],
            acceleration: [0.0, 0.3, 0.0],
            linear_drag: 1.0,
            size_start: 0.1,
            size_end: 0.5,
            size_keyframes: vec![],
            color_gradient: vec![
                GradientStop {
                    position: 0.0,
                    color: [0.5, 0.5, 0.5, 0.6],
                },
                GradientStop {
                    position: 0.5,
                    color: [0.4, 0.4, 0.4, 0.3],
                },
                GradientStop {
                    position: 1.0,
                    color: [0.3, 0.3, 0.3, 0.0],
                },
            ],
            blend_mode: ParticleBlendMode::AlphaBlend,
            orientation: ParticleOrientation::Billboard,
            world_space: true,
        }
    }

    /// Sparks preset: fast, short-lived, gravity affected.
    pub fn sparks() -> Self {
        Self {
            preset: ParticlePreset::Sparks,
            spawner_mode: SpawnerMode::Burst { count: 50 },
            max_particles: 500,
            lifetime_min: 0.2,
            lifetime_max: 0.8,
            emission_shape: EmissionShape::Point,
            velocity_min: [-3.0, 1.0, -3.0],
            velocity_max: [3.0, 5.0, 3.0],
            acceleration: [0.0, -9.8, 0.0], // gravity
            linear_drag: 0.2,
            size_start: 0.03,
            size_end: 0.01,
            size_keyframes: vec![],
            color_gradient: vec![
                GradientStop {
                    position: 0.0,
                    color: [1.0, 0.95, 0.5, 1.0],
                }, // bright yellow-white
                GradientStop {
                    position: 0.5,
                    color: [1.0, 0.6, 0.1, 1.0],
                }, // orange
                GradientStop {
                    position: 1.0,
                    color: [0.8, 0.2, 0.0, 0.0],
                }, // red, fade
            ],
            blend_mode: ParticleBlendMode::Additive,
            orientation: ParticleOrientation::VelocityAligned,
            world_space: true,
        }
    }

    /// Rain preset: fast downward streaks, large volume.
    pub fn rain() -> Self {
        Self {
            preset: ParticlePreset::Rain,
            spawner_mode: SpawnerMode::Continuous { rate: 500.0 },
            max_particles: 30000,
            lifetime_min: 0.5,
            lifetime_max: 1.5,
            emission_shape: EmissionShape::Box {
                half_extents: [10.0, 0.0, 10.0],
            },
            velocity_min: [-0.5, -15.0, -0.5],
            velocity_max: [0.5, -10.0, 0.5],
            acceleration: [0.0, -2.0, 0.0],
            linear_drag: 0.0,
            size_start: 0.02,
            size_end: 0.02,
            size_keyframes: vec![],
            color_gradient: vec![
                GradientStop {
                    position: 0.0,
                    color: [0.7, 0.8, 0.9, 0.6],
                },
                GradientStop {
                    position: 1.0,
                    color: [0.5, 0.6, 0.8, 0.2],
                },
            ],
            blend_mode: ParticleBlendMode::AlphaBlend,
            orientation: ParticleOrientation::VelocityAligned,
            world_space: true,
        }
    }

    /// Snow preset: gentle falling, slow, drifting motion.
    pub fn snow() -> Self {
        Self {
            preset: ParticlePreset::Snow,
            spawner_mode: SpawnerMode::Continuous { rate: 100.0 },
            max_particles: 10000,
            lifetime_min: 3.0,
            lifetime_max: 6.0,
            emission_shape: EmissionShape::Box {
                half_extents: [10.0, 0.0, 10.0],
            },
            velocity_min: [-0.5, -1.5, -0.5],
            velocity_max: [0.5, -0.5, 0.5],
            acceleration: [0.0, -0.2, 0.0],
            linear_drag: 2.0,
            size_start: 0.04,
            size_end: 0.04,
            size_keyframes: vec![],
            color_gradient: vec![
                GradientStop {
                    position: 0.0,
                    color: [1.0, 1.0, 1.0, 0.9],
                },
                GradientStop {
                    position: 0.8,
                    color: [0.95, 0.95, 1.0, 0.7],
                },
                GradientStop {
                    position: 1.0,
                    color: [0.9, 0.9, 1.0, 0.0],
                },
            ],
            blend_mode: ParticleBlendMode::AlphaBlend,
            orientation: ParticleOrientation::Billboard,
            world_space: true,
        }
    }

    /// Explosion preset: one-shot burst, rapid expansion, size ramp.
    pub fn explosion() -> Self {
        Self {
            preset: ParticlePreset::Explosion,
            spawner_mode: SpawnerMode::Once { count: 200 },
            max_particles: 500,
            lifetime_min: 0.3,
            lifetime_max: 1.5,
            emission_shape: EmissionShape::Point,
            velocity_min: [-5.0, -5.0, -5.0],
            velocity_max: [5.0, 8.0, 5.0],
            acceleration: [0.0, -4.0, 0.0],
            linear_drag: 1.5,
            size_start: 0.2,
            size_end: 0.0,
            size_keyframes: vec![
                SizeKeyframe {
                    position: 0.0,
                    size: 0.05,
                },
                SizeKeyframe {
                    position: 0.1,
                    size: 0.25,
                },
                SizeKeyframe {
                    position: 1.0,
                    size: 0.0,
                },
            ],
            color_gradient: vec![
                GradientStop {
                    position: 0.0,
                    color: [1.0, 1.0, 0.8, 1.0],
                }, // white-hot
                GradientStop {
                    position: 0.15,
                    color: [1.0, 0.6, 0.1, 1.0],
                }, // orange
                GradientStop {
                    position: 0.5,
                    color: [0.6, 0.2, 0.0, 0.8],
                }, // dark orange
                GradientStop {
                    position: 1.0,
                    color: [0.2, 0.2, 0.2, 0.0],
                }, // gray smoke
            ],
            blend_mode: ParticleBlendMode::Additive,
            orientation: ParticleOrientation::Billboard,
            world_space: true,
        }
    }

    /// Magic sparkle preset: ethereal glowing particles, pulsing size.
    pub fn magic_sparkle() -> Self {
        Self {
            preset: ParticlePreset::MagicSparkle,
            spawner_mode: SpawnerMode::Continuous { rate: 40.0 },
            max_particles: 1000,
            lifetime_min: 0.8,
            lifetime_max: 2.0,
            emission_shape: EmissionShape::Sphere { radius: 0.5 },
            velocity_min: [-1.0, -1.0, -1.0],
            velocity_max: [1.0, 1.0, 1.0],
            acceleration: [0.0, 0.5, 0.0],
            linear_drag: 0.5,
            size_start: 0.06,
            size_end: 0.0,
            size_keyframes: vec![
                SizeKeyframe {
                    position: 0.0,
                    size: 0.02,
                },
                SizeKeyframe {
                    position: 0.3,
                    size: 0.08,
                },
                SizeKeyframe {
                    position: 0.6,
                    size: 0.04,
                },
                SizeKeyframe {
                    position: 1.0,
                    size: 0.0,
                },
            ],
            color_gradient: vec![
                GradientStop {
                    position: 0.0,
                    color: [0.6, 0.2, 1.0, 1.0],
                }, // purple
                GradientStop {
                    position: 0.5,
                    color: [0.2, 0.8, 1.0, 0.8],
                }, // cyan
                GradientStop {
                    position: 1.0,
                    color: [0.8, 0.4, 1.0, 0.0],
                }, // purple-pink, fade
            ],
            blend_mode: ParticleBlendMode::Additive,
            orientation: ParticleOrientation::Billboard,
            world_space: false,
        }
    }

    /// Dust preset: slow-drifting ambient particles.
    pub fn dust() -> Self {
        Self {
            preset: ParticlePreset::Dust,
            spawner_mode: SpawnerMode::Continuous { rate: 15.0 },
            max_particles: 500,
            lifetime_min: 2.0,
            lifetime_max: 5.0,
            emission_shape: EmissionShape::Box {
                half_extents: [1.0, 0.0, 1.0],
            },
            velocity_min: [-0.3, 0.0, -0.3],
            velocity_max: [0.3, 0.3, 0.3],
            acceleration: [0.0, 0.05, 0.0],
            linear_drag: 1.5,
            size_start: 0.03,
            size_end: 0.05,
            size_keyframes: vec![],
            color_gradient: vec![
                GradientStop {
                    position: 0.0,
                    color: [0.6, 0.5, 0.3, 0.0],
                },
                GradientStop {
                    position: 0.2,
                    color: [0.6, 0.5, 0.3, 0.4],
                },
                GradientStop {
                    position: 0.8,
                    color: [0.5, 0.4, 0.25, 0.2],
                },
                GradientStop {
                    position: 1.0,
                    color: [0.4, 0.35, 0.2, 0.0],
                },
            ],
            blend_mode: ParticleBlendMode::AlphaBlend,
            orientation: ParticleOrientation::Billboard,
            world_space: true,
        }
    }

    /// Trail preset: leave particles at current position (local space).
    pub fn trail() -> Self {
        Self {
            preset: ParticlePreset::Trail,
            spawner_mode: SpawnerMode::Continuous { rate: 60.0 },
            max_particles: 2000,
            lifetime_min: 0.3,
            lifetime_max: 1.0,
            emission_shape: EmissionShape::Point,
            velocity_min: [0.0, 0.0, 0.0],
            velocity_max: [0.0, 0.0, 0.0],
            acceleration: [0.0, 0.0, 0.0],
            linear_drag: 0.0,
            size_start: 0.08,
            size_end: 0.0,
            size_keyframes: vec![],
            color_gradient: vec![
                GradientStop {
                    position: 0.0,
                    color: [1.0, 1.0, 1.0, 1.0],
                },
                GradientStop {
                    position: 0.5,
                    color: [0.8, 0.9, 1.0, 0.5],
                },
                GradientStop {
                    position: 1.0,
                    color: [0.5, 0.7, 1.0, 0.0],
                },
            ],
            blend_mode: ParticleBlendMode::Additive,
            orientation: ParticleOrientation::Billboard,
            world_space: false, // local space: particles inherit entity transform, creating trail effect
        }
    }

    /// Apply a preset by name, returning the data.
    pub fn from_preset(preset: &ParticlePreset) -> Self {
        match preset {
            ParticlePreset::Fire => Self::fire(),
            ParticlePreset::Smoke => Self::smoke(),
            ParticlePreset::Sparks => Self::sparks(),
            ParticlePreset::Rain => Self::rain(),
            ParticlePreset::Snow => Self::snow(),
            ParticlePreset::Explosion => Self::explosion(),
            ParticlePreset::MagicSparkle => Self::magic_sparkle(),
            ParticlePreset::Dust => Self::dust(),
            ParticlePreset::Trail => Self::trail(),
            ParticlePreset::Custom => Self::default(),
        }
    }
}

#[cfg(test)]
mod change_tests {
    use super::*;
    use serde_json::json;

    fn fields(value: serde_json::Value) -> ParticleChange {
        let serde_json::Value::Object(map) = value else { panic!("fields are an object") };
        ParticleChange::Fields(PartialChange(map))
    }

    #[test]
    fn a_preset_and_then_one_value_gives_the_preset_with_that_value() {
        let fire = ParticleChange::Preset(ParticlePreset::Fire).apply_to(None).unwrap();
        let after = fields(json!({ "maxParticles": 500 })).apply_to(Some(&fire)).unwrap();
        assert_eq!(after.max_particles, 500);
        assert_eq!(after.color_gradient, fire.color_gradient);
        assert_eq!(after.preset, ParticlePreset::Fire);
    }

    #[test]
    fn the_count_is_limited() {
        let after = fields(json!({ "maxParticles": 4_000_000_000u32 })).apply_to(None).unwrap();
        assert_eq!(after.max_particles, MAX_PARTICLES);
    }

    use crate::core::pending::world_with_object;

    /// One command for the object "a".
    fn command(name: &str) -> ParticleCommand {
        let entity_id = "a".to_string();
        let playback = |burst_count| ParticlePlayback { entity_id: "a".into(), action: name.into(), burst_count };
        match name {
            "fire" => ParticleCommand::Update(ParticleUpdate { entity_id, change: ParticleChange::Preset(ParticlePreset::Fire) }),
            "size" => ParticleCommand::Update(ParticleUpdate { entity_id, change: fields(json!({ "sizeStart": 7.0 })) }),
            "on" | "off" => ParticleCommand::Toggle(ParticleToggle { entity_id, enabled: name == "on" }),
            "play" | "stop" => ParticleCommand::Playback(playback(None)),
            "burst" => ParticleCommand::Playback(playback(Some(250))),
            "remove" => ParticleCommand::Remove(ParticleRemoval { entity_id }),
            _ => unreachable!(),
        }
    }

    /// The object after `names` came in one frame, and how many steps of undo they made.
    fn send(names: &[&str]) -> (Option<ParticleData>, bool, usize) {
        let (mut world, object) = world_with_object("a");
        for name in names {
            let mut pending = world.resource_mut::<PendingCommands>();
            match command(name) {
                ParticleCommand::Update(update) => pending.queue_particle_update(update),
                ParticleCommand::Toggle(toggle) => pending.queue_particle_toggle(toggle),
                ParticleCommand::Playback(playback) => pending.queue_particle_playback(playback),
                ParticleCommand::Remove(removal) => pending.queue_particle_removal(removal),
            }
        }
        let (_, told, told_plays) = apply_particle_commands(&mut world).pop().unwrap();
        let has = world.get::<ParticleData>(object).cloned();
        let plays = world.get::<ParticleEnabled>(object).is_some();
        assert_eq!((format!("{told:?}"), told_plays), (format!("{has:?}"), plays), "the browser is told something else");
        let mut steps = 0;
        while world.resource_mut::<HistoryStack>().pop_undo().is_some() {
            steps += 1;
        }
        (has, plays, steps)
    }

    #[test]
    fn the_last_of_setting_and_removing_an_effect_in_a_frame_counts() {
        let (has, plays, steps) = send(&["size", "remove", "fire"]);
        assert_eq!((has.unwrap().preset, plays, steps), (ParticlePreset::Fire, true, 3));
        for set in ["fire", "on", "play", "burst"] {
            let (has, plays, _) = send(&[set, "remove"]);
            assert!(has.is_none() && !plays, "{set}, then remove");
            let (has, plays, _) = send(&["remove", set]);
            assert!(has.is_some() && plays, "remove, then {set}");
        }
        // Nothing was there: still a step, as for a second removal in one frame (#10882).
        assert_eq!(send(&["remove"]).2, 1);
    }

    #[test]
    fn the_last_of_playing_and_stopping_in_a_frame_counts() {
        for (play, stop) in [("on", "off"), ("play", "stop"), ("burst", "stop"), ("fire", "off")] {
            assert!(!send(&["size", play, stop]).1, "{play}, then {stop}");
            assert!(send(&["size", stop, play]).1, "{stop}, then {play}");
            // A stop keeps the effect.
            assert!(send(&["size", stop]).0.is_some());
        }
        // Playing keeps the effect that was set before it, and a burst changes only its count.
        assert_eq!(send(&["size", "on"]).0.unwrap().size_start, 7.0);
        let burst = send(&["size", "burst"]).0.unwrap();
        assert_eq!((burst.size_start, burst.spawner_mode), (7.0, SpawnerMode::Burst { count: 250 }));
        // Values that change leave a stopped effect stopped.
        assert!(!send(&["size", "stop", "size"]).1);
    }
}
