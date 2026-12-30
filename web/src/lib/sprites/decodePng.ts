import 'server-only';
import { inflateSync } from 'node:zlib';

export interface DecodedImage {
  width: number;
  height: number;
  /** Red, green, blue and opacity of one pixel, 0 to 255 each. `y` counts from the top. */
  pixel: (x: number, y: number) => [number, number, number, number];
}

/** A picture that can not be read, with a text for the user. */
class PngError extends Error {}

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Values per pixel for each colour type, and the depths the standard allows it. */
const COLOR_TYPES: Record<number, { channels: number; depths: number[] } | undefined> = {
  0: { channels: 1, depths: [1, 2, 4, 8, 16] }, // grey
  2: { channels: 3, depths: [8, 16] }, // red, green, blue
  3: { channels: 1, depths: [1, 2, 4, 8] }, // palette
  4: { channels: 2, depths: [8, 16] }, // grey, opacity
  6: { channels: 4, depths: [8, 16] }, // red, green, blue, opacity
};

/** Undo the filter of one row, in place. `left` is the size of a pixel in bytes. */
function unfilter(filter: number, row: Buffer, above: Buffer, left: number): void {
  for (let i = 0; i < row.length; i += 1) {
    const a = i >= left ? row[i - left] : 0;
    const b = above[i];
    const c = i >= left ? above[i - left] : 0;
    switch (filter) {
      case 0: return;
      case 1: row[i] += a; break;
      case 2: row[i] += b; break;
      case 3: row[i] += (a + b) >> 1; break;
      case 4: {
        const da = Math.abs(b - c);
        const db = Math.abs(a - c);
        const dc = Math.abs(a + b - 2 * c);
        row[i] += da <= db && da <= dc ? a : db <= dc ? b : c;
        break;
      }
      default: throw new PngError('The picture is damaged.');
    }
  }
}

function read(file: Buffer, maxSide: number): DecodedImage {
  if (!file.subarray(0, 8).equals(SIGNATURE)) throw new PngError('Only PNG pictures can be used.');

  const chunks = new Map<string, Buffer[]>();
  for (let at = 8; at + 12 <= file.length;) {
    const length = file.readUInt32BE(at);
    const type = file.toString('latin1', at + 4, at + 8);
    const data = file.subarray(at + 8, at + 8 + length);
    const same = chunks.get(type);
    if (same) same.push(data);
    else chunks.set(type, [data]);
    at += 12 + length;
  }
  const [header] = chunks.get('IHDR') ?? [];
  if (header?.length !== 13) throw new PngError('The picture is damaged.');
  const [width, height, depth, colorType] = [header.readUInt32BE(0), header.readUInt32BE(4), header[8], header[9]];
  const kind = COLOR_TYPES[colorType];
  if (width === 0 || height === 0 || !kind?.depths.includes(depth)) throw new PngError('The picture is damaged.');
  if (width > maxSide || height > maxSide) {
    throw new PngError(`The picture is ${width} x ${height}. The limit is ${maxSide} x ${maxSide}.`);
  }
  if (header[12] !== 0) throw new PngError('Interlaced PNG pictures can not be used. Save it without interlacing.');

  const rowBytes = Math.ceil((width * kind.channels * depth) / 8);
  let packed: Buffer;
  try {
    const maxOutputLength = (rowBytes + 1) * height;
    packed = inflateSync(Buffer.concat(chunks.get('IDAT') ?? []), { maxOutputLength });
    if (packed.length !== maxOutputLength) throw new Error('rows are missing');
  } catch {
    throw new PngError('The picture is damaged.');
  }

  const [palette] = chunks.get('PLTE') ?? [];
  const [transparent] = chunks.get('tRNS') ?? [];
  const highest = 2 ** depth - 1;
  // For grey and colour, one exact value is transparent.
  const clear = transparent && colorType !== 3
    ? Array.from({ length: kind.channels }, (_, i) => (2 * i + 2 <= transparent.length ? transparent.readUInt16BE(2 * i) : -1))
    : null;
  const rows: Buffer[] = [];
  let above: Buffer = Buffer.alloc(rowBytes);
  for (let y = 0; y < height; y += 1) {
    const start = y * (rowBytes + 1);
    const row = packed.subarray(start + 1, start + 1 + rowBytes);
    unfilter(packed[start], row, above, Math.max(1, (kind.channels * depth) / 8));
    rows.push(row);
    above = row;
  }

  const pixel: DecodedImage['pixel'] = (x, y) => {
    const row = rows[y];
    const values = Array.from({ length: kind.channels }, (_, channel) => {
      const i = x * kind.channels + channel;
      if (depth === 8) return row[i];
      if (depth === 16) return row.readUInt16BE(2 * i);
      return (row[(i * depth) >> 3] >> (8 - depth - ((i * depth) & 7))) & highest;
    });
    if (colorType === 3) {
      // A colour that is missing in the palette is black, as in other readers.
      const [r = 0, g = 0, b = 0] = palette?.subarray(values[0] * 3, values[0] * 3 + 3) ?? [];
      return [r, g, b, transparent?.[values[0]] ?? 255];
    }
    const [r, g, b, a] = values.map((value) => Math.round((value / highest) * 255));
    const opacity = clear?.every((value, i) => value === values[i]) ? 0 : 255;
    if (kind.channels < 3) return [r, r, r, g ?? opacity];
    return [r, g, b, a ?? opacity];
  };
  return { width, height, pixel };
}

/**
 * Read a PNG of a user (#10274), or say why not. The server has no image library. A picture is at
 * most `maxSide` pixels wide and high, so what it unpacks to is known before it is unpacked.
 */
export function decodePng(file: Buffer, maxSide: number): { ok: true; image: DecodedImage } | { ok: false; error: string } {
  try {
    return { ok: true, image: read(file, maxSide) };
  } catch (error) {
    if (error instanceof PngError) return { ok: false, error: error.message };
    throw error;
  }
}
