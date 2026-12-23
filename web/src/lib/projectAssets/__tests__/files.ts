/** The start of a PNG of this size: all that the checks read. */
export function png(width: number, height: number, bits = 8): Uint8Array {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  bytes.set([bits, 2], 24);
  return bytes;
}

/** A GLB with this JSON and, if given, a binary chunk. */
export function glb(json: unknown, binary?: Uint8Array): Uint8Array {
  const text = Buffer.from(JSON.stringify(json));
  const body = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, ' ')]);
  const chunk = (type: number, data: Uint8Array) => {
    const head = Buffer.alloc(8);
    head.writeUInt32LE(data.length, 0);
    head.writeUInt32LE(type, 4);
    return Buffer.concat([head, data]);
  };
  const chunks = [chunk(0x4e4f534a, body), ...(binary ? [chunk(0x004e4942, binary)] : [])];
  const head = Buffer.from('glTF\0\0\0\0\0\0\0\0');
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(12 + chunks.reduce((sum, part) => sum + part.length, 0), 8);
  return Buffer.concat([head, ...chunks]);
}
