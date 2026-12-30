/**
 * Deleting the stored copy of a file (#10630). The server cannot see what only this browser has:
 * unsaved changes, checkpoints and recovery copies. So the editor looks before it asks the server.
 */

import { cloudSession } from '@/lib/projects/cloudScenes';
import { listAllPrefabs } from '@/lib/prefabs/prefabStore';
import { captureCheckpointScene } from '@/lib/scenes/checkpointRecovery';
import { listCheckpoints, loadProjectScenes } from '@/lib/scenes/sceneManager';
import { readScenesOnlyHere } from '@/lib/scenes/scenesOnlyHere';
import { loadAutoSaveEntry } from '@/lib/storage/autoSave';
import { boundDisplayName } from '@/lib/text/boundDisplayName';
import { showPersistentError } from '@/lib/toast';
import { requestSceneExport } from '@/stores/slices/sceneSlice';
import { removeStoredFile, useProjectAssets } from './projectAssets';

const quoted = (name: string) => `"${boundDisplayName(name)}"`;

/** Where the project still names this file, in the words of the editor. */
async function placesThatUse(projectId: string, assetId: string): Promise<string[]> {
  const places: string[] = [];
  // Ids are unique, so any mention of one is a use. That needs no list of the fields that hold ids.
  const look = (place: string, value: unknown) => {
    // A scene's `assets` is its list of files, used or not.
    if (JSON.stringify(value ?? null, (key, part: unknown) => (key === 'assets' ? undefined : part)).includes(assetId)) places.push(place);
  };
  // What cannot be read may use the file, so it has to be asked about.
  const check = async (what: string, read: () => void | Promise<void>) => {
    try {
      await read();
    } catch {
      places.push(`${what}, perhaps (could not be checked)`);
    }
  };
  await check('the open scene', async () => look('the open scene', await captureCheckpointScene(requestSceneExport)));
  await check('the other scenes', () => {
    for (const { name, data } of loadProjectScenes(projectId).scenes) look(`the saved scene ${quoted(name)}`, data);
    if (cloudSession(projectId)?.complete === false) places.push('scenes that are not in this browser, perhaps');
  });
  await check('versions of scenes that are only in this browser', () => {
    for (const { name, data } of readScenesOnlyHere(projectId, 'throw')) look(`the version of ${quoted(name)} that is only in this browser`, data);
  });
  await check('the checkpoints', () => {
    for (const { label, snapshot } of listCheckpoints(projectId, 'throw')) look(`the checkpoint ${quoted(label)}`, snapshot);
  });
  await check('the prefabs', () => {
    for (const { name, snapshot } of listAllPrefabs('throw')) look(`the prefab ${quoted(name)}`, snapshot);
  });
  await check('the recovery copy', async () => {
    const copy = await loadAutoSaveEntry(projectId, 'throw');
    if (copy) look('the recovery copy', JSON.parse(copy.sceneJson));
  });
  return places;
}

/**
 * Delete the stored copy of a file before it is removed from the Assets list.
 *
 * @param ask Told where the file is still used. Whether to delete it all the same.
 * @returns False when the file has to stay in the list.
 */
export async function freeStoredFile(assetId: string, name: string, ask: (question: string) => boolean | Promise<boolean>): Promise<boolean> {
  const { projectId, stored, uploading } = useProjectAssets.getState();
  if (!projectId || !(stored.has(assetId) || uploading.has(assetId))) return true;
  const places = await placesThatUse(projectId, assetId);
  if (places.length > 0 && !(await ask(
    `${quoted(name)} is still used in ${places.join(', ')}. It will be missing there the next time that is opened.`,
  ))) return false;
  if (useProjectAssets.getState().projectId !== projectId) return false;
  // An upload that ends after this deletes its file itself.
  if (!useProjectAssets.getState().stored.has(assetId)) return true;
  try {
    await removeStoredFile(projectId, assetId);
    return true;
  } catch (error) {
    console.error('[assets] could not delete a stored file', error);
    showPersistentError(`${quoted(name)} could not be deleted. Try again.`, { id: `asset-delete:${assetId}` });
    return false;
  }
}
