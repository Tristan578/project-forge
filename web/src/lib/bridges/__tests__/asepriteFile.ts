/**
 * A minimal real `.aseprite` file: the 128-byte header and one empty frame,
 * laid out as in Aseprite's own file specification (docs/ase-file-specs.md in
 * the aseprite repository).
 */
export function asepriteFile({ width = 32, height = 16, frames = 1 } = {}): Buffer {
  const file = Buffer.alloc(128 + 16);
  file.writeUInt32LE(file.length, 0);
  file.writeUInt16LE(0xa5e0, 4);
  file.writeUInt16LE(frames, 6);
  file.writeUInt16LE(width, 8);
  file.writeUInt16LE(height, 10);
  file.writeUInt16LE(32, 12);
  file.writeUInt32LE(16, 128);
  file.writeUInt16LE(0xf1fa, 132);
  file.writeUInt16LE(100, 136);
  return file;
}
