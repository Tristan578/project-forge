/**
 * What a published game will lack, in words for its creator, who should hear of it before the
 * first visitor does (specs/2026-12-23-published-game-ui.md, section 5).
 *
 * A plain function for the publish dialog and the assistant. It reads the scene that would be
 * published, and stores and asks nothing. Take an entry out when the player can do it.
 */

import { createImageCheck } from '@/lib/gameUi/images';

export type MissingPart =
  | 'models' | 'textures' | 'sound' | 'scripts' | 'menus' | 'conversations' | 'minimap' | 'keyScreens'
  | 'menuImages' | 'healthBar' | 'otherScenes' | 'keyboard';

export interface MissingWhenPublished {
  part: MissingPart;
  /** One sentence or two, complete by themselves. */
  text: string;
}

export interface PublishedGamesToday {
  /** Whether published games run scripts now (`arePublishedScriptsOn`). Menus follow the same switch. */
  scriptsOn: boolean;
}

type Fields = Record<string, unknown>;
const isRecord = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);
const listOf = (value: unknown): Fields[] => (Array.isArray(value) ? value.filter(isRecord) : []);

/** The ids of images in the parts of an object that can have some. The fields have several names, all with "texture". */
function addTextures(found: Set<string>, value: unknown, depth = 0): void {
  if (depth > 8 || typeof value !== 'object' || value === null) return;
  for (const [key, field] of Object.entries(value)) {
    if (typeof field === 'string') {
      if (/texture/i.test(key) && field !== '') found.add(field);
    } else {
      addTextures(found, field, depth + 1);
    }
  }
}

/** Menus and conversations are stored as text inside the scene. What cannot be read counts as none. */
function parsed(value: unknown): Fields {
  if (typeof value !== 'string') return isRecord(value) ? value : {};
  try {
    const data: unknown = JSON.parse(value);
    return isRecord(data) ? data : {};
  } catch {
    return {};
  }
}

/** Screens that show in this scene. The others are not published. */
function ownScreens(scene: Fields): Fields[] {
  return listOf(parsed(scene.gameUi).screens).filter(({ sceneIds }) =>
    !Array.isArray(sceneIds) || (typeof scene.sceneId === 'string' && sceneIds.includes(scene.sceneId)));
}

const counted = (count: number, one: string, many: string) => (count === 1 ? `1 ${one}` : `${count} ${many}`);

/**
 * @param scene The scene file that would be published. It can hold anything.
 * @returns What will be missing or different, the most noticeable first. Empty when nothing is.
 */
export function missingWhenPublished(scene: unknown, { scriptsOn }: PublishedGamesToday): MissingWhenPublished[] {
  if (!isRecord(scene)) return [];
  const entities = listOf(scene.entities);
  const missing: MissingWhenPublished[] = [];
  const say = (part: MissingPart, text: string) => { missing.push({ part, text }); };

  const models = new Set<string>();
  const textures = new Set(isRecord(scene.tilesets) ? Object.keys(scene.tilesets) : []);
  for (const { assetRef, materialData, spriteData, skeleton2dData } of entities) {
    if (isRecord(assetRef) && typeof assetRef.assetId === 'string') {
      if (assetRef.assetType === 'gltf_model') models.add(assetRef.assetId);
      if (assetRef.assetType === 'texture') textures.add(assetRef.assetId);
    }
    for (const part of [materialData, spriteData, skeleton2dData]) addTextures(textures, part);
  }
  if (models.size > 0) say('models', `${counted(models.size, 'imported model', 'imported models')} will be missing. Imported files are not published yet.`);
  if (textures.size > 0) say('textures', `${counted(textures.size, 'image', 'images')} on objects, sprites or tiles will be missing. Imported files are not published yet.`);

  const scripts = entities.map(({ scriptData }) => scriptData)
    .flatMap((script) => (isRecord(script) && script.enabled === true && typeof script.source === 'string' ? [script.source] : []));
  const uses = (call: RegExp) => scripts.some((source) => call.test(source));
  if (scripts.length > 0 && !scriptsOn) say('scripts', 'Scripts do not run in published games yet, so controls and rules may not work.');

  const screens = ownScreens(scene);
  if (screens.length > 0 && !scriptsOn) say('menus', 'Menus and HUDs do not show in published games yet.');
  const { trees } = parsed(scene.dialogue);
  if (isRecord(trees) && Object.keys(trees).length > 0) say('conversations', 'Conversations do not show in published games yet.');

  if (isRecord(scene.musicArrangement) || uses(/\bforge\s*\.\s*audio\b/) || entities.some(({ audioData }) => isRecord(audioData))) {
    say('sound', 'Sound and music do not play in published games yet.');
  }

  const moves = entities.some(({ gameComponents }) => gameComponents !== undefined && JSON.stringify(gameComponents)?.includes('"characterController"'));
  if (moves || (scriptsOn && uses(/\bforge\s*\.\s*input\b/))) {
    say('keyboard', 'Players need a keyboard. The game cannot be controlled on a phone yet.');
  }
  if (scriptsOn && uses(/\bforge\s*\.\s*scene\s*\.\s*load\b/)) say('otherScenes', 'Players stay in this scene. Only one scene is published yet.');

  if (scriptsOn) {
    const widgets = screens.flatMap((screen) => listOf(screen.widgets)).map(({ type, config }) => ({ type, config: isRecord(config) ? config : {} }));
    const allowsImage = createImageCheck();
    const images = widgets.filter(({ type, config }) => type === 'image' && ((typeof config.src === 'string' && config.src !== '' && !allowsImage(config.src))
      || (!config.src && typeof config.assetId === 'string' && config.assetId !== '')));
    if (images.length > 0) {
      say('menuImages', `${counted(images.length, 'image', 'images')} in menus will be missing. Menus can show still PNG, JPEG, WebP and GIF images that are part of the project, up to 2 MB and 2,048 by 2,048 pixels, and 50 of them.`);
    }
    if (scripts.length === 0 && widgets.some(({ type, config }) => type === 'progress_bar' && isRecord(config.valueBinding) && config.valueBinding.stateKey === 'health')) {
      say('healthBar', 'The health bar needs a script. It shows what a script sets with forge.state.set("health", ...).');
    }
    if (widgets.some(({ type }) => type === 'minimap')) say('minimap', 'Minimaps do not show.');
    if (screens.some(({ showOnKey }) => typeof showOnKey === 'string' && showOnKey !== '')) say('keyScreens', 'Screens that open with a key do not open.');
  }
  return missing;
}
