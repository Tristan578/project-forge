import { cleanJpeg, cleanPng } from './cleanImage';
import { startsWith, viewOf } from './parts';

/**
 * Cleans the images inside a glTF model, and nothing else of it. Each stays where it is and
 * as long as it was, with zeros after its end, where no decoder looks. So no other part of
 * the model moves, and its JSON is not written again.
 */
export function cleanModel(bytes: Uint8Array): Uint8Array {
  const isBinary = startsWith(bytes, 'glTF');
  if (!isBinary && !/^\s*\{/.test(decode(bytes.subarray(0, 100)))) return bytes;
  const view = viewOf(bytes);
  const jsonStart = isBinary ? 20 : 0;
  const jsonEnd = isBinary && bytes.length >= 20 ? Math.min(jsonStart + view.getUint32(12, true), bytes.length) : bytes.length;
  let model: Model;
  const text = decode(bytes.subarray(jsonStart, jsonEnd));
  try {
    model = JSON.parse(text) as Model;
  } catch {
    // The check of the model says what is wrong with it.
    return bytes;
  }
  const clean = bytes.slice();
  const cleaned = new Map<string, string>();
  const views = list(model?.bufferViews);
  const images = list(model?.images);

  // Images written into the JSON.
  for (const { uri } of images) replaceUri(uri, /^data:image\/(?:png|jpe?g);base64,/i, (data) => cleanImageInPlace(data, 0, data.length), cleaned);
  list(model?.buffers).forEach(({ uri }, buffer) => {
    const ranges = rangesOfImages(images, views, buffer);
    if (ranges.length === 0) return;
    // Only the first buffer can be the binary part of a GLB.
    if (uri === undefined && isBinary && buffer === 0) {
      const start = jsonEnd + 8;
      for (const { from, to } of ranges) if (start + to <= clean.length) cleanImageInPlace(clean, start + from, start + to);
      return;
    }
    replaceUri(uri, /^data:[\w/.+-]*;base64,/i, (data) => {
      for (const { from, to } of ranges) if (to <= data.length) cleanImageInPlace(data, from, to);
    }, cleaned);
  });

  if (cleaned.size > 0) {
    // JSON may write a slash as `\/`.
    const json = text.replace(/(base64,)((?:[A-Za-z0-9+/=]|\\\/)+)/g, (all, head: string, data: string) => {
      const to = cleaned.get(data.replaceAll('\\/', '/'));
      return to === undefined ? all : head + to;
    });
    const written = new TextEncoder().encode(json);
    if (!isBinary) return written;
    // Here the length has to stay, for the binary part after it. Spaces may follow the JSON.
    if (written.length > jsonEnd - jsonStart) return bytes;
    clean.fill(0x20, jsonStart, jsonEnd);
    clean.set(written, jsonStart);
  }
  return isSame(clean, bytes) ? bytes : clean;
}

type Fields = Record<string, unknown>;
interface Model { images?: unknown; bufferViews?: unknown; buffers?: unknown }
const list = (value: unknown): Fields[] =>
  (Array.isArray(value) ? value.map((item: unknown) => (typeof item === 'object' && item !== null ? item as Fields : {})) : []);
const number = (value: unknown, otherwise = NaN) => (typeof value === 'number' ? value : value === undefined ? otherwise : NaN);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

/** Where the images in this buffer are, without those that share bytes with something else. */
function rangesOfImages(images: Fields[], views: Fields[], buffer: number): { from: number; to: number }[] {
  const all = views.map((view) => {
    const from = number(view.byteOffset, 0);
    return { from, to: from + number(view.byteLength), isHere: view.buffer === buffer };
  });
  const used = new Set(images.map(({ bufferView }) => bufferView));
  const others = all.filter(({ isHere }, index) => isHere && !used.has(index));
  // By where they begin, so that thousands of each are compared in one pass.
  others.sort((a, b) => a.from - b.from);
  const reach = others.map(({ to }) => to);
  for (let i = 1; i < reach.length; i += 1) reach[i] = Math.max(reach[i], reach[i - 1]);
  const seen = new Set<string>();
  return all.filter(({ from, to, isHere }, index) => {
    if (!isHere || !used.has(index) || !(from >= 0 && to > from) || seen.has(`${from} ${to}`)) return false;
    seen.add(`${from} ${to}`);
    let [low, high] = [0, others.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (others[middle].from < to) low = middle + 1;
      else high = middle;
    }
    return low === 0 || !(reach[low - 1] > from);
  });
}

function cleanImageInPlace(bytes: Uint8Array, from: number, to: number): void {
  const image = bytes.subarray(from, to);
  const clean = startsWith(image, '\xff\xd8') ? cleanJpeg(image) : startsWith(image, '\x89PNG\r\n\x1a\n') ? cleanPng(image) : image;
  if (clean === image) return;
  bytes.set(clean, from);
  bytes.fill(0, from + clean.length, to);
}

function replaceUri(uri: unknown, start: RegExp, change: (data: Uint8Array) => void, cleaned: Map<string, string>): void {
  const head = typeof uri === 'string' ? start.exec(uri)?.[0] : undefined;
  if (typeof uri !== 'string' || head === undefined) return;
  const from = uri.slice(head.length);
  let data: Uint8Array;
  try {
    data = Uint8Array.from(atob(from), (character) => character.charCodeAt(0));
  } catch {
    return;
  }
  change(data);
  const to = toBase64(data);
  // Some leave out the `=` at the end.
  if (to.replace(/=+$/, '') !== from.replace(/=+$/, '')) cleaned.set(from, to);
}

function toBase64(data: Uint8Array): string {
  let text = '';
  for (let at = 0; at < data.length; at += 0x8000) text += String.fromCharCode(...data.subarray(at, at + 0x8000));
  return btoa(text);
}

function isSame(a: Uint8Array, b: Uint8Array): boolean {
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}
