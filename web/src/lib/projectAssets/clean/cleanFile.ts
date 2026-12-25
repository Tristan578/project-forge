/**
 * Takes out of a file what it says besides its picture, sound or shape: where a photo was
 * taken and with which camera, names, titles, small previews (#10714). Published games give
 * their files to strangers.
 *
 * Nothing is encoded again, so what is seen and heard stays exactly the same. The browser
 * does this before a file is stored, and the server refuses a file that is not clean, with
 * this same code. So it uses nothing of Node or of the browser, and cleaning a clean file
 * must give that file.
 *
 * What stays: names and notes inside a model. Animations find parts by their names, and
 * many licences ask that the author is named. The publish dialog says so.
 */
import { cleanFlac, cleanMp3, cleanOgg, cleanWav } from './cleanSound';
import { cleanJpeg, cleanPng } from './cleanImage';
import { cleanModel } from './cleanModel';
import { startsWith } from './parts';

/** @returns The same `bytes` when there is nothing to take out. A format it does not know is left alone. */
export function cleanFile(bytes: Uint8Array): Uint8Array {
  if (startsWith(bytes, '\xff\xd8')) return cleanJpeg(bytes);
  if (startsWith(bytes, '\x89PNG\r\n\x1a\n')) return cleanPng(bytes);
  if (startsWith(bytes, 'RIFF') && startsWith(bytes, 'WAVE', 8)) return cleanWav(bytes);
  if (startsWith(bytes, 'OggS')) return cleanOgg(bytes);
  if (startsWith(bytes, 'ID3') || startsWith(bytes, '\xff') || startsWith(bytes, 'fLaC')) {
    const sound = cleanMp3(bytes);
    return startsWith(sound, 'fLaC') ? cleanFlac(sound) : sound;
  }
  return cleanModel(bytes);
}
