import { crc32, deflateSync } from 'node:zlib';

function chunk(type: string, data: Uint8Array): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const [length, check] = [Buffer.alloc(4), Buffer.alloc(4)];
  length.writeUInt32BE(data.length);
  check.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, check]);
}

/** A PNG from rows that are packed already. Each row starts with the number of its filter. */
export function makePng(
  { width, height, depth = 8, colorType = 6, interlace = 0, palette, transparent, split = Infinity }: {
    width: number; height: number; depth?: number; colorType?: number; interlace?: number;
    palette?: number[]; transparent?: number[]; split?: number;
  },
  rows: number[][],
): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([depth, colorType, 0, 0, interlace], 8);
  const packed = deflateSync(Buffer.from(rows.flat()));
  const parts = [];
  for (let at = 0; at < packed.length; at += split) parts.push(chunk('IDAT', packed.subarray(at, at + split)));
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    ...(palette ? [chunk('PLTE', Buffer.from(palette))] : []),
    ...(transparent ? [chunk('tRNS', Buffer.from(transparent))] : []),
    ...parts,
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** A PNG with this colour in each place: `#rrggbbaa`. */
export function pngOf(width: number, height: number, color: (x: number, y: number) => string): Buffer {
  return makePng({ width, height }, Array.from({ length: height }, (_, y) => [
    0, ...Array.from({ length: width }, (__, x) => [...Buffer.from(color(x, y).slice(1), 'hex')]).flat(),
  ]));
}
