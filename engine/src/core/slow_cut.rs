//! A detailed cut blocks the tab for seconds (#10760). So the editor says what it does, and
//! that message has to be on the screen before the work starts: nothing is drawn during it.

/// The browser draws the message a frame or two after it hears of it, and lets it appear
/// slowly. A machine that draws few frames needs the frames, a fast one the time.
const FRAMES: u32 = 3;
const SECONDS: f64 = 0.4;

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
        assert_eq!(frames_before(0.125, true), (4, 1), "0.4 s");
        assert_eq!(frames_before(0.01, true), (40, 1), "0.4 s on a fast machine");
        assert_eq!(frames_before(2.0, true), (3, 1), "three frames on a slow one");
    }

    #[test]
    fn a_quick_cut_starts_at_once_and_says_nothing() {
        assert_eq!(frames_before(0.01, false), (0, 0));
    }
}
