//! The pictures that ship with the engine, for 2D games made without any art.
//!
//! A sprite whose texture asset id is `builtin:<name>` draws one of these. They
//! exist in every build, editor and exported game alike, so a scene that uses
//! them never depends on an upload, on stored assets or on the network: the
//! saved scene carries the name and nothing else.
//!
//! The pictures were made for SpawnForge as text in this file. They are under the
//! licence of the project, and not taken from anywhere.
//!
//! Each picture is 16 by 16 pixels, written as text so it can be read and
//! changed here. `web/src/lib/sprite/builtinSprites.ts` lists the same names for
//! the inspector and the assistant; its test compares the two lists.

use bevy::asset::RenderAssetUsages;
use bevy::image::{Image, ImageSampler};
use bevy::prelude::*;
use bevy::render::render_resource::{Extent3d, TextureDimension, TextureFormat};

use super::asset_manager::TextureHandleMap;

/// What a texture asset id starts with when it names a built-in picture.
pub const BUILTIN_SPRITE_PREFIX: &str = "builtin:";

/// Width and height of every built-in picture, in pixels.
pub const BUILTIN_SPRITE_PIXELS: usize = 16;

/// One built-in picture: a letter per pixel, `.` for transparent.
pub struct BuiltinSprite {
    pub name: &'static str,
    pub rows: [&'static str; BUILTIN_SPRITE_PIXELS],
}

impl BuiltinSprite {
    /// The texture asset id a sprite uses to draw this picture.
    pub fn asset_id(&self) -> String {
        format!("{BUILTIN_SPRITE_PREFIX}{}", self.name)
    }

    /// RGBA bytes, row by row from the top. A letter outside the palette is
    /// transparent; `every_picture_is_complete` keeps one from being shipped.
    pub fn pixels(&self) -> Vec<u8> {
        self.rows
            .iter()
            .flat_map(|row| row.bytes())
            .flat_map(|letter| palette(letter).unwrap_or([0, 0, 0, 0]))
            .collect()
    }

    /// The picture as an engine image, sampled without smoothing so the pixels
    /// stay sharp at any size.
    pub fn image(&self) -> Image {
        let side = BUILTIN_SPRITE_PIXELS as u32;
        let mut image = Image::new(
            Extent3d { width: side, height: side, depth_or_array_layers: 1 },
            TextureDimension::D2,
            self.pixels(),
            TextureFormat::Rgba8UnormSrgb,
            RenderAssetUsages::default(),
        );
        image.sampler = ImageSampler::nearest();
        image
    }
}

/// The colour a letter stands for.
fn palette(letter: u8) -> Option<[u8; 4]> {
    let rgb = match letter {
        b'.' => return Some([0, 0, 0, 0]),
        b'k' => [31, 27, 46],    // outline
        b'w' => [255, 248, 236], // white
        b'r' => [217, 79, 79],   // red
        b'o' => [232, 121, 43],  // orange
        b'y' => [247, 201, 72],  // yellow
        b'g' => [79, 174, 90],   // green
        b'G' => [47, 122, 69],   // dark green
        b'b' => [74, 127, 214],  // blue
        b'B' => [44, 78, 150],   // dark blue
        b'n' => [138, 90, 59],   // brown
        b's' => [241, 196, 154], // skin
        b'p' => [141, 91, 209],  // purple
        b'P' => [98, 58, 160],   // dark purple
        b'e' => [154, 163, 173], // grey
        b'E' => [96, 104, 115],  // dark grey
        b'c' => [94, 200, 220],  // cyan
        _ => return None,
    };
    Some([rgb[0], rgb[1], rgb[2], 255])
}

/// Every built-in picture.
pub const BUILTIN_SPRITES: &[BuiltinSprite] = &[
    BuiltinSprite {
        name: "hero",
        rows: [
            "......kkkk......",
            ".....krrrrk.....",
            "....krrrrrrk....",
            "...krrrrrrrrk...",
            "...kkkkkkkkkk...",
            "....kskssksk....",
            "....kskssksk....",
            "....kssssssk....",
            "...kkbbbbbbkk...",
            "..kbbbbbbbbbbk..",
            "..ksbbyyyybbsk..",
            "...kkbbbbbbkk...",
            "....kBBBBBBk....",
            "....kBBkkBBk....",
            "....knnkknnk....",
            "....kkkkkkkk....",
        ],
    },
    BuiltinSprite {
        name: "fox",
        rows: [
            "................",
            "................",
            "...........k..k.",
            "..........kokkok",
            "..........kooook",
            ".kk.......kookok",
            "kook......kooowk",
            "kooook.kkkkoowwk",
            "kwoookooooooook.",
            ".kwwooooooooook.",
            "..kkoooooooook..",
            "....koooowwook..",
            "....koooowwook..",
            "....kokkkkkkok..",
            "....kok....kok..",
            "....kkk....kkk..",
        ],
    },
    BuiltinSprite {
        name: "person",
        rows: [
            "......kkkk......",
            ".....knnnnk.....",
            "....knnnnnnk....",
            "...knnnnnnnnk...",
            "...knssssssnk...",
            "....kskssksk....",
            "....kskssksk....",
            "....kssssssk....",
            "...kkggggggkk...",
            "..kggggggggggk..",
            "..ksggggggggsk..",
            "...kkggggggkk...",
            "....keeeeeek....",
            "....keekkeek....",
            "....knnkknnk....",
            "....kkkkkkkk....",
        ],
    },
    BuiltinSprite {
        name: "slime",
        rows: [
            "................",
            "................",
            "................",
            "......kkkk......",
            "....kkppppkk....",
            "...kppppppppk...",
            "..kppppppppppk..",
            "..kpwwppppwwpk..",
            ".kppwkppppkwppk.",
            ".kppwkppppkwppk.",
            ".kppppppppppppk.",
            "kppppkkkkkkppppk",
            "kppppppppppppppk",
            "kppppppppppppppk",
            "kPPPPPPPPPPPPPPk",
            ".kkkkkkkkkkkkkk.",
        ],
    },
    BuiltinSprite {
        name: "berry",
        rows: [
            "................",
            "......kggk......",
            "....kkggggkk....",
            "...kgggGGgggk...",
            "..kkkgGGGGgkkk..",
            "..krrkkGGkkrrk..",
            ".krrrrrkkrrrrrk.",
            ".krwrrrrrrrrwrk.",
            ".krwrryrryrrwrk.",
            ".krrrrrrrrrrrrk.",
            ".krryrrrrrryrrk.",
            "..krrrryyrrrrk..",
            "..krrrrrrrrrrk..",
            "...krryrryrrk...",
            "....kkrrrrkk....",
            "......kkkk......",
        ],
    },
    BuiltinSprite {
        name: "coin",
        rows: [
            "................",
            "................",
            ".....kkkkkk.....",
            "...kkyyyyyykk...",
            "..kyyyyyyyyyyk..",
            "..kywwoooowwyk..",
            ".kyywyoyyoywyyk.",
            ".kyywyoyyoywyyk.",
            ".kyywyoyyoywyyk.",
            ".kyywyoyyoywyyk.",
            "..kywyooooywyk..",
            "..kyyyyyyyyyyk..",
            "...kkyyyyyykk...",
            ".....kkkkkk.....",
            "................",
            "................",
        ],
    },
    BuiltinSprite {
        name: "gem",
        rows: [
            "................",
            "................",
            "................",
            "...kkkkkkkkkk...",
            "..kwccckkcccwk..",
            ".kwcccckkccccwk.",
            "kccccckcckccccck",
            "kkkkkkkkkkkkkkkk",
            ".kcccckcckcccck.",
            "..kccckcckccck..",
            "...kcckcckcck...",
            "....kckcckck....",
            ".....kkcckk.....",
            "......kkkk......",
            ".......kk.......",
            "................",
        ],
    },
    BuiltinSprite {
        name: "star",
        rows: [
            ".......kk.......",
            "......kyyk......",
            "......kyyk......",
            ".....kyyyyk.....",
            ".....kyyyyk.....",
            "kkkkkkyyyykkkkkk",
            "kyyyyyyyyyyyyyyk",
            ".kyyyykyykyyyyk.",
            "..kyyykyykyyyk..",
            "...kyyyyyyyyk...",
            "...kyyyyyyyyk...",
            "..kyyyyyyyyyyk..",
            "..kyyyykkyyyyk..",
            ".kyyykk..kkyyyk.",
            ".kyykk....kkyyk.",
            ".kkk........kkk.",
        ],
    },
    BuiltinSprite {
        name: "flag",
        rows: [
            "...kk...........",
            "..kyyk..........",
            "...kwkkkk.......",
            "...kwrrrrkkk....",
            "...kwrrrrrrrkkk.",
            "...kwrrrrrrrrrrk",
            "...kwrrrrrrrrkk.",
            "...kwrrrrrkkk...",
            "...kwrrkkk......",
            "...kwkk.........",
            "...kwk..........",
            "...kwk..........",
            "...kwk..........",
            "...kwk..........",
            "..keeek.........",
            ".kkkkkkk........",
        ],
    },
    BuiltinSprite {
        name: "door",
        rows: [
            "....kkkkkkkk....",
            "..kkeeeeeeeekk..",
            ".keeeEEEEEEeeek.",
            ".keeEnnnnnnEeek.",
            "keeEnnnnnnnnEeek",
            "keeEnnnnnnnnEeek",
            "keeEnnnnnnnnEeek",
            "keeEnnnnnnnnEeek",
            "keeEnnnnnnnnEeek",
            "keeEnnnyynnnEeek",
            "keeEnnnyynnnEeek",
            "keeEnnnnnnnnEeek",
            "keeEnnnnnnnnEeek",
            "keeEnnnnnnnnEeek",
            "keeEnnnnnnnnEeek",
            "kkkkkkkkkkkkkkkk",
        ],
    },
    BuiltinSprite {
        name: "spikes",
        rows: [
            "................",
            "................",
            "................",
            "................",
            "................",
            "................",
            "................",
            "...k........k...",
            "...k........k...",
            "..kek......kek..",
            "..kek......kek..",
            "..kek......kek..",
            ".kweek.kk.keewk.",
            ".kweek.kk.keewk.",
            "kweeeEkwwkEeeewk",
            "kkkkkkkkkkkkkkkk",
        ],
    },
    BuiltinSprite {
        name: "crate",
        rows: [
            "kkkkkkkkkkkkkkkk",
            "knnnnnnnnnnnnnnk",
            "knkkkkkkkkkkkknk",
            "knkooooooooooknk",
            "knkokooooookoknk",
            "knkookooookooknk",
            "knkoookookoooknk",
            "knkooookkooooknk",
            "knkooookkooooknk",
            "knkoookookoooknk",
            "knkookooookooknk",
            "knkokooooookoknk",
            "knkooooooooooknk",
            "knkkkkkkkkkkkknk",
            "knnnnnnnnnnnnnnk",
            "kkkkkkkkkkkkkkkk",
        ],
    },
    BuiltinSprite {
        name: "tree",
        rows: [
            ".....kkkkkk.....",
            "...kkggggggkk...",
            "..kggggggggggk..",
            ".kggwggggggwggk.",
            ".kgwggggggggwgk.",
            "kggggggggggggggk",
            "kggggggggggggggk",
            "kgggggGGGGgggggk",
            "kgggGGGGGGGGgggk",
            ".kGGGGGGGGGGGGk.",
            "..kkGGGGGGGGkk..",
            "....kkkkkkkk....",
            "......knnk......",
            "......knnk......",
            ".....knnnnk.....",
            ".....kkkkkk.....",
        ],
    },
];

/// Startup system: make every built-in picture available to sprites, in the
/// same map an uploaded texture is looked up in.
pub fn register_builtin_sprites(
    mut images: ResMut<Assets<Image>>,
    mut handles: ResMut<TextureHandleMap>,
) {
    for sprite in BUILTIN_SPRITES {
        handles.0.insert(sprite.asset_id(), images.add(sprite.image()));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn startup_makes_every_picture_available_to_sprites() {
        let mut app = App::new();
        app.insert_resource(Assets::<Image>::default());
        app.init_resource::<TextureHandleMap>();
        app.add_systems(Startup, register_builtin_sprites);
        app.update();
        let handles = app.world().resource::<TextureHandleMap>();
        let images = app.world().resource::<Assets<Image>>();
        let fox = handles.0.get("builtin:fox").expect("the fox is registered");
        assert_eq!(images.get(fox).expect("with its pixels").width(), 16);
        assert_eq!(handles.0.len(), BUILTIN_SPRITES.len());
    }

    #[test]
    fn every_picture_is_complete() {
        for sprite in BUILTIN_SPRITES {
            for (index, row) in sprite.rows.iter().enumerate() {
                assert_eq!(row.len(), BUILTIN_SPRITE_PIXELS, "{} row {index}", sprite.name);
                for letter in row.bytes() {
                    assert!(
                        palette(letter).is_some(),
                        "{} row {index} uses '{}', which is no colour",
                        sprite.name,
                        letter as char
                    );
                }
            }
            assert_eq!(sprite.pixels().len(), BUILTIN_SPRITE_PIXELS * BUILTIN_SPRITE_PIXELS * 4);
        }
    }

    #[test]
    fn every_picture_stands_on_its_bottom_row_or_floats() {
        // A character with an empty bottom row hovers above the floor.
        for name in ["hero", "fox", "person", "slime", "door", "spikes", "crate", "tree", "flag"] {
            let sprite = BUILTIN_SPRITES.iter().find(|s| s.name == name).expect(name);
            assert!(sprite.rows[BUILTIN_SPRITE_PIXELS - 1].contains('k'), "{name} hovers");
        }
    }

    #[test]
    fn names_are_unique_and_ids_carry_the_prefix() {
        let mut names: Vec<_> = BUILTIN_SPRITES.iter().map(|s| s.name).collect();
        names.sort_unstable();
        names.dedup();
        assert_eq!(names.len(), BUILTIN_SPRITES.len());
        assert_eq!(BUILTIN_SPRITES[0].asset_id(), "builtin:hero");
    }
}
