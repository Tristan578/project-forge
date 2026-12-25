/** Copies the parts of a file that stay. */
export class Kept {
  private readonly out: Uint8Array;
  length = 0;

  constructor(private readonly bytes: Uint8Array) {
    // What stays is never longer. One buffer, because a file can have millions of parts.
    this.out = new Uint8Array(bytes.length);
  }

  add(from: number, to: number): void {
    this.put(this.bytes.subarray(from, to));
  }

  put(data: Uint8Array): void {
    this.out.set(data, this.length);
    this.length += data.length;
  }

  /** @returns The file itself when nothing was left out. */
  result(): Uint8Array {
    return this.length === this.bytes.length ? this.bytes : this.out.slice(0, this.length);
  }

  /** What was copied so far, to write a length into it. */
  view(): DataView {
    return viewOf(this.out);
  }
}

export const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** @param text One character for each byte. */
export function startsWith(bytes: Uint8Array, text: string, at = 0): boolean {
  if (at + text.length > bytes.length) return false;
  for (let i = 0; i < text.length; i += 1) if (bytes[at + i] !== text.charCodeAt(i)) return false;
  return true;
}
