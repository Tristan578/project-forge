/**
 * Cameras often store a photo lying down, with a note in its EXIF data that says how to turn
 * it. Browsers follow the note and the engine does not. The note is taken out before a file
 * is stored (`cleanFile`), so the turn has to be made when the photo is picked (#10714).
 */

/** Little is lost, and the file stays of a similar size. */
const QUALITY = 0.95;
/** EXIF is at the start of the file, and its segment cannot be larger. */
const START_BYTES = 256 * 1024;

/** @returns The turned photo, or the same file when there is nothing to turn. Never rejects. */
export async function uprightPhoto(file: File): Promise<File> {
  try {
    if (exifTurn(new Uint8Array(await file.slice(0, START_BYTES).arrayBuffer())) === 1) return file;
    const picture = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const canvas = document.createElement('canvas');
    canvas.width = picture.width;
    canvas.height = picture.height;
    const context = canvas.getContext('2d');
    if (!context) return file;
    context.drawImage(picture, 0, 0);
    picture.close();
    const turned = await new Promise<Blob | null>((resolve) => { canvas.toBlob(resolve, 'image/jpeg', QUALITY); });
    return turned ? new File([turned], file.name, { type: 'image/jpeg' }) : file;
  } catch (error) {
    // The photo is still usable, only not turned.
    console.error('[assets] could not turn a photo', error);
    return file;
  }
}

/** How a JPEG says it has to be turned: 1 to 8, as EXIF numbers it. 1 is upright, and also the answer for any other file. */
export function exifTurn(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 4 || view.getUint16(0) !== 0xffd8) return 1;
  for (let at = 2; at + 4 <= bytes.length && bytes[at] === 0xff && bytes[at + 1] !== 0xda;) {
    const start = at + 10;
    if (bytes[at + 1] === 0xe1 && start + 8 <= bytes.length && view.getUint32(at + 4) === 0x4578_6966) {
      const little = view.getUint16(start) === 0x4949;
      const list = start + view.getUint32(start + 4, little);
      const count = list + 2 <= bytes.length ? view.getUint16(list, little) : 0;
      for (let entry = list + 2; entry < list + 2 + count * 12 && entry + 12 <= bytes.length; entry += 12) {
        if (view.getUint16(entry, little) !== 0x0112) continue;
        const turn = view.getUint16(entry + 8, little);
        return turn >= 1 && turn <= 8 ? turn : 1;
      }
      return 1;
    }
    at += 2 + Math.max(view.getUint16(at + 2), 2);
  }
  return 1;
}
