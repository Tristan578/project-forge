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
    assert_eq!(inspect_image(&png(30, 20, 8, b""), "image/png"), Ok(600));
    assert_eq!(inspect_image(&png(30, 20, 16, b""), "image/png"), Ok(1200));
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
    let most = png(1, 1, 8, &profile(MAX_COLOUR_PROFILE));
    assert!(inspect_image(&most, "image/png").is_ok());
    // It is unpacked each time the image is opened.
    // Five chunks: the header, two, the pixels and the end.
    assert_eq!(bytes_to_read(&most), most.len() as u64 + 1032 * u64::from(MAX_COLOUR_PROFILE) + 5 * PART_COST);
    assert_eq!(bytes_to_read(b"\xff\xd8\xff"), 3);
}

/// The decoder of 48 MB takes 9 times as long when a PNG holds them in empty chunks, and 17
/// times when a JPEG does in empty segments.
#[test]
fn each_part_of_an_image_costs_something() {
    let cost = |bytes: &[u8]| bytes_to_read(bytes) - bytes.len() as u64;
    let empty = chunk(b"tEXt", b"");
    // The header, the pixels and the end are the others. An `IDAT` can be empty too.
    assert_eq!(cost(&png(1, 1, 8, &empty.repeat(10))), 13 * PART_COST);
    assert_eq!(cost(&png(1, 1, 8, &chunk(b"IDAT", b"").repeat(10))), 13 * PART_COST);
    // A profile after the pixels is not read.
    assert_eq!(cost(&png(1, 1, 8, &[chunk(b"IDAT", b""), chunk(b"iCCP", b"p\0\0abc")].concat())), 5 * PART_COST);

    let jpeg = |segments: &[u8]| [b"\xff\xd8", segments, b"\xff\xda\0\x02pixels\xff\0\xff\xfe\0\x02"].concat();
    assert_eq!(cost(&jpeg(b"")), 0);
    assert_eq!(cost(&jpeg(&b"\xff\xfe\0\x02".repeat(10))), 10 * PART_COST);
    // With content, one without a length, and one that fills up space.
    assert_eq!(cost(&jpeg(b"\xff\xfe\0\x05abc\xff\xd0\xff\xff\xfe\0\x02")), 4 * PART_COST);
    for broken in [&b"\xff\xfe\0\0"[..], b"\xff\xfe\xff\xff", b"\xff\xfe", b"\xff", b"abc"] {
        assert!(cost(&[b"\xff\xd8", broken].concat()) <= PART_COST);
    }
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
