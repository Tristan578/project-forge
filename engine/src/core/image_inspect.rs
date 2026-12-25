//! Reads the size of an image before it is decoded, and what decoding it takes.
//!
//! Bevy decodes without a limit (`Image::from_buffer` calls `no_limits`), and a PNG of
//! 32 KB can need 1 GB. The web build has 4 GB at most, and running out ends the engine.
//! It also decodes on the thread of the page, so a slow file freezes the tab.
//!
//! What was read in each decoder that a file of a person can reach (#10565). The versions
//! are pinned by a test: read the new one again after an upgrade. The times are for a native
//! build with the settings of the release, on one machine; the web build takes about twice
//! as long. Everything not named here grows with the file or with the pixels.
//!
//! | Decoder | Work that grows faster | What limits it here |
//! |---|---|---|
//! | `zune-jpeg` 0.5.15 | All extended XMP segments are gone through again after each marker | `XMP_STEP` |
//! | | Each Huffman table of 17 bytes takes 3 us to build | `TABLE_COST` |
//! | | Each scan of 10 bytes goes over all pixels; 100 of them in 2 KB took 20 s | `MAX_SCANNED` |
//! | | It goes over whole blocks: an image 1 pixel wide takes as long as one of 8 | `SCAN_BLOCK` |
//! | | Sequential files can have any number of scans | `MAX_SCANNED` |
//! | | 2 bits can hold a value, and each value takes 25 ns | `JPEG_BYTE_COST` |
//! | | Empty segments, 80 ns each | `MARKER_COST` |
//! | `png` 0.18.1 | Empty chunks up to 1.2 us each: text, animation frames | `CHUNK_COST` |
//! | `fdeflate` 0.3.7 | A colour profile unpacks to 1,000 times its size | `MAX_UNPACKED_PROFILE` |
//! | | A block without content is 15 bytes and takes 20 us | `deflate_work` |
//! | `image` 0.25.9 | Opens a JPEG twice, and unpacks no text. Reads EXIF only when asked, and Bevy does not ask | counted above |
//!
//! `ktx2` and `ruzstd` are compiled in for Bevy's own tables. `asset_import_guard` and
//! `gltf_inspect` refuse every type but PNG and JPEG, so no file reaches them. WebP, GIF,
//! EXR, HDR and the others are not compiled in.

use std::io::Cursor;

use image::{ImageDecoder, ImageFormat, ImageReader};

use super::deflate_work::cost_of;

/// The longest side of an image: what a WebGPU device must accept at least.
pub const MAX_IMAGE_SIDE: u32 = 8192;
/// A colour profile in a PNG is decompressed whole, to about 1,000 times its size.
pub const MAX_COLOUR_PROFILE: u32 = 1 << 18;
/// The same after it is unpacked, in bytes. The largest that are in use have about 4 MB.
pub const MAX_UNPACKED_PROFILE: usize = 1 << 24;
/// What opening images may take, as the time to read this many bytes: one or two seconds.
pub const MAX_IMAGE_BYTES: u64 = 1 << 30;
/// What the scans of JPEG images may take, as pixels that are gone over, once for each colour
/// in a scan. An ordinary progressive image has 10 scans with 14 colours in all.
pub const MAX_SCANNED: u64 = 1 << 31;

/// What all images of a model may take together, in tenths of a nanosecond: 15 seconds. The
/// limits above can be used up at the same time, so there is one for their sum.
pub const MAX_DECODING: u64 = 150_000_000_000;
/// The parts of it: each unit of `MAX_IMAGE_BYTES` and of `MAX_SCANNED`, and each pixel. A PNG
/// can be interlaced, which takes longer.
const OPENING_TIME: u64 = 20;
const SCAN_TIME: u64 = 32;
const PNG_PIXEL_TIME: u64 = 840;
const JPEG_PIXEL_TIME: u64 = 385;

// What takes longer than its size, as the time to read this many bytes.
/// Any marker of a JPEG.
const MARKER_COST: u64 = 128;
/// Going through one extended XMP segment once more.
const XMP_STEP: u64 = 12;
/// A Huffman table. It can be 17 bytes.
const TABLE_COST: u64 = 3072;
/// A chunk of a PNG, and one with pixels.
const CHUNK_COST: u64 = 1024;
const PIXEL_CHUNK_COST: u64 = 128;
/// Each byte of a JPEG, in the unit of `MAX_SCANNED`: it can hold 4 values that are not zero,
/// and an ordinary JPEG is turned into pixels again after each scan.
const JPEG_BYTE_COST: u64 = 40;
const PROGRESSIVE_BYTE_COST: u64 = 16;
/// The largest block of pixels that a scan of a JPEG goes over whole: 8, and 4 times that
/// when another colour has fewer pixels.
const SCAN_BLOCK: u32 = 32;

const PNG_SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";

/// Why a file is refused.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refusal {
    /// The name of the rule, the same in the server's checks and in `gltf_cases.json`.
    pub code: &'static str,
    /// A sentence for the person who chose the file, without a full stop.
    pub text: String,
}

pub fn refuse<T>(code: &'static str, text: impl Into<String>) -> Result<T, Refusal> {
    Err(Refusal { code, text: text.into() })
}

/// What decoding an image takes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Size {
    /// 16-bit ones count twice, because they take twice the memory.
    pub pixels: u64,
    /// See `MAX_SCANNED`.
    pub scanned: u64,
    /// See `MAX_DECODING`.
    pub time: u64,
}

/// Refuse an image that cannot be decoded safely. `mime_type` is `image/png` or `image/jpeg`.
pub fn inspect_image(bytes: &[u8], mime_type: &str) -> Result<Size, Refusal> {
    let work = work_of(bytes)?;
    if work.opening > MAX_IMAGE_BYTES {
        return too_slow();
    }
    size_of(bytes, mime_type, &work)
}

fn too_slow<T>() -> Result<T, Refusal> {
    refuse("image_parts", "an image takes too long to read. Make it smaller, or save it again as PNG or JPEG without extra data")
}

/// The same, with a `work` that is known not to be too much.
pub fn size_of(bytes: &[u8], mime_type: &str, work: &Work) -> Result<Size, Refusal> {
    let format = if mime_type == "image/png" { ImageFormat::Png } else { ImageFormat::Jpeg };
    // This reads the header only.
    let Ok(decoder) = ImageReader::with_format(Cursor::new(bytes), format).into_decoder() else {
        return refuse("image_damaged", "an image is damaged, or is not what its type says. Save it again as PNG or JPEG");
    };
    let (width, height) = decoder.dimensions();
    if width.max(height) > MAX_IMAGE_SIDE {
        return refuse(
            "image_side",
            format!("an image is {width} x {height} pixels. The most is {MAX_IMAGE_SIDE} on each side. Make it smaller"),
        );
    }
    let color = decoder.color_type();
    let bytes_per_channel = u64::from(color.bytes_per_pixel() / color.channel_count());
    let area = u64::from(width) * u64::from(height);
    let [blocks_wide, blocks_high] = [width, height].map(|side| u64::from(side.next_multiple_of(SCAN_BLOCK)));
    let scanned = blocks_wide * blocks_high * work.scanned_colours + work.scanned_bytes;
    if scanned > MAX_SCANNED {
        return too_slow();
    }
    let pixels = area * bytes_per_channel;
    let pixel_time = if format == ImageFormat::Png { PNG_PIXEL_TIME } else { JPEG_PIXEL_TIME };
    Ok(Size { pixels, scanned, time: pixels * pixel_time + scanned * SCAN_TIME + work.opening * OPENING_TIME })
}

/// What can be known of the work from the bytes alone.
#[derive(Debug, Clone, Copy, Default)]
pub struct Work {
    /// Compared with `MAX_IMAGE_BYTES`.
    pub opening: u64,
    /// The colours of all scans of a JPEG. Each goes over all pixels, and whole blocks.
    scanned_colours: u64,
    /// What the bytes of a JPEG take in the scans.
    scanned_bytes: u64,
}

/// This opens nothing, but it reads the whole image: check how many bytes that is before.
pub fn work_of(bytes: &[u8]) -> Result<Work, Refusal> {
    #[cfg(test)]
    WALKS.set(WALKS.get() + 1);
    let work = match (bytes.strip_prefix(PNG_SIGNATURE), bytes.starts_with(b"\xff\xd8")) {
        (Some(chunks), _) => Work { opening: png_work(chunks)?, ..Work::default() },
        (_, true) => jpeg_work(bytes),
        _ => Work::default(),
    };
    Ok(Work { opening: work.opening.saturating_add(bytes.len() as u64), ..work })
}

fn png_work(mut rest: &[u8]) -> Result<u64, Refusal> {
    let mut cost = 0;
    let (mut before_pixels, mut has_profile) = (true, false);
    let mut pixels = Vec::new();
    while let Some((head, after)) = rest.split_first_chunk::<8>() {
        let [a, b, c, d, kind @ ..] = *head;
        let length = u32::from_be_bytes([a, b, c, d]) as usize;
        let data = &after[..length.min(after.len())];
        cost += match &kind {
            b"IDAT" => {
                before_pixels = false;
                pixels.push(data);
                PIXEL_CHUNK_COST
            }
            // The decoder looks at the first, and at none after the pixels.
            b"iCCP" if before_pixels && !has_profile => {
                has_profile = true;
                CHUNK_COST + profile_cost(length, data)?
            }
            _ => CHUNK_COST,
        };
        // Its checksum takes 4 bytes.
        rest = after.get(length..).and_then(|rest| rest.get(4..)).unwrap_or_default();
    }
    // The decoder reads what they hold together as one.
    Ok(cost + cost_of(&pixels.concat(), MAX_IMAGE_BYTES))
}

/// `data` can be shorter than the chunk says.
fn profile_cost(length: usize, data: &[u8]) -> Result<u64, Refusal> {
    let too_large = || refuse("colour_profile", "an image holds a very large colour profile. Save it without one");
    if length > MAX_COLOUR_PROFILE as usize {
        return too_large();
    }
    // A name, a zero, the kind of compression, and the profile.
    let compressed = data.iter().position(|byte| *byte == 0).and_then(|end| data.get(end + 2..)).unwrap_or_default();
    let unpacked = match fdeflate::decompress_to_vec_bounded(compressed, MAX_UNPACKED_PROFILE) {
        Ok(profile) => profile.len(),
        Err(fdeflate::BoundedDecompressionError::OutputTooLarge { .. }) => return too_large(),
        // The decoder goes on without it, after it has unpacked as much as this.
        Err(_) => MAX_UNPACKED_PROFILE,
    };
    Ok(cost_of(compressed, MAX_IMAGE_BYTES) + unpacked as u64)
}

/// The decoder looks for the next marker wherever the last segment ended, and skips what is
/// not one. So this does not follow the segments: each marker is 0xff and a byte that is not
/// 0x00 or 0xff, and none can be missed. In the pixels only restart markers look like that.
fn jpeg_work(bytes: &[u8]) -> Work {
    let (mut markers, mut xmp, mut tables, mut scanned_colours) = (0_u64, 0_u64, 0_u64, 0);
    let mut byte_cost = PROGRESSIVE_BYTE_COST;
    for (at, pair) in bytes.windows(2).enumerate() {
        let &[0xff, kind @ 1..=0xfe] = pair else { continue };
        markers += 1;
        let after = &bytes[at + 2..];
        match (kind, after) {
            (0xc4, [high, low, ..]) => tables += u64::from(u16::from_be_bytes([*high, *low])) / 17,
            (0xe1, [_, _, name @ ..]) if name.starts_with(b"http://ns.adobe.com/xmp/extension/\0") => xmp += 1,
            // It can also be in a small preview inside a progressive one: that does no harm.
            (0xc0 | 0xc1, _) => byte_cost = JPEG_BYTE_COST,
            // Any other number of colours is an error.
            (0xda, [_, _, colours @ 1..=4, ..]) => scanned_colours += u64::from(*colours),
            _ => {}
        }
    }
    let steps = xmp.saturating_mul(markers).saturating_mul(XMP_STEP);
    Work {
        opening: steps.saturating_add(markers * MARKER_COST + tables * TABLE_COST),
        scanned_colours,
        scanned_bytes: byte_cost * bytes.len() as u64,
    }
}

#[cfg(test)]
thread_local! {
    /// How often an image was read whole, for `gltf_inspect`: that is work for the
    /// whole image, and many textures can share one.
    pub static WALKS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

#[cfg(test)]
pub mod fixtures {
    /// A JPEG header with this many scans of all its colours. There are no pixels in it.
    pub fn jpeg(width: u16, height: u16, colours: u8, scans: usize) -> Vec<u8> {
        let segment = |kind: u8, data: &[u8]| [&[0xff, kind][..], &(data.len() as u16 + 2).to_be_bytes(), data].concat();
        let [w, h] = [width.to_be_bytes(), height.to_be_bytes()];
        let frame: Vec<u8> = (1..=colours).flat_map(|id| [id, 0x11, 0]).collect();
        let scan: Vec<u8> = (1..=colours).flat_map(|id| [id, 0]).collect();
        [
            vec![0xff, 0xd8],
            segment(0xc2, &[&[8, h[0], h[1], w[0], w[1], colours][..], &frame].concat()),
            segment(0xda, &[&[colours][..], &scan, &[0, 0, 0]].concat()).repeat(scans),
            vec![0xff, 0xd9],
        ]
        .concat()
    }
}

#[cfg(test)]
#[path = "image_inspect_tests.rs"]
mod image_inspect_tests;
