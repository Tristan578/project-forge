//! Particle system pending commands.

use super::PendingCommands;
use crate::core::particles::ParticleChange;

// === Request Structs ===

#[derive(Debug, Clone)]
pub struct ParticleUpdate {
    pub entity_id: String,
    pub change: ParticleChange,
}

#[derive(Debug, Clone)]
pub struct ParticleToggle {
    pub entity_id: String,
    pub enabled: bool,
}

#[derive(Debug, Clone)]
pub struct ParticleRemoval {
    pub entity_id: String,
}

#[derive(Debug, Clone)]
pub struct ParticlePlayback {
    pub entity_id: String,
    pub action: String,
    pub burst_count: Option<u32>,
}

/// One queue for all kinds, so that the last one sent counts (#10832).
#[derive(Debug, Clone)]
pub enum ParticleCommand {
    Update(ParticleUpdate),
    Toggle(ParticleToggle),
    Playback(ParticlePlayback),
    Remove(ParticleRemoval),
}

// === Queue Methods ===

impl PendingCommands {
    pub fn queue_particle_update(&mut self, update: ParticleUpdate) {
        self.particle_commands.push(ParticleCommand::Update(update));
    }

    pub fn queue_particle_toggle(&mut self, toggle: ParticleToggle) {
        self.particle_commands.push(ParticleCommand::Toggle(toggle));
    }

    pub fn queue_particle_removal(&mut self, removal: ParticleRemoval) {
        self.particle_commands.push(ParticleCommand::Remove(removal));
    }

    pub fn queue_particle_playback(&mut self, playback: ParticlePlayback) {
        self.particle_commands.push(ParticleCommand::Playback(playback));
    }
}

// === Bridge Functions ===

pub fn queue_particle_update_from_bridge(update: ParticleUpdate) -> bool {
    super::with_pending(|pc| pc.queue_particle_update(update)).is_some()
}

pub fn queue_particle_toggle_from_bridge(toggle: ParticleToggle) -> bool {
    super::with_pending(|pc| pc.queue_particle_toggle(toggle)).is_some()
}

pub fn queue_particle_removal_from_bridge(removal: ParticleRemoval) -> bool {
    super::with_pending(|pc| pc.queue_particle_removal(removal)).is_some()
}

pub fn queue_particle_playback_from_bridge(playback: ParticlePlayback) -> bool {
    super::with_pending(|pc| pc.queue_particle_playback(playback)).is_some()
}
