use super::*;
use fixtures::*;

/// The cost without that of the bytes.
fn work(stream: &[u8]) -> u64 {
    cost_of(stream, u64::MAX) - BYTE_COST * stream.len() as u64
}

/// Adler-32, for short data.
fn checksum(data: &[u8]) -> u32 {
    let (sum, sums) = data.iter().fold((1, 0), |(sum, sums), byte| (sum + u32::from(*byte), sums + sum + u32::from(*byte)));
    sums << 16 | sum
}

#[test]
fn every_block_is_counted() {
    assert_eq!(work(&stream(|bits| (0..1000).for_each(|at| empty_block(bits, at == 999)))), 1000 * (BLOCK_COST + CODE_COST));
    // Not compressed, and with the usual codes: an `A`, 3 times the byte before it, the end.
    let others = stream(|bits| {
        bits.add(0, 3);
        bits.align();
        [3, 0, 0xfc, 0xff, 1, 2, 3].iter().for_each(|byte| bits.add(*byte, 8));
        bits.add(0b011, 3);
        bits.add(u32::from(0x71_u8.reverse_bits()), 8);
        bits.add(0b100_0000, 7);
        bits.add(0, 5);
        bits.add(0, 7);
    });
    let pixels = [1, 2, 3, b'A', b'A', b'A', b'A'];
    let mut whole = others.clone();
    whole.splice(others.len() - 4.., checksum(&pixels).to_be_bytes());
    assert_eq!(fdeflate::decompress_to_vec(&whole).unwrap(), pixels);
    assert_eq!(work(&others), 2 * PLAIN_BLOCK_COST + 4 * CODE_COST);
}

/// The codes of an encoder, of all lengths and with all kinds of distances.
#[test]
fn ordinary_pixels_are_followed_to_their_end() {
    let mut seed = 1_u32;
    let pixels: Vec<u8> = (0..300_000_u32)
        .map(|at| {
            seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12345);
            let noise = (seed >> 16).trailing_zeros().min(15) as u8;
            if at / 500 % 3 == 0 { (at % 500) as u8 } else { noise * noise }
        })
        .collect();
    let compressed = fdeflate::compress_to_vec(&pixels);
    let cost = work(&compressed);
    assert!(cost > BLOCK_COST && cost < BLOCK_COST + CODE_COST * pixels.len() as u64, "{cost}");
    // What follows the end is not read by the decoder.
    assert_eq!(work(&[&compressed[..], &[0; 1000]].concat()), cost);
    assert_eq!(ends(&compressed), (compressed.len(), compressed.len()));
}

/// Where the decoder stops in a whole stream, and where this does, with the 4 bytes after it.
fn ends(stream: &[u8]) -> (usize, usize) {
    let (mut decoder, mut pixels) = (fdeflate::Decompressor::new(), vec![0; 1 << 20]);
    let (read, _) = decoder.read(stream, &mut pixels, 0, true).unwrap();
    assert!(decoder.is_done());
    let mut walk = Walk::new(stream, u64::MAX);
    walk.run();
    (read, walk.bits.at - walk.bits.held as usize / 8 + 4)
}

/// `fdeflate` writes only runs of the byte before. This is from zlib at level 9, and repeats
/// rows from up to 29,000 bytes before.
#[test]
fn long_distances_are_followed_too() {
    use base64::Engine as _;
    let stream = base64::prelude::BASE64_STANDARD.decode("\
    eNrt3UGKa0EIhWGPcAbOXII7dendVnbw4DXdg/+DhJtEqwoyuYJyU6XdHWtjJrasjjOe8K7b3opRlnpctRfjmezWKqc3NmoyHfZ0\
    v9i81G3P9nRcgDNVIb1Il7LvlQEAAADgz6u8GqB3dXf9ryBQvULhbvojr4jYu+q5IEdJVTl1d/revHqi5QvQ1EZPRbrzs8DVEFZc\
    SZCurr7Coi7hqpDR1RWtkVWdP1an8J8CAAAAAAAAAAAAAAAAAAAAAP6C0paiIjR6ze+pTadmXiO//Lroq3d6pN7Xe9+VLrtfx73a\
    U9HZdZ9lh+e+1iflNem/tv030HspGe2syfDlza8MCXwBAAAAAAAAAAAAAAAAAAAAAAAAAPAf5C89fPN266x7j+jMrLo15Y3stfs2\
    ni6HOm/P6ly9IbsaxxsTzLhT3yp6R7mzbK41o/oM+W2Ey1mf1L1f5030lULv0UH/PIr4DVmMyl4=\
").unwrap();
    assert_eq!(ends(&stream), (stream.len(), stream.len()));
    assert!(work(&stream) < BLOCK_COST + 1000 * CODE_COST);
}

#[test]
fn what_cannot_be_followed_counts_as_the_worst() {
    let mut broken = stream(|bits| empty_block(bits, false));
    let first = work(&broken);
    broken.extend([0xff; 1000]);
    assert!(work(&broken) > first + 990 * UNKNOWN_COST);
    for stream in [&b""[..], b"x", b"\x78\x01", b"none"] {
        assert!(cost_of(stream, u64::MAX) < 10_000);
    }
}

#[test]
fn the_count_ends_when_it_is_too_much() {
    let blocks = stream(|bits| (0..1000).for_each(|at| empty_block(bits, at == 999)));
    assert!(cost_of(&blocks, 100_000) > 100_000);
    assert!(cost_of(&blocks, 20_000_000) < 20_000_000);
}
