/**
 * Publishing a game (#10651, #10653): save the project, then publish what was saved. The dialog
 * and the assistant both come here. See `specs/2026-12-23-publish-button.md`.
 */

import { EDITOR_CANVAS_ID } from '@/lib/engine/canvasId';
import { saveOpenProject } from '@/lib/projects/saveOpenProject';
import { captureCanvasThumbnail } from '@/lib/thumbnail/captureCanvas';
import { useEditorStore } from '@/stores/editorStore';
import { usePublishStore } from '@/stores/publishStore';

export interface PublishRequest {
  /** The project that the person agreed to publish. Another one can be open by the time this runs. */
  projectId: string;
  title: string;
  slug: string;
  description?: string | undefined;
  tags?: string[] | undefined;
  /** The scene that becomes the game, and the start scene of the project. Without it, the start scene. */
  sceneId?: string | undefined;
  /** The ids of the conversations that the person was told others can read. Nothing is published with another one. */
  conversations?: string[] | undefined;
}

export type PublishOutcome =
  | { status: 'published'; url: string; sceneName: string | null; note: string | null }
  /** Nothing was published. */
  | { status: 'stopped'; message: string };

const NOTHING = 'Nothing was published.';
const OTHER_PROJECT = 'Another project was opened in the meantime. Open this one again, and publish it there.';

/** The scene that a game is made of. `null` for a project with one scene, which is the open one. */
export function sceneToPublish(sceneId?: string): { id: string; name: string; isStartScene: boolean } | null {
  const { scenes } = useEditorStore.getState();
  if (scenes.length < 2) return null;
  return scenes.find(({ id }) => id === sceneId) ?? scenes.find(({ isStartScene }) => isStartScene) ?? null;
}

let isRunning = false;
/** Another save now would make the one that is being published an old one, and the server would refuse it. */
export const isPublishing = (): boolean => isRunning;

type OnStep = (step: 'saving' | 'publishing') => void;

/** Save the project and publish it. @param onStep Called when each of the two begins. Never throws. */
export async function publishProject(request: PublishRequest, onStep: OnStep = () => {}): Promise<PublishOutcome> {
  isRunning = true;
  try {
    return await saveAndPublish(request, onStep);
  } catch (error) {
    console.error('[Publish] Stopped by an error:', error);
    return { status: 'stopped', message: 'Something went wrong, and the game may not be published. Try again.' };
  } finally {
    isRunning = false;
  }
}

async function saveAndPublish({ projectId, title, slug, description, tags, sceneId, conversations = [] }: PublishRequest, onStep: OnStep): Promise<PublishOutcome> {
  const { projectId: openId, activeSceneId, engineMode, scenes, setStartScene } = useEditorStore.getState();
  const stop = (reason: string): PublishOutcome => ({ status: 'stopped', message: `${NOTHING} ${reason}` });
  if (openId !== projectId) return stop(OTHER_PROJECT);
  if (engineMode !== 'edit') return stop('Stop the game first, then publish.');

  const scene = sceneToPublish(sceneId);
  if (sceneId !== undefined && scene !== null && scene.id !== sceneId) return stop('The scene that was to be published is not in the project any more.');
  const isOpen = scene === null || scene.id === activeSceneId;
  // As it is on the screen now. A picture of another scene would show what nobody publishes.
  const thumbnail = isOpen ? await captureCanvasThumbnail(EDITOR_CANVAS_ID).catch(() => null) : null;
  // Before the save, so that the project in the cloud has the same start scene as the game.
  const startBefore = scenes.find(({ isStartScene }) => isStartScene)?.id;
  const isNewStart = scene !== null && !scene.isStartScene;
  // The game can have been started, or another project opened, while the picture was taken.
  const now = useEditorStore.getState();
  if (now.projectId !== projectId) return stop(OTHER_PROJECT);
  if (now.engineMode !== 'edit') return stop('Stop the game first, then publish.');
  if (isNewStart && !setStartScene(scene.id)) return stop('This browser could not store the new start scene. Free up browser storage, and try again.');
  const giveUp = (reason: string): PublishOutcome => {
    if (isNewStart && startBefore !== undefined && useEditorStore.getState().projectId === projectId) setStartScene(startBefore);
    return stop(reason);
  };

  onStep('saving');
  const save = await saveOpenProject({ quiet: true });
  if (save.status === 'failed') return giveUp(save.message);
  if (save.status === 'cancelled') return giveUp('The project has a newer version, and you kept both as they are.');
  const { leftOut, revision, message } = save.result;
  if (!isOpen && leftOut !== undefined && (leftOut === 'others' || leftOut.includes(scene.id))) {
    return (leftOut === 'others' ? giveUp : stop)(`The scene "${scene.name.slice(0, 40)}", which the game starts with, could not be saved as you have it here. ${message ?? ''}`.trim());
  }
  if (useEditorStore.getState().projectId !== projectId) return stop(OTHER_PROJECT);

  // The assistant can have changed the game since the person was asked.
  const { conversationsInGame } = await import('./gameContents');
  const untold = (await conversationsInGame(scene?.id)).find(({ id }) => !conversations.includes(id));
  if (untold) return stop(`The conversation "${untold.name.slice(0, 40)}" would be published too, and others could read it. Look at the list again, and publish when you agree.`);

  onStep('publishing');
  const publication = await usePublishStore.getState().publishGame(projectId, title, slug, description, tags, scene?.id, {
    ...(thumbnail === null ? {} : { thumbnail, thumbnailSceneId: activeSceneId ?? undefined }),
    saveRevision: revision,
    linesArePublic: conversations.length > 0 || undefined,
  });
  // The new start scene is saved by now, so it stays.
  if (!publication) return stop(usePublishStore.getState().publishError ?? 'The server could not do it. Try again.');
  return { status: 'published', url: publication.url, sceneName: scene?.name ?? null, note: leftOut === undefined ? null : message ?? null };
}
