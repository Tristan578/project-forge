//! What the images of a whole scene may take (#10682), and with them every texture of its project.
//!
//! `gltf_inspect` limits the images of one model. Several that are accepted add up, and each
//! is decoded again whenever the scene is opened, also by people who never chose the files.

use std::collections::{HashMap, HashSet};

use bevy::prelude::*;

use super::asset_manager::{GltfMemoryDir, GltfSourceHandle, TextureHandleMap};
use super::gltf_inspect::MAX_PIXELS;
use super::image_inspect::{Size, MAX_DECODING};

/// Twice what one model may have: 64 images of 2048 x 2048, or 1 GB on the graphics card.
pub const MAX_SCENE_PIXELS: u64 = 2 * MAX_PIXELS;
/// Twice what one model may take: 30 seconds, and about a minute in the browser.
pub const MAX_SCENE_DECODING: u64 = 2 * MAX_DECODING;
/// The models that are loaded at once take one second at most, or there is only one. The page
/// is drawn between them, and says how many are left.
const AT_ONCE: u64 = 10_000_000_000;

/// For the author, who finds the name of the file in the same message. Only the models of objects can be
/// taken away again: a texture stays in memory, and stored with the project, also when it is deleted.
pub const TOO_MUCH: &str = "the images of this project are too large together, so it was left out. Import it again \
    with smaller images, or delete objects with other models, save, and open the project again. Deleting or \
    replacing a texture frees nothing";

/// What each texture took to decode. Those of models are in [`GltfMemoryDir`].
#[derive(Resource, Default)]
pub struct TextureSizes(pub HashMap<String, Size>);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Start {
    Now,
    /// Others are being loaded.
    Later,
    TooMuch,
}

/// The files with images that the scene uses. Each counts once, because it is decoded once.
#[derive(Debug, Default)]
pub struct SceneImages {
    files: HashSet<String>,
    pixels: u64,
    time: u64,
    loading: u64,
}

impl SceneImages {
    /// What is in use: every texture, and the models of the objects. `true` with a model says
    /// that it is on the screen, and not still being loaded.
    pub fn in_use<'a>(
        textures: &TextureHandleMap, sizes: &TextureSizes, models: &GltfMemoryDir,
        shown: impl Iterator<Item = (&'a GltfSourceHandle, bool)>,
    ) -> Self {
        let mut images = Self::default();
        for (id, size) in sizes.0.iter().filter(|(id, _)| textures.0.contains_key(*id)) {
            images.add(id, *size, false);
        }
        for (handle, is_shown) in shown {
            let path = handle.0.path().and_then(|path| path.path().to_str());
            if let Some((path, size)) = path.and_then(|path| Some((path, models.size_of(path)?))) {
                images.add(path, size, !is_shown);
            }
        }
        images
    }

    fn add(&mut self, file: &str, size: Size, is_loading: bool) {
        if self.files.insert(file.to_string()) {
            self.pixels = self.pixels.saturating_add(size.pixels);
            self.time = self.time.saturating_add(size.time);
            self.loading += if is_loading { size.time } else { 0 };
        }
    }

    /// Whether this file may be decoded now. It counts from then on.
    pub fn start(&mut self, file: &str, size: Size) -> Start {
        if self.files.contains(file) {
            return Start::Now;
        }
        if self.pixels.saturating_add(size.pixels) > MAX_SCENE_PIXELS || self.time.saturating_add(size.time) > MAX_SCENE_DECODING {
            return Start::TooMuch;
        }
        if self.loading > 0 && self.loading.saturating_add(size.time) > AT_ONCE {
            return Start::Later;
        }
        self.add(file, size, true);
        Start::Now
    }
}

/// Lets the models of a scene start in the order in which the objects name them.
#[derive(Default)]
pub struct ModelQueue {
    /// How many are left, as the page was told.
    told: usize,
    /// The frames since it was told of the first.
    frames: u8,
}

impl ModelQueue {
    /// Decoding stops the page, so it gets these frames to show what is going on.
    const FRAMES: u8 = 3;

    /// Once in each frame. `loading` have started and are not on the screen yet. `waiting`
    /// has each file once. Returns what becomes of each, and how many are left if the page
    /// has to know: it hears of what is over in a moment only at the end of something longer.
    pub fn frame(&mut self, scene: &mut SceneImages, loading: usize, waiting: &[(&str, Size)]) -> (Vec<Start>, Option<usize>) {
        let slow = waiting.iter().fold(0_u64, |time, (_, size)| time.saturating_add(size.time)) > AT_ONCE;
        if self.told == 0 && !slow {
            return (waiting.iter().map(|(file, size)| scene.start(file, *size)).collect(), None);
        }
        self.frames = if self.told == 0 { 0 } else { self.frames.saturating_add(1) };
        let starts: Vec<Start> = waiting
            .iter()
            .map(|(file, size)| if self.frames < Self::FRAMES { Start::Later } else { scene.start(file, *size) })
            .collect();
        let left = loading + starts.iter().filter(|start| **start != Start::TooMuch).count();
        let news = (left != self.told).then_some(left);
        self.told = left;
        (starts, news)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn size(pixels: u64, seconds: u64) -> Size {
        Size { pixels, scanned: 0, time: seconds * 10_000_000_000 }
    }

    #[test]
    fn the_images_of_a_scene_stay_under_one_limit() {
        // The pixels, and the time alone: a file with few pixels can take long.
        for each in [size(MAX_PIXELS, 0), size(1, 15)] {
            let mut scene = SceneImages::default();
            scene.add("a", each, false);
            assert_eq!(scene.start("b", each), Start::Now);
            assert_eq!(scene.start("c", size(1, 1)), Start::TooMuch, "{each:?}");
            // A file that is there already takes nothing more, however many objects use it.
            for _ in 0..1000 {
                assert_eq!(scene.start("a", each), Start::Now);
            }
        }
        // One model that is allowed alone always fits into an empty scene.
        assert_eq!(SceneImages::default().start("a", size(MAX_PIXELS, 15)), Start::Now);
    }

    /// Five large models, of which four fit, as the bridge opens them.
    #[test]
    fn the_page_hears_how_many_are_left_and_what_is_too_much_is_left_out() {
        let mut queue = ModelQueue::default();
        let mut waiting: Vec<_> = ["a", "b", "c", "d", "e"].map(|file| (file, size(MAX_PIXELS / 2, 5))).into();
        let (mut shown, mut loading, mut out): (Vec<&str>, Vec<&str>, Vec<&str>) = default();
        let mut news = Vec::new();
        for frame in 0..40 {
            let mut scene = SceneImages::default();
            shown.iter().for_each(|file| scene.add(file, size(MAX_PIXELS / 2, 5), false));
            loading.iter().for_each(|file| scene.add(file, size(MAX_PIXELS / 2, 5), true));
            let (starts, left) = queue.frame(&mut scene, loading.len(), &waiting);
            news.extend(left);
            assert!(frame >= 3 || starts.iter().all(|start| *start == Start::Later), "the page had no time to say it");
            // A model takes two frames.
            if frame % 2 == 0 {
                shown.append(&mut loading);
            }
            for ((file, _), start) in std::mem::take(&mut waiting).into_iter().zip(starts) {
                match start {
                    Start::Now => loading.push(file),
                    Start::Later => waiting.push((file, size(MAX_PIXELS / 2, 5))),
                    Start::TooMuch => out.push(file),
                }
            }
            assert!(loading.len() <= 1, "two large models at once: {loading:?}");
        }
        assert_eq!((shown, out), (vec!["a", "b", "c", "d"], vec!["e"]));
        // The last one is found to be too much when the fourth starts.
        assert_eq!(news, [5, 4, 3, 1, 0]);
    }

    #[test]
    fn small_models_start_at_once_and_the_page_hears_nothing() {
        let small = Size { time: AT_ONCE / 10, ..size(1000, 0) };
        let (starts, news) = ModelQueue::default().frame(&mut SceneImages::default(), 0, &[("a", small), ("b", small)]);
        assert_eq!((starts, news), (vec![Start::Now, Start::Now], None));
    }

    #[test]
    fn large_files_come_one_after_the_other_and_small_ones_together() {
        let mut scene = SceneImages::default();
        assert_eq!(scene.start("large", size(1000, 5)), Start::Now);
        assert_eq!(scene.start("other", size(1000, 5)), Start::Later);
        assert_eq!(scene.start("large", size(1000, 5)), Start::Now, "another object with the same file");

        let mut scene = SceneImages::default();
        scene.add("on the screen", size(1000, 9), false);
        for n in 0..10 {
            let small = Size { time: AT_ONCE / 10, ..size(1000, 0) };
            assert_eq!(scene.start(&format!("small {n}"), small), Start::Now, "{n}");
        }
        assert_eq!(scene.start("one more", size(1000, 1)), Start::Later);
    }
}
