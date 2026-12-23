//! Reads the size of an image before it is decoded.
//!
//! Bevy decodes without a limit (`Image::from_buffer` calls `no_limits`), and a PNG of
//! 32 KB can need 1 GB. The web build has 4 GB at most, and running out ends the engine.

use std::io::Cursor;

use image::{ImageDecoder, ImageFormat, ImageReader};

/// The longest side of an image: what a WebGPU device must accept at least.
pub const MAX_IMAGE_SIDE: u32 = 8192;
/// A colour profile in a PNG is decompressed whole, to about 1,000 times its size.
pub const MAX_COLOUR_PROFILE: u32 = 1 << 18;
/// Deflate makes data at most this much smaller.
const MOST_COMPRESSION: u64 = 1032;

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

/// Refuse an image that cannot be decoded safely. `mime_type` is `image/png` or `image/jpeg`.
///
/// Returns its pixels, with 16-bit ones counted twice because they take twice the memory.
pub fn inspect_image(bytes: &[u8], mime_type: &str) -> Result<u64, Refusal> {
    let format = if mime_type == "image/png" { ImageFormat::Png } else { ImageFormat::Jpeg };
    if format == ImageFormat::Png && png_profile_size(bytes) > MAX_COLOUR_PROFILE {
        return refuse("colour_profile", "an image holds a very large colour profile. Save it without one");
    }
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
    Ok(u64::from(width) * u64::from(height) * bytes_per_channel)
}

/// What has to be read and unpacked before the pixels, each time the image is opened.
/// This opens nothing.
pub fn bytes_to_read(bytes: &[u8]) -> u64 {
    bytes.len() as u64 + u64::from(png_profile_size(bytes)) * MOST_COMPRESSION
}

/// The compressed size of the largest `iCCP` chunk before the pixels.
fn png_profile_size(bytes: &[u8]) -> u32 {
    let mut rest = bytes.strip_prefix(PNG_SIGNATURE).unwrap_or_default();
    let mut largest = 0;
    while let Some((head, after)) = rest.split_first_chunk::<8>() {
        let [a, b, c, d, kind @ ..] = *head;
        let length = u32::from_be_bytes([a, b, c, d]);
        match &kind {
            b"IDAT" => break,
            b"iCCP" => largest = largest.max(length),
            _ => {}
        }
        // Its checksum takes 4 bytes.
        rest = after.get(length as usize..).and_then(|rest| rest.get(4..)).unwrap_or_default();
    }
    largest
}

#[cfg(test)]
#[path = "image_inspect_tests.rs"]
mod image_inspect_tests;
