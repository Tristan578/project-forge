//! Particle system pending commands.

use super::PendingCommands;

// === Request Structs ===

#[derive(Debug, Clone)]
pub struct ParticlePlayback {
    pub entity_id: String,
    pub action: String,
    pub burst_count: Option<u32>,
}

// === Queue Methods ===

impl PendingCommands {
    pub fn queue_particle_playback(&mut self, playback: ParticlePlayback) {
        self.particle_playback.push(playback);
    }
}

// === Bridge Functions ===

pub fn queue_particle_playback_from_bridge(playback: ParticlePlayback) -> bool {
    super::with_pending(|pc| pc.queue_particle_playback(playback)).is_some()
}
