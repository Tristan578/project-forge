//! A physics object that a script puts somewhere else stops there (#10666).
//!
//! `forge.setPosition` is used in two ways. A game that puts an object back, a respawn or a
//! teleporter expects it to stay where it was put. But a body keeps its velocity, so a block
//! that was sliding slid away again. Other scripts move an object a little in every frame,
//! as most of our own templates do. Stopping the body then would take away its fall.
//!
//! So a jump counts, and steps do not: more than [`JUMP`] in one frame, by an object that was
//! not moved in the moment before.

use std::collections::HashMap;

use bevy::prelude::*;

/// Further than anything walks in a frame: 30 units a second at 60 frames.
const JUMP: f32 = 0.5;

/// Less than this is rounding between Rapier's place and the Transform.
const ROUNDING: f32 = 1e-3;

/// A script that moves an object all the time can miss some frames.
const MOMENT_SECONDS: f32 = 0.25;

/// When each body was last moved by something other than Rapier.
#[derive(Default)]
pub struct TeleportWatch(HashMap<Entity, f32>);

impl TeleportWatch {
    /// Note how far a body is from where Rapier left it, and say whether that is a teleport.
    pub fn is_teleport(&mut self, entity: Entity, distance: f32, now: f32) -> bool {
        if distance.is_nan() || distance <= ROUNDING {
            return false;
        }
        let before = self.0.insert(entity, now);
        // The clock is behind only if this is another game.
        let is_moved_all_the_time = before.is_some_and(|at| (0.0..=MOMENT_SECONDS).contains(&(now - at)));
        self.0.retain(|_, at| now - *at <= MOMENT_SECONDS);
        distance > JUMP && !is_moved_all_the_time
    }
}
