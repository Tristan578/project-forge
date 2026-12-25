/**
 * Which files a scene uses, found by their ids (#10654).
 *
 * Publishing and the page that plays a game both use this, so it must work in the browser:
 * publishing collects the files of all scenes of a game, and the page finds those that the
 * scene it opens needs. It takes a scene as saved or as `toPlayerScene` leaves it.
 */
import { toPlayerScene } from '@/lib/security/sceneForOthers';

type Fields = Record<string, unknown>;
const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g;
/** Looser than the UUIDs that standards allow, as the database is: scenes hold ids of every age. */
export const isFileId = (id: string) => id.length === 36 && id.toLowerCase().search(UUID) === 0;
const fields = (value: unknown): Fields => (typeof value === 'object' && value !== null ? value as Fields : {});
const text = (value: unknown, otherwise: string) => (typeof value === 'string' && value !== '' ? value.slice(0, 255) : otherwise);

/**
 * Every id in what a visitor gets of these scenes, in lower case. Not all are of files.
 * Scripts hold the ids of sounds inside their text, so this looks at the text and not at
 * the values.
 */
export function idsForVisitors(scenes: readonly Fields[]): ReadonlySet<string> {
  return new Set(scenes.flatMap((scene) => JSON.stringify(toPlayerScene(scene)).toLowerCase().match(UUID) ?? []));
}

/**
 * The names of the files that these scenes say they have, by id in lower case, as
 * `sceneFiles` in the editor finds them. Any other id in a scene can be an object. This
 * needs the scenes as saved: a visitor gets no names.
 */
export function filesNamedIn(scenes: readonly Fields[]): ReadonlyMap<string, string> {
  const named = new Map<string, string>();
  const add = (id: unknown, name: string) => {
    const known = typeof id === 'string' ? id.toLowerCase() : '';
    if (isFileId(known) && !named.has(known)) named.set(known, name);
  };
  for (const scene of scenes) {
    for (const [id, asset] of Object.entries(fields(scene.assets))) add(id, text(fields(asset).name, 'A file'));
    for (const tileset of Object.values(fields(scene.tilesets))) add(fields(tileset).assetId, text(fields(tileset).name, 'Tileset'));
    add(fields(scene.environment).skyboxAssetId, 'Sky image');
  }
  return named;
}
