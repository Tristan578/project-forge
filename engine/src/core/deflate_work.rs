//! What unpacking compressed pixels takes, found without unpacking them.
//!
//! A block can bring its own tables and then no content: 15 bytes that take the decoder 20 us,
//! 200 times as long as ordinary pixels. How many there are cannot be seen from the size of
//! the data or of the image, so this goes through all codes. It writes nothing, and follows
//! `fdeflate` 0.3.7. What it cannot follow it does not guess, but counts as the worst.
//! The server has the same in `deflateWork.ts`, which comes with #10565.

/// Each byte. This and the others are the time to read this many bytes.
pub const BYTE_COST: u64 = 1;
/// Each code. Going through them here takes longer than in the decoder.
pub const CODE_COST: u64 = 8;
/// A block with its own tables, and any other. The slowest tables have 64 codes of 6 bits: the decoder prepares every pair of them.
pub const BLOCK_COST: u64 = 16384;
pub const PLAIN_BLOCK_COST: u64 = 64;
/// Each byte that may hold any number of blocks.
pub const UNKNOWN_COST: u64 = 1024;

/// The cost of a zlib stream. The count ends when it is more than `most`.
pub fn cost_of(stream: &[u8], most: u64) -> u64 {
    Walk::new(stream, most).run()
}

struct Walk<'a> {
    bits: Bits<'a>,
    /// The codes of the pixels and lengths, and those of the distances.
    own: [Codes; 2],
    fixed: [Codes; 2],
    cost: u64,
    most: u64,
}

impl<'a> Walk<'a> {
    fn new(stream: &'a [u8], most: u64) -> Self {
        let mut walk = Walk {
            // Two bytes say how it is compressed.
            bits: Bits { bytes: stream, at: 2, buffer: 0, held: 0 },
            own: Default::default(),
            fixed: Default::default(),
            cost: BYTE_COST * stream.len() as u64,
            most,
        };
        let mut lengths = [8; 288];
        lengths[144..256].fill(9);
        lengths[256..280].fill(7);
        walk.fixed[0].set(&lengths);
        walk.fixed[1].set(&[5; 30]);
        walk
    }

    fn run(&mut self) -> u64 {
        loop {
            match self.block() {
                Some(false) => {}
                // The decoder does not read what follows the last block.
                Some(true) => return self.cost,
                None => {
                    let rest = self.bits.bytes.len().saturating_sub(self.bits.at);
                    return self.cost.saturating_add(UNKNOWN_COST * rest as u64);
                }
            }
        }
    }

    /// Whether it was the last one. `None` when it cannot be read, or the cost is too much.
    fn block(&mut self) -> Option<bool> {
        let bits = &mut self.bits;
        let last = bits.take(1)? == 1;
        let [codes, distances] = match bits.take(2)? {
            0 => {
                self.cost += PLAIN_BLOCK_COST;
                bits.skip_stored()?;
                return (self.cost <= self.most).then_some(last);
            }
            1 => {
                self.cost += PLAIN_BLOCK_COST;
                &self.fixed
            }
            2 => {
                self.cost += BLOCK_COST;
                read_tables(bits, &mut self.own)?;
                &self.own
            }
            _ => return None,
        };
        while self.cost <= self.most {
            self.cost += CODE_COST;
            match codes.next(bits)? {
                0..=255 => {}
                256 => return Some(last),
                length => {
                    self.cost += CODE_COST;
                    bits.take(*LENGTH_BITS.get(usize::from(length) - 257)?)?;
                    let distance = distances.next(bits)?;
                    // Two codes for each number of bits, from the fifth on.
                    bits.take((u32::from(distance) / 2).saturating_sub(1))?;
                }
            }
        }
        None
    }
}

/// The bits that follow the code of a length.
const LENGTH_BITS: [u32; 29] = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];

fn read_tables(bits: &mut Bits, [codes, distances]: &mut [Codes; 2]) -> Option<()> {
    const ORDER: [usize; 19] = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
    let count = bits.take(5)? as usize + 257;
    let all = count + bits.take(5)? as usize + 1;
    if count > 286 || all - count > 30 {
        return None;
    }
    let mut lengths = [0_u8; 316];
    for place in &ORDER[..bits.take(4)? as usize + 4] {
        lengths[*place] = bits.take(3)? as u8;
    }
    codes.set(&lengths[..19])?;
    lengths.fill(0);
    let mut at = 0;
    while at < all {
        let (value, times) = match codes.next(bits)? {
            16 => (lengths[at.checked_sub(1)?], bits.take(2)? + 3),
            17 => (0, bits.take(3)? + 3),
            18 => (0, bits.take(7)? + 11),
            length => (length as u8, 1),
        };
        let end = at + times as usize;
        lengths[..all].get_mut(at..end)?.fill(value);
        at = end;
    }
    codes.set(&lengths[..count])?;
    distances.set(&lengths[count..all])
}

struct Bits<'a> {
    bytes: &'a [u8],
    /// The next byte that is not in `buffer`.
    at: usize,
    buffer: u64,
    held: u32,
}

impl Bits<'_> {
    /// Up to 15 bits can be looked at after this, with zeros after the end.
    fn fill(&mut self) {
        if let Some(next) = self.bytes.get(self.at..).and_then(|rest| rest.first_chunk()) {
            // What does not fit is read again the next time, and is then the same.
            self.buffer |= u64::from_le_bytes(*next) << self.held;
            let count = (63 - self.held) / 8;
            self.at += count as usize;
            self.held += count * 8;
            return;
        }
        while let (Some(byte), ..=55) = (self.bytes.get(self.at), self.held) {
            self.buffer |= u64::from(*byte) << self.held;
            self.at += 1;
            self.held += 8;
        }
    }

    fn take(&mut self, count: u32) -> Option<u32> {
        if self.held < count {
            self.fill();
        }
        self.held = self.held.checked_sub(count)?;
        let taken = self.buffer & ((1 << count) - 1);
        self.buffer >>= count;
        Some(taken as u32)
    }

    /// Goes on after a block that is not compressed.
    fn skip_stored(&mut self) -> Option<()> {
        self.take(self.held % 8)?;
        let length = self.take(16)?;
        if self.take(16)? != length ^ 0xffff {
            return None;
        }
        // Back to the bytes that are only looked at.
        self.at = self.at - self.held as usize / 8 + length as usize;
        (self.buffer, self.held) = (0, 0);
        (self.at <= self.bytes.len()).then_some(())
    }
}

/// Codes up to this long are found in one step.
const SHORT: u32 = 9;

/// A set of Huffman codes.
struct Codes {
    /// By the next bits: a symbol, and the length of its code in the lowest 4 bits. 0 is none.
    short: [u16; 1 << SHORT],
    /// How many codes there are of each length.
    counts: [u16; 16],
    /// In the order of their codes.
    symbols: [u16; 288],
}

impl Default for Codes {
    fn default() -> Self {
        Self { short: [0; 1 << SHORT], counts: [0; 16], symbols: [0; 288] }
    }
}

impl Codes {
    /// `None` when there are more codes than can be told apart. Fewer are allowed: with one
    /// distance, half of them have no meaning.
    fn set(&mut self, lengths: &[u8]) -> Option<()> {
        self.counts = [0; 16];
        for length in lengths {
            self.counts[usize::from(*length)] += 1;
        }
        self.counts[0] = 0;
        let (mut next_code, mut next_place) = ([0_u32; 16], [0_u16; 16]);
        for length in 1..16 {
            next_code[length] = (next_code[length - 1] + u32::from(self.counts[length - 1])) << 1;
            next_place[length] = next_place[length - 1] + self.counts[length - 1];
            if next_code[length] + u32::from(self.counts[length]) > 1 << length {
                return None;
            }
        }
        self.short.fill(0);
        for (symbol, length) in lengths.iter().enumerate().filter(|(_, length)| **length > 0) {
            let bits = usize::from(*length);
            self.symbols[usize::from(next_place[bits])] = symbol as u16;
            next_place[bits] += 1;
            if bits as u32 <= SHORT {
                // The first bit of a code is the lowest in the buffer.
                let first = next_code[bits].reverse_bits() >> (32 - bits);
                let mut place = first as usize;
                while let Some(entry) = self.short.get_mut(place) {
                    *entry = (symbol as u16) << 4 | u16::from(*length);
                    place += 1 << bits;
                }
            }
            next_code[bits] += 1;
        }
        Some(())
    }

    fn next(&self, bits: &mut Bits) -> Option<u16> {
        if bits.held < 15 {
            bits.fill();
        }
        let entry = self.short[bits.buffer as usize & ((1 << SHORT) - 1)];
        if entry != 0 {
            bits.take(u32::from(entry & 15))?;
            return Some(entry >> 4);
        }
        // `first` is the first code of each length, `place` its place among the symbols.
        let (mut code, mut first, mut place) = (0_u32, 0_u32, 0_u32);
        for length in 1..16 {
            code |= (bits.buffer >> (length - 1)) as u32 & 1;
            let count = u32::from(self.counts[length]);
            if code < first + count {
                bits.take(length as u32)?;
                return Some(self.symbols[(place + code - first) as usize]);
            }
            place += count;
            first = (first + count) << 1;
            code <<= 1;
        }
        None
    }
}

#[cfg(test)]
#[path = "deflate_work_tests.rs"]
mod deflate_work_tests;

#[cfg(test)]
pub mod fixtures {
    pub struct BitWriter {
        bytes: Vec<u8>,
        /// How many bits of the last byte are used.
        used: u32,
    }

    impl BitWriter {
        /// The lowest bit of `value` first.
        pub fn add(&mut self, value: u32, count: u32) {
            for at in 0..count {
                if self.used == 8 {
                    self.used = 0;
                    self.bytes.push(0);
                }
                *self.bytes.last_mut().unwrap() |= ((value >> at & 1) as u8) << self.used;
                self.used += 1;
            }
        }

        pub fn align(&mut self) {
            self.used = 8;
        }
    }

    /// A zlib stream without its checksum, which the decoder of PNG files does not read.
    pub fn stream(write: impl FnOnce(&mut BitWriter)) -> Vec<u8> {
        let mut bits = BitWriter { bytes: vec![0x78, 0x01], used: 8 };
        write(&mut bits);
        [bits.bytes, vec![0; 4]].concat()
    }

    /// 12 bytes: two pixels and two distances with a code of 1 bit each, and no pixels.
    pub fn empty_block(bits: &mut BitWriter, last: bool) {
        bits.add(u32::from(last) | 2 << 1, 3);
        bits.add(1 << 5 | 14 << 10, 14);
        for symbol in [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1] {
            bits.add(match symbol { 18 => 1, 0 | 1 => 2, _ => 0 }, 3);
        }
        // The code for 0 and the one for the end have 1 bit, and the 255 between them none.
        bits.add(0b11, 2);
        bits.add(127 << 1, 8);
        bits.add((117 - 11) << 1, 8);
        bits.add(0b11_1111, 6);
        bits.add(1, 1);
    }
}
