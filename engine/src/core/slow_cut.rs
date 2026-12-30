//! A detailed cut takes seconds (#10760). So the editor says what it does, and that message is on
//! the screen before the work starts. The work is done in short parts between the pictures.

use std::time::Duration;

use bevy::platform::time::Instant;
use bevy::prelude::*;

use super::cut_steps::Cut;

/// The browser draws the message a few frames after it hears of it. A machine that draws
/// few frames in a second needs the frames, a fast one the time.
const FRAMES: u32 = 6;
const SECONDS: f64 = 0.1;

/// Whether the author has been told about a cut that waits.
#[derive(Debug, Clone, Default)]
pub struct Announcement(Option<Told>);

#[derive(Debug, Clone)]
struct Told {
    at: f64,
    frames: u32,
}

impl Announcement {
    /// Ask once in each frame. `true` while the message may not be on the screen yet.
    pub fn must_wait(&mut self, now: f64) -> bool {
        let Some(told) = &mut self.0 else { return false };
        told.frames += 1;
        told.frames < FRAMES || now - told.at < SECONDS
    }

    /// Whether to tell the author now, and to start later. `slow` is asked only before that.
    pub fn is_needed(&mut self, now: f64, slow: impl FnOnce() -> bool) -> bool {
        let needed = self.0.is_none() && slow();
        if needed {
            self.0 = Some(Told { at: now, frames: 0 });
        }
        needed
    }
}

/// The part of a frame that a cut takes. The editor still draws about 40 pictures in a second.
const PART: Duration = Duration::from_millis(12);

/// The mesh of an object and its place in the world.
pub type Original = (AssetId<Mesh>, Transform);

/// A cut that has started, and its originals as they were then.
#[derive(Debug, Clone)]
pub struct RunningCut {
    cut: Cut,
    originals: [Original; 2],
}

impl RunningCut {
    pub fn new(cut: Cut, originals: [Original; 2]) -> Self {
        Self { cut, originals }
    }

    /// Whether the author has moved or changed an original since the start. The result would
    /// not be where, or what, they expect.
    pub fn is_outdated(&self, now: [Original; 2]) -> bool {
        self.originals != now
    }

    /// Work for a part of this frame. `true` when the cut is done.
    pub fn work(&mut self) -> bool {
        let start = Instant::now();
        while start.elapsed() < PART {
            if !self.cut.step() {
                return true;
            }
        }
        false
    }

    pub fn result(self) -> Vec<csgrs::mesh::polygon::Polygon<()>> {
        self.cut.result()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The frames until the work starts, when each takes `frame` seconds.
    fn frames_before(frame: f64, slow: bool) -> (u32, u32) {
        let (mut waiting, mut told) = (Announcement::default(), 0);
        for n in 0.. {
            let now = f64::from(n) * frame;
            if waiting.must_wait(now) {
                continue;
            }
            if waiting.is_needed(now, || slow) {
                told += 1;
                continue;
            }
            return (n, told);
        }
        unreachable!()
    }

    #[test]
    fn a_slow_cut_is_told_once_and_then_waits_for_the_screen() {
        assert_eq!(frames_before(1.0 / 64.0, true), (7, 1), "0.1 s");
        assert_eq!(frames_before(1.0 / 256.0, true), (26, 1), "0.1 s on a fast machine");
        assert_eq!(frames_before(2.0, true), (6, 1), "six frames on a slow one");
    }

    /// Two detailed balls. All of it at once takes a second or more in this build.
    #[test]
    fn a_detailed_cut_is_done_over_many_frames() {
        use crate::core::csg::{bevy_mesh_to_csg, start_csg, CsgOperation};
        let ball = |x: f32| {
            let mesh = Sphere::new(0.5).mesh().uv(32, 18);
            bevy_mesh_to_csg(&mesh, &Transform::from_xyz(x, x / 2.0, x / 4.0)).unwrap()
        };
        let original = (AssetId::<Mesh>::default(), Transform::IDENTITY);
        let cut = start_csg(&ball(0.0), &ball(0.5), CsgOperation::Union).unwrap();
        let mut running = RunningCut::new(cut, [original; 2]);
        let mut frames = 1;
        while !running.work() {
            frames += 1;
        }
        assert!(frames > 3, "done in {frames} frames");
        assert!(!running.result().is_empty());
    }

    #[test]
    fn a_cut_is_outdated_when_an_original_has_changed() {
        let original = (AssetId::<Mesh>::default(), Transform::IDENTITY);
        let running = RunningCut::new(Cut::done(Vec::new()), [original; 2]);
        assert!(!running.is_outdated([original; 2]));
        let moved = (original.0, Transform::from_xyz(0.0, 0.1, 0.0));
        let other_mesh = (AssetId::Uuid { uuid: uuid::Uuid::from_u128(7) }, original.1);
        for now in [[moved, original], [original, moved], [original, other_mesh]] {
            assert!(running.is_outdated(now));
        }
    }

    #[test]
    fn a_quick_cut_starts_at_once_and_says_nothing() {
        assert_eq!(frames_before(0.01, false), (0, 0));
    }
}
