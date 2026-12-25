/**
 * What unpacking compressed pixels takes the engine, found without unpacking them (#10565).
 *
 * The same as `engine/src/core/deflate_work.rs`, which says why. `node:zlib` does not tell
 * how many blocks a stream has.
 */

/** The time to read this many bytes, named as in the engine. A test compares them. */
export const DEFLATE_COSTS = {
  BYTE_COST: 1,
  CODE_COST: 8,
  /** A block with its own tables, and any other. */
  BLOCK_COST: 16384,
  PLAIN_BLOCK_COST: 64,
  /** Each byte that may hold any number of blocks. */
  UNKNOWN_COST: 1024,
} as const;
const { BYTE_COST, CODE_COST, BLOCK_COST, PLAIN_BLOCK_COST, UNKNOWN_COST } = DEFLATE_COSTS;

/** What the walk throws when it cannot go on. */
const STOP = Symbol('stop');
const stop = (): never => { throw STOP; };

/** The cost of a zlib stream. The count ends when it is more than `most`. */
export function deflateCost(stream: Uint8Array, most: number): number {
  const bits = new Bits(stream);
  const [own, fixed] = [[new Codes(), new Codes()], [new Codes(), new Codes()]] as const;
  fixed[0].set(Uint8Array.from({ length: 288 }, (_, symbol) => (symbol < 144 || symbol >= 280 ? 8 : symbol < 256 ? 9 : 7)));
  fixed[1].set(new Uint8Array(30).fill(5));
  let cost = BYTE_COST * stream.length;
  try {
    for (let last = false; !last;) {
      last = bits.take(1) === 1;
      const kind = bits.take(2);
      if (kind === 3) stop();
      cost += kind === 2 ? BLOCK_COST : PLAIN_BLOCK_COST;
      if (kind === 0) {
        bits.skipStored();
        if (cost > most) stop();
        continue;
      }
      if (kind === 2) readTables(bits, own[0], own[1]);
      const [codes, distances] = kind === 2 ? own : fixed;
      for (;;) {
        if (cost > most) stop();
        cost += CODE_COST;
        const code = codes.next(bits);
        if (code < 256) continue;
        if (code === 256) break;
        if (code > 285) stop();
        cost += CODE_COST;
        bits.take(LENGTH_BITS[code - 257]);
        // Two codes for each number of bits, from the fifth on.
        bits.take(Math.max((distances.next(bits) >> 1) - 1, 0));
      }
    }
    // The decoder does not read what follows the last block.
    return cost;
  } catch (error) {
    if (error !== STOP) throw error;
    return cost + UNKNOWN_COST * Math.max(stream.length - bits.at, 0);
  }
}

/** The bits that follow the code of a length. */
const LENGTH_BITS = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

function readTables(bits: Bits, codes: Codes, distances: Codes): void {
  const count = bits.take(5) + 257;
  const all = count + bits.take(5) + 1;
  if (count > 286 || all - count > 30) stop();
  const lengths = new Uint8Array(316);
  const places = bits.take(4) + 4;
  for (let at = 0; at < places; at += 1) lengths[ORDER[at]] = bits.take(3);
  codes.set(lengths.subarray(0, 19));
  lengths.fill(0);
  for (let at = 0; at < all;) {
    const code = codes.next(bits);
    if (code < 16) {
      lengths[at] = code;
      at += 1;
      continue;
    }
    if (code === 16 && at === 0) stop();
    const value = code === 16 ? lengths[at - 1] : 0;
    const end = at + (code === 16 ? bits.take(2) + 3 : code === 17 ? bits.take(3) + 3 : bits.take(7) + 11);
    if (end > all) stop();
    lengths.fill(value, at, end);
    at = end;
  }
  codes.set(lengths.subarray(0, count));
  distances.set(lengths.subarray(count, all));
}

class Bits {
  /** The next byte that is not in `buffer`. Two bytes say how the stream is compressed. */
  at = 2;
  buffer = 0;
  held = 0;

  constructor(private readonly bytes: Uint8Array) {}

  /** At least 16 bits can be looked at after this, with zeros after the end. */
  fill(): void {
    while (this.held <= 22 && this.at < this.bytes.length) {
      this.buffer |= this.bytes[this.at] << this.held;
      this.at += 1;
      this.held += 8;
    }
  }

  take(count: number): number {
    if (this.held < count) this.fill();
    if (this.held < count) stop();
    const taken = this.buffer & ((1 << count) - 1);
    this.buffer >>>= count;
    this.held -= count;
    return taken;
  }

  /** Goes on after a block that is not compressed. */
  skipStored(): void {
    this.take(this.held % 8);
    const length = this.take(16);
    if (this.take(16) !== (length ^ 0xffff)) stop();
    // Back to the bytes that are only looked at.
    this.at += length - this.held / 8;
    this.buffer = 0;
    this.held = 0;
    if (this.at > this.bytes.length) stop();
  }
}

/** Codes up to this long are found in one step. */
const SHORT = 9;

/** A set of Huffman codes. */
class Codes {
  /** By the next bits: a symbol, and the length of its code in the lowest 4 bits. 0 is none. */
  private readonly short = new Uint16Array(1 << SHORT);
  /** How many codes there are of each length. */
  private readonly counts = new Uint16Array(16);
  /** In the order of their codes. */
  private readonly symbols = new Uint16Array(288);

  /** Fewer codes than can be told apart are allowed: with one distance, half have no meaning. */
  set(lengths: Uint8Array): void {
    this.counts.fill(0);
    for (let symbol = 0; symbol < lengths.length; symbol += 1) this.counts[lengths[symbol]] += 1;
    this.counts[0] = 0;
    const [nextCode, nextPlace] = [new Uint32Array(16), new Uint16Array(16)];
    for (let length = 1; length < 16; length += 1) {
      nextCode[length] = (nextCode[length - 1] + this.counts[length - 1]) << 1;
      nextPlace[length] = nextPlace[length - 1] + this.counts[length - 1];
      if (nextCode[length] + this.counts[length] > 1 << length) stop();
    }
    this.short.fill(0);
    for (let symbol = 0; symbol < lengths.length; symbol += 1) {
      const length = lengths[symbol];
      if (length === 0) continue;
      this.symbols[nextPlace[length]] = symbol;
      nextPlace[length] += 1;
      if (length <= SHORT) {
        // The first bit of a code is the lowest in the buffer.
        let first = 0;
        for (let bit = 0; bit < length; bit += 1) first |= ((nextCode[length] >> bit) & 1) << (length - 1 - bit);
        for (let place = first; place < 1 << SHORT; place += 1 << length) this.short[place] = (symbol << 4) | length;
      }
      nextCode[length] += 1;
    }
  }

  next(bits: Bits): number {
    if (bits.held < 15) bits.fill();
    const entry = this.short[bits.buffer & ((1 << SHORT) - 1)];
    if (entry !== 0) {
      bits.take(entry & 15);
      return entry >> 4;
    }
    // `first` is the first code of each length, `place` its place among the symbols.
    let [code, first, place] = [0, 0, 0];
    for (let length = 1; length < 16; length += 1) {
      code |= (bits.buffer >>> (length - 1)) & 1;
      const count = this.counts[length];
      if (code < first + count) {
        bits.take(length);
        return this.symbols[place + code - first];
      }
      place += count;
      first = (first + count) << 1;
      code <<= 1;
    }
    return stop();
  }
}
