use super::*;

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
    assert_eq!(inspect_image(&png(30, 20, 8, b""), "image/png"), Ok(Size { pixels: 600, scanned: 0 }));
    assert_eq!(inspect_image(&png(30, 20, 16, b""), "image/png"), Ok(Size { pixels: 1200, scanned: 0 }));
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
    assert!(opening_cost(&unpacks_to(3144)).unwrap() * 400 < MAX_IMAGE_BYTES / 4);
}

fn cost(bytes: &[u8]) -> u64 {
    opening_cost(bytes).unwrap() - bytes.len() as u64
}

#[test]
fn each_chunk_of_a_png_costs_something() {
    let plain = cost(&png(1, 1, 8, b""));
    assert_eq!(cost(&png(1, 1, 8, &chunk(b"tEXt", b"").repeat(10))), plain + 10 * CHUNK_COST);
    // Compressed pixels can be blocks without content.
    let pixels = chunk(b"IDAT", &[0; 100]);
    assert_eq!(cost(&png(1, 1, 8, &pixels)), plain + PIXEL_CHUNK_COST + 100 * PIXEL_BYTE_COST);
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
    assert_eq!(
        inspect_image(&fixtures::jpeg(8192, 8192, 3, 5), "image/jpeg"),
        Ok(Size { pixels: 1 << 26, scanned: 15 << 26 })
    );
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
