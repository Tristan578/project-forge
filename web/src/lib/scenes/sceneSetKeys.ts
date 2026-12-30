/**
 * The scene-file keys that hold the project's menus, HUDs and dialogue, and the scene's id
 * (#10571). A leaf module: `sceneManager` is reachable from API routes and must not load a store.
 */

/** Screens and theme, as a JSON string (#10557). The engine accepts it and always exports `null`. */
export const GAME_UI_SCENE_KEY = 'gameUi';
/** Dialogue trees, as a JSON string (#10562). The engine drops it. */
export const DIALOGUE_SCENE_KEY = 'dialogue';
/**
 * The scene's id in its project, which "Show in" refers to. The engine drops it. A file
 * that has it was saved since menus and dialogue belong to the project, so it holds them all.
 */
export const SCENE_ID_KEY = 'sceneId';
/** The project's game brief (#10176), which the author plans the game in. The engine drops it. */
export const BRIEF_SCENE_DATA_KEY = 'gameBrief';

/** The project's menus, HUDs and dialogue as they are stored, under the keys above. */
export interface StoredProjectSet {
  gameUi?: string;
  dialogue?: string;
}

/** The set that a scene of an older list had of its own, until the author has decided about it. */
export interface EarlierSet extends StoredProjectSet {
  sceneId: string;
  sceneName: string;
  /** It was the whole project's, and gave way to a newer save. `sceneId` is only its own id then. */
  ofProject?: boolean;
  /** The project was opened in this scene, so the scene has used the project's version since. */
  opened?: boolean;
  /** It is in the project, but perhaps not in the cloud yet. */
  added?: boolean;
  /** It cannot be read, and the author has been told. */
  reported?: boolean;
}

/** Take the project's set, the id and the brief out of a scene. What is not there is left out. */
export function splitProjectSet<T extends object>(scene: T): { scene: T; shared: StoredProjectSet } {
  const { [GAME_UI_SCENE_KEY]: gameUi, [DIALOGUE_SCENE_KEY]: dialogue } = scene as Record<string, unknown>;
  const hasUi = typeof gameUi === 'string';
  const rest = { ...scene } as Record<string, unknown>;
  if (hasUi) delete rest[GAME_UI_SCENE_KEY];
  delete rest[DIALOGUE_SCENE_KEY];
  delete rest[SCENE_ID_KEY];
  // One brief for the project, not one in each scene.
  delete rest[BRIEF_SCENE_DATA_KEY];
  return {
    scene: rest as T,
    shared: { ...(hasUi ? { gameUi } : {}), ...(typeof dialogue === 'string' ? { dialogue } : {}) },
  };
}

/** The id in a parsed, untrusted scene file, or `null`. */
export function readSceneId(scene: unknown): string | null {
  if (typeof scene !== 'object' || scene === null || !Object.hasOwn(scene, SCENE_ID_KEY)) return null;
  const id = (scene as Record<string, unknown>)[SCENE_ID_KEY];
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : null;
}

/** Add the open scene's id to a scene the engine exported. */
export function foldSceneIdIntoSceneJson(json: string, sceneId: string | null): string {
  if (sceneId === null) return json;
  try {
    const scene: unknown = JSON.parse(json);
    if (typeof scene !== 'object' || scene === null || Array.isArray(scene)) return json;
    return JSON.stringify({ ...scene, [SCENE_ID_KEY]: sceneId });
  } catch {
    // The folds before this one have reported it.
    return json;
  }
}

/**
 * A copy of a scene that only has the UI screens that show in it, for a game that is
 * published, remixed or exported: it is this one scene, and the others are the author's own
 * business. Dialogue stays whole, because a script can start any of it.
 */
export function withOwnScreensOnly<T>(sceneData: T): T {
  if (typeof sceneData !== 'object' || sceneData === null) return sceneData;
  const raw = (sceneData as Record<string, unknown>)[GAME_UI_SCENE_KEY];
  if (typeof raw !== 'string') return sceneData;
  try {
    const ui = JSON.parse(raw) as { screens?: unknown } | null;
    if (!Array.isArray(ui?.screens)) return sceneData;
    const sceneId = readSceneId(sceneData);
    const own = ui.screens.filter((screen: { sceneIds?: unknown } | null) =>
      !Array.isArray(screen?.sceneIds) || (sceneId !== null && screen.sceneIds.includes(sceneId)));
    if (own.length === ui.screens.length) return sceneData;
    return { ...sceneData, [GAME_UI_SCENE_KEY]: JSON.stringify({ ...ui, screens: own }) };
  } catch {
    // Unreadable where it is opened, too.
    return sceneData;
  }
}

/**
 * A copy of a scene without what only its author may see: the game brief, with their notes and
 * open questions (#10176). Everything that leaves the author's project goes without it.
 */
export function stripAuthoringOnlySceneData<T extends object>(sceneData: T): T {
  const { [BRIEF_SCENE_DATA_KEY]: _brief, ...rest } = sceneData as Record<string, unknown>;
  return rest as T;
}
