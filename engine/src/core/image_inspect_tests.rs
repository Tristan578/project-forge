use super::*;
use crate::core::deflate_work::fixtures::{empty_block, stream};
use crate::core::deflate_work::{BLOCK_COST, BYTE_COST, CODE_COST, UNKNOWN_COST};
use crate::core::gltf_inspect::MAX_PIXELS;

fn chunk(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
    let body = [kind, data].concat();
    let mut crc = u32::MAX;
    for byte in &body {
        crc ^= u32::from(*byte);
        for _ in 0..8 {
            crc = if crc & 1 == 1 { crc >> 1 ^ 0xedb8_8320 } else { crc >> 1 };
        }
    }
    [&(data.len() as u32).to_be_bytes()[..], &body, &(!crc).to_be_bytes()].concat()
}

/// A PNG without pixels: only what comes before them is read here.
fn png(width: u32, height: u32, bits: u8, before_pixels: &[u8]) -> Vec<u8> {
    let header = [&width.to_be_bytes()[..], &height.to_be_bytes(), &[bits, 2, 0, 0, 0]].concat();
    [PNG_SIGNATURE, &chunk(b"IHDR", &header), before_pixels, &chunk(b"IDAT", b"none"), &chunk(b"IEND", b"")].concat()
}

fn code(bytes: &[u8], mime_type: &str) -> &'static str {
    inspect_image(bytes, mime_type).unwrap_err().code
}

#[test]
fn the_pixels_are_counted_by_the_memory_they_take() {
    let pixels = |bits| inspect_image(&png(30, 20, bits, b""), "image/png").map(|size| (size.pixels, size.scanned));
    assert_eq!(pixels(8), Ok((600, 0)));
    assert_eq!(pixels(16), Ok((1200, 0)));
}

/// A grey image of this size is about 2 MB as a file, and 6.4 GB in memory.
#[test]
fn an_image_that_is_too_large_is_refused() {
    assert!(inspect_image(&png(MAX_IMAGE_SIDE, MAX_IMAGE_SIDE, 8, b""), "image/png").is_ok());
    let refusal = inspect_image(&png(40_000, 40_000, 8, b""), "image/png").unwrap_err();
    assert_eq!(refusal.code, "image_side");
    assert!(refusal.text.contains("40000 x 40000 pixels. The most is 8192"), "{}", refusal.text);
}

#[test]
fn a_colour_profile_that_could_fill_the_memory_is_refused() {
    let profile = |size: u32| {
        let mut data = b"p\0\0".to_vec();
        data.resize(size as usize, 0);
        [chunk(b"tEXt", b"a\0b"), chunk(b"iCCP", &data)].concat()
    };
    assert_eq!(code(&png(1, 1, 8, &profile(MAX_COLOUR_PROFILE + 1)), "image/png"), "colour_profile");
    assert!(inspect_image(&png(1, 1, 8, &profile(MAX_COLOUR_PROFILE)), "image/png").is_ok());
    let unpacks_to = |size: usize| {
        let data = [b"p\0\0".to_vec(), fdeflate::compress_to_vec(&vec![0; size])].concat();
        assert!(data.len() < MAX_COLOUR_PROFILE as usize);
        png(1, 1, 8, &chunk(b"iCCP", &data))
    };
    assert_eq!(code(&unpacks_to(MAX_UNPACKED_PROFILE + 1), "image/png"), "colour_profile");
    assert!(inspect_image(&unpacks_to(MAX_UNPACKED_PROFILE), "image/png").is_ok());
    // An ordinary one of 3 KB does not keep 400 small textures from being used together.
    assert!(work_of(&unpacks_to(3144)).unwrap().opening * 400 < MAX_IMAGE_BYTES / 4);
}

fn cost(bytes: &[u8]) -> u64 {
    work_of(bytes).unwrap().opening - bytes.len() as u64
}

#[test]
fn each_chunk_of_a_png_costs_something() {
    let plain = cost(&png(1, 1, 8, b""));
    assert_eq!(cost(&png(1, 1, 8, &chunk(b"tEXt", b"").repeat(10))), plain + 10 * CHUNK_COST);
    // Compressed pixels can be blocks without content, and a block can go on in the next chunk.
    let blocks = stream(|bits| (0..100).for_each(|at| empty_block(bits, at == 99)));
    let pixels: Vec<u8> = blocks.chunks(50).flat_map(|part| chunk(b"IDAT", part)).collect();
    let chunks = blocks.len().div_ceil(50) as u64;
    assert!(cost(&png(1, 1, 8, &pixels)) >= chunks * PIXEL_CHUNK_COST + 100 * BLOCK_COST);
    assert!(cost(&png(1, 1, 8, &pixels)) < plain + chunks * PIXEL_CHUNK_COST + 103 * BLOCK_COST);
    // The decoder reads the first profile, and none after the pixels.
    let profile = chunk(b"iCCP", &[b"p\0\0".to_vec(), fdeflate::compress_to_vec(&[1; 500])].concat());
    let with_one = cost(&png(1, 1, 8, &profile));
    assert!(with_one > plain + CHUNK_COST + 500);
    assert_eq!(cost(&png(1, 1, 8, &profile.repeat(2))), with_one + CHUNK_COST);
    assert_eq!(cost(&png(1, 1, 8, &[&pixels[..], &profile].concat())), cost(&png(1, 1, 8, &pixels)) + CHUNK_COST);
    // One that cannot be unpacked costs what it could have been.
    let broken = [&chunk(b"iCCP", b"p\0\0abc")[..11], b"p\0\0"].concat();
    assert!(cost(&png(1, 1, 8, &broken)) > MAX_UNPACKED_PROFILE as u64);
}

/// Without segments that are cut short, and with bytes between them that the decoder skips.
#[test]
fn no_marker_of_a_jpeg_is_missed() {
    let jpeg = |segments: &[u8]| [b"\xff\xd8", segments].concat();
    let markers = |segments: &[u8]| (cost(&jpeg(segments)) / MARKER_COST) - 1;
    let empty = b"\xff\xfe\0\x02";
    assert_eq!(markers(&empty.repeat(10)), 10);
    assert_eq!(markers(&[empty, &b"stray"[..], b"\xff\xff\xff", &empty[1..], b"\xff\0", empty].concat()), 3);
    assert_eq!(markers(b"\xff"), 0);
    // 65,535 bytes of tables, whatever is in them, and also when they are cut short.
    assert!(cost(&jpeg(b"\xff\xc4\xff\xfd")) >= 3854 * TABLE_COST);
}

/// 5 MB of these froze the tab for over a minute.
#[test]
fn incomplete_xmp_segments_cost_their_square() {
    let mut data = b"http://ns.adobe.com/xmp/extension/\0".to_vec();
    data.extend([b'a'; 40]);
    let segment = [&[0xff, 0xe1][..], &(data.len() as u16 + 2).to_be_bytes(), &data].concat();
    let with = |count: usize, others: usize| {
        let mut bytes = fixtures::jpeg(8, 8, 1, 1);
        let more = [b"?".to_vec(), segment.repeat(count), b"\xff\xfe\0\x02".repeat(others)].concat();
        bytes.splice(2..2, more);
        bytes
    };
    // As many as a photo with a depth map of 10 MB has.
    assert!(inspect_image(&with(160, 1000), "image/jpeg").is_ok());
    assert_eq!(code(&with(16_000, 0), "image/jpeg"), "image_parts");
    assert_eq!(code(&with(1000, 200_000), "image/jpeg"), "image_parts");
}

/// 99 scans of 10 bytes each went over 67 million pixels for 20 seconds.
#[test]
fn an_image_that_is_gone_over_too_often_is_refused() {
    // As the usual encoders do: 10 scans, 14 colours. Here there are 15.
    let scanned = |width, height, scans| {
        let jpeg = fixtures::jpeg(width, height, 3, scans);
        let size = inspect_image(&jpeg, "image/jpeg").unwrap();
        assert_eq!(size.pixels, u64::from(width) * u64::from(height));
        size.scanned - PROGRESSIVE_BYTE_COST * jpeg.len() as u64
    };
    assert_eq!(scanned(8192, 8192, 5), 15 << 26);
    // The decoder goes over whole blocks: 1 pixel is as much as 32.
    assert_eq!(scanned(1, 8192, 5), 15 * 32 * 8192);
    assert_eq!(scanned(33, 1, 5), 15 * 64 * 32);
    assert_eq!(code(&fixtures::jpeg(8192, 8192, 3, 11), "image/jpeg"), "image_parts");
    assert!(inspect_image(&fixtures::jpeg(1024, 1024, 3, 99), "image/jpeg").is_ok());
}

#[test]
fn what_is_not_an_image_of_its_type_is_refused() {
    for (bytes, mime_type) in [
        (png(1, 1, 8, b""), "image/jpeg"),
        (b"\xff\xd8\xff\xe0".to_vec(), "image/jpeg"),
        (b"\xff\xd8\xff".to_vec(), "image/png"),
        (PNG_SIGNATURE.to_vec(), "image/png"),
        (Vec::new(), "image/png"),
    ] {
        assert_eq!(code(&bytes, mime_type), "image_damaged");
    }
}

/// The bytes of a JPEG can hold 4 values each, and an ordinary one does more for each.
#[test]
fn the_bytes_of_a_jpeg_count_for_its_scans() {
    let jpeg = fixtures::jpeg(8, 8, 1, 1);
    let mut longer = jpeg.clone();
    longer.splice(jpeg.len() - 2..jpeg.len() - 2, [0; 1000]);
    let scanned = |bytes: &[u8]| inspect_image(bytes, "image/jpeg").unwrap().scanned;
    assert_eq!(scanned(&longer) - scanned(&jpeg), 1000 * PROGRESSIVE_BYTE_COST);
    longer[3] = 0xc0;
    let ordinary = scanned(&longer);
    assert_eq!(ordinary, 32 * 32 + JPEG_BYTE_COST * longer.len() as u64);
    // Four of 4,096 x 4,096 in the best quality, in a file of 48 MB.
    assert!(4 * 3 * 4096 * 4096 + JPEG_BYTE_COST * 48_000_000 < MAX_SCANNED);
    assert!(4 * 14 * 4096 * 4096 + PROGRESSIVE_BYTE_COST * 48_000_000 < MAX_SCANNED);
}

/// All images of one accepted model together may take 15 seconds, in a native build with the
/// settings of the release. This compares the slowest file that was found for each cost with
/// the time that is charged for it. When a cost or a decoder changes, measure again.
#[test]
fn no_accepted_model_takes_longer_than_15_seconds() {
    // Nanoseconds that were measured, and the cost. Going through the codes is included.
    let slowest = |measured: &[(f64, u64)]| measured.iter().map(|(time, cost)| time / *cost as f64).fold(0.0, f64::max);
    let opening = slowest(&[
        (79.0, MARKER_COST),
        (11.0, XMP_STEP),
        (3000.0, TABLE_COST),
        (1280.0, CHUNK_COST),
        (121.0, PIXEL_CHUNK_COST),
        // A block without content, whose pixels have 63 codes of 6 bits and 63 of 12: 20 us in
        // the decoder, and 10 here.
        (30_000.0, BLOCK_COST + CODE_COST),
        // A code of 8 bits. Shorter ones take less for each code. The bytes of a file count 1.
        (19.0, 1 + BYTE_COST + CODE_COST),
        // Such blocks again, in 14 bytes each.
        (1400.0, UNKNOWN_COST),
    ]);
    // Over all pixels of 2,048 x 2,048 again: without values, and with as many as fit in 16
    // bytes for each 64 pixels.
    let scanning = slowest(&[
        (2.6 * 64.0, 64),
        (137.7 * 16.0, 64 + 16 * JPEG_BYTE_COST),
        (49.7 * 16.0, 64 + 16 * PROGRESSIVE_BYTE_COST),
    ]);
    // A PNG with 8 bits that is interlaced and repeats 3 bytes at a time, and a JPEG.
    for (measured, charged) in
        [(opening, OPENING_TIME), (scanning, SCAN_TIME), (83.6, PNG_PIXEL_TIME), (38.5, JPEG_PIXEL_TIME)]
    {
        assert!(measured <= charged as f64 / 10.0, "{measured} {charged}");
        assert!(measured > charged as f64 / 12.0, "{measured} {charged}: this could be lower");
    }
    // All of them count for the one limit, so a model takes no longer than that.
    assert_eq!(MAX_DECODING, 15 * 10_000_000_000);
}

/// By the same figures: number, millions of bytes, colours that are scanned (0 for a PNG).
#[test]
fn ordinary_models_stay_within_the_limits() {
    let model = |images: &[(u64, u64, u64)]| {
        let [mut opening, mut pixels, mut scanned, mut time] = [0; 4];
        for (count, bytes, colours) in images {
            let bytes = bytes * 1_000_000;
            // Each code of a PNG has 5 bits, and each table is for 16,000 codes, as zlib does it.
            let codes = bytes * 8 / 5;
            let is_png = *colours == 0;
            let open = if is_png { bytes * (1 + BYTE_COST) + codes * CODE_COST + codes / 16_000 * BLOCK_COST } else { bytes };
            let byte_cost = if *colours == 3 { JPEG_BYTE_COST } else { PROGRESSIVE_BYTE_COST };
            let scan = if is_png { 0 } else { colours * 4096 * 4096 + bytes * byte_cost };
            opening += count * open;
            pixels += count * 4096 * 4096;
            scanned += count * scan;
            let pixel_time = if is_png { PNG_PIXEL_TIME } else { JPEG_PIXEL_TIME };
            time += count * (open * OPENING_TIME + scan * SCAN_TIME + 4096 * 4096 * pixel_time);
        }
        opening <= MAX_IMAGE_BYTES && pixels <= MAX_PIXELS && scanned <= MAX_SCANNED && time <= MAX_DECODING
    };
    // All are 4,096 x 4,096. Four detailed PNG images, and eight that are less so.
    assert!(model(&[(4, 16, 0)]));
    assert!(model(&[(8, 6, 0)]));
    // Eight ordinary JPEG images, and four progressive ones.
    assert!(model(&[(8, 5, 3)]));
    assert!(model(&[(4, 10, 14)]));
    // Colours as JPEG, and what must be exact as PNG.
    assert!(model(&[(4, 4, 3), (4, 8, 0)]));
    assert!(model(&[(4, 3, 14), (4, 8, 0)]));
    // Too much of everything.
    assert!(!model(&[(4, 10, 14), (4, 16, 0)]));
}
