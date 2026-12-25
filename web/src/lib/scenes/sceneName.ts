/**
 * The scene file under the name that the author gave the scene since it was opened. The engine
 * keeps the name that it loaded, and there is no command to change it.
 * @returns The same text when there is nothing to change, or when it is no scene.
 */
export function foldSceneNameIntoSceneJson(sceneJson: string, name: string | null): string {
  if (name === null) return sceneJson;
  let scene: unknown;
  try {
    scene = JSON.parse(sceneJson);
  } catch {
    return sceneJson;
  }
  if (typeof scene !== 'object' || scene === null || Array.isArray(scene)) return sceneJson;
  const { metadata } = scene as { metadata?: object };
  return JSON.stringify({ ...scene, metadata: { ...metadata, name } });
}
