'use client';

import { useState, useCallback, useId } from 'react';
import { X, Globe, Loader2, Check, AlertCircle, Copy, Tag } from 'lucide-react';
import { InlineAlert } from '@spawnforge/ui';
import { PROJECT_ASSET_LIMITS } from '@/lib/config/projectAssets';
import { PLAYER_LOADS_FILES } from '@/lib/config/publishedFiles';
import { boundDisplayName } from '@/lib/text/boundDisplayName';
import { useDialogA11y } from '@/hooks/useDialogA11y';
import { usePublishStore } from '@/stores/publishStore';
import { useEditorStore } from '@/stores/editorStore';
import { captureCanvasThumbnail } from '@/lib/thumbnail/captureCanvas';
import { EDITOR_CANVAS_ID } from '@/lib/engine/canvasId';

interface PublishDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

export function PublishDialog({ isOpen, onClose }: PublishDialogProps) {
  const sceneName = useEditorStore((s) => s.sceneName);
  const projectId = useEditorStore((s) => s.projectId);
  const scenes = useEditorStore((s) => s.scenes);
  const activeSceneId = useEditorStore((s) => s.activeSceneId);
  const hasUnsavedChanges = useEditorStore((s) => s.sceneModified || s.cloudModified);
  const startSceneFieldId = useId();
  const setStartScene = useEditorStore((s) => s.setStartScene);
  // Only a choice until the game is published: closing the dialog changes nothing in the project.
  const [chosenSceneId, setChosenSceneId] = useState<string | null>(null);
  const startScene = scenes.length > 1
    ? scenes.find(({ id }) => id === chosenSceneId) ?? scenes.find(({ isStartScene }) => isStartScene)
    : undefined;
  // The picture is of the canvas, and must not show a scene that nobody publishes.
  const isPublishedSceneOpen = startScene === undefined || startScene.id === activeSceneId;

  const [prevIsOpen, setPrevIsOpen] = useState(isOpen);
  const [title, setTitle] = useState('');
  const [slug, setSlug] = useState('');
  const [description, setDescription] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState('');
  const [slugAvailable, setSlugAvailable] = useState<boolean | null>(null);
  const [publishedUrl, setPublishedUrl] = useState<string | null>(null);
  const [fileBytes, setFileBytes] = useState(0);
  const [copied, setCopied] = useState(false);

  const isPublishing = usePublishStore((s) => s.isPublishing);
  const publishError = usePublishStore((s) => s.publishError);
  const missingFiles = usePublishStore((s) => s.missingFiles);
  const canImport = usePublishStore((s) => s.canImportMissing);
  const publishGame = usePublishStore((s) => s.publishGame);
  const checkSlug = usePublishStore((s) => s.checkSlug);

  // Initialize from scene name using prev-value pattern
  if (prevIsOpen !== isOpen) {
    setPrevIsOpen(isOpen);
    if (isOpen && sceneName) {
      setTitle(sceneName);
      setSlug(sceneName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'my-game');
      setTags([]);
      setTagInput('');
      setPublishedUrl(null);
      setCopied(false);
    }
    setChosenSceneId(null);
  }

  const handleSlugChange = useCallback(async (value: string) => {
    const cleaned = value.toLowerCase().replace(/[^a-z0-9-]/g, '');
    setSlug(cleaned);
    setSlugAvailable(null);
    if (cleaned.length >= 3) {
      const available = await checkSlug(cleaned);
      setSlugAvailable(available);
    }
  }, [checkSlug]);

  const handleAddTag = useCallback(() => {
    const cleaned = tagInput.trim().toLowerCase().replace(/[^a-z0-9-]/g, '');
    if (cleaned && tags.length < 5 && !tags.includes(cleaned)) {
      setTags((prev) => [...prev, cleaned]);
    }
    setTagInput('');
  }, [tagInput, tags]);

  const handleRemoveTag = useCallback((tag: string) => {
    setTags((prev) => prev.filter((t) => t !== tag));
  }, []);

  const handleCopyUrl = useCallback(async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard API may not be available
    }
  }, []);

  const handlePublish = useCallback(async (withoutFiles?: string[]) => {
    if (!projectId || !title || !slug) return;
    const picture = isPublishedSceneOpen ? { thumbnail: await captureCanvasThumbnail(EDITOR_CANVAS_ID), thumbnailSceneId: activeSceneId ?? undefined } : undefined;
    const result = await publishGame(projectId, title, slug, description, tags, startScene?.id, picture, withoutFiles);
    if (result) {
      setFileBytes(result.fileBytes ?? 0);
      if (startScene && !startScene.isStartScene) setStartScene(startScene.id);
      setPublishedUrl(result.url);
    }
  }, [projectId, title, slug, description, tags, publishGame, startScene, setStartScene, isPublishedSceneOpen, activeSceneId]);

  const dialogRef = useDialogA11y(onClose);
  if (!isOpen) return null;

  return (
    <div ref={dialogRef} tabIndex={-1} className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" role="dialog" aria-modal="true" aria-labelledby="publish-dialog-title">
      <div className="w-full max-w-md rounded-lg border border-zinc-700 bg-zinc-900 p-6 shadow-xl">
        <div className="mb-4 flex items-center justify-between">
          <h2 id="publish-dialog-title" className="flex items-center gap-2 text-lg font-semibold text-zinc-200">
            <Globe size={20} />
            Publish Game
          </h2>
          <button onClick={onClose} className="rounded p-1 text-zinc-400 hover:text-zinc-300">
            <X size={18} />
          </button>
        </div>

        {publishedUrl ? (
          // Success state
          <div className="space-y-4">
            <div className="flex items-center gap-2 rounded-lg bg-green-900/30 p-4 text-green-400">
              <Check size={20} />
              <span>Game published successfully!</span>
            </div>
            {fileBytes > 0 && !PLAYER_LOADS_FILES && (
              <InlineAlert variant="info">Your game keeps its files, but does not show them yet.</InlineAlert>
            )}
            {PLAYER_LOADS_FILES && fileBytes > PROJECT_ASSET_LIMITS.publishedGameWarnBytes && (
              <InlineAlert variant="warning">
                Every visitor downloads {Math.round(fileBytes / (1024 * 1024))} MB of files for this game. On a phone or a slow line that takes long. Smaller images and sounds help.
              </InlineAlert>
            )}
            <div className="rounded bg-zinc-800 p-3">
              <p className="mb-1 text-xs text-zinc-400">Share this URL:</p>
              <div className="flex items-center gap-2">
                <code className="flex-1 text-sm text-blue-400 break-all">{window.location.origin}{publishedUrl}</code>
                <button
                  onClick={() => handleCopyUrl(`${window.location.origin}${publishedUrl}`)}
                  className="shrink-0 rounded p-1.5 text-zinc-400 hover:bg-zinc-700 hover:text-zinc-200"
                  title="Copy URL"
                >
                  {copied ? <Check size={14} className="text-green-400" /> : <Copy size={14} />}
                </button>
              </div>
            </div>
            <button onClick={onClose}
              className="w-full rounded bg-zinc-700 py-2 text-sm text-zinc-300 hover:bg-zinc-600">
              Close
            </button>
          </div>
        ) : (
          // Form
          <div className="space-y-4">
            {hasUnsavedChanges && (
              <InlineAlert variant="warning">
                You have changes that are not in the cloud yet. The game is made from what you last saved. To include them, close this and save first.
              </InlineAlert>
            )}
            {startScene && (
              <div>
                <label htmlFor={startSceneFieldId} className="mb-1 block text-xs text-zinc-400">Start scene</label>
                <select
                  id={startSceneFieldId}
                  value={startScene.id}
                  onChange={(e) => setChosenSceneId(e.target.value)}
                  aria-describedby={`${startSceneFieldId}-help`}
                  className="w-full rounded border border-zinc-700 bg-zinc-800 px-3 py-2 text-sm text-zinc-300 focus:border-blue-500 focus:outline-none"
                >
                  {scenes.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                </select>
                <p id={`${startSceneFieldId}-help`} className="mt-1 text-[10px] text-zinc-400">
                  A published game is this one scene, as you last saved it to the cloud. Publishing makes it the start scene of the project.
                </p>
                {!isPublishedSceneOpen && (
                  <p className="mt-1 text-xs text-zinc-300">
                    The picture of the game is taken from the open scene, and that is another one. The game keeps the picture it has of this scene, or gets none.
                    For a new picture, close this, open &quot;{startScene.name}&quot;, and publish then.
                  </p>
                )}
              </div>
            )}
            <div>
              <label className="mb-1 block text-xs text-zinc-400">Title</label>
              <input type="text" value={title} onChange={(e) => setTitle(e.target.value)}
                className="w-full rounded border border-zinc-700 bg-zinc-800 px-3 py-2 text-sm text-zinc-300 focus:border-blue-500 focus:outline-none"
                placeholder="My Awesome Game" />
            </div>

            <div>
              <label className="mb-1 block text-xs text-zinc-400">URL Slug</label>
              <div className="flex items-center gap-2">
                <input type="text" value={slug} onChange={(e) => handleSlugChange(e.target.value)}
                  className="flex-1 rounded border border-zinc-700 bg-zinc-800 px-3 py-2 text-sm text-zinc-300 focus:border-blue-500 focus:outline-none"
                  placeholder="my-awesome-game" />
                {slugAvailable === true && <Check size={16} className="text-green-400" />}
                {slugAvailable === false && <AlertCircle size={16} className="text-red-400" />}
              </div>
              <p className="mt-1 text-[10px] text-zinc-400">
                3-50 characters, lowercase letters, numbers, and hyphens
              </p>
            </div>

            <div>
              <label className="mb-1 block text-xs text-zinc-400">Description (optional)</label>
              <textarea value={description} onChange={(e) => setDescription(e.target.value)}
                className="w-full rounded border border-zinc-700 bg-zinc-800 px-3 py-2 text-sm text-zinc-300 focus:border-blue-500 focus:outline-none"
                rows={2} placeholder="A brief description of your game" />
            </div>

            <div>
              <label className="mb-1 flex items-center gap-1 text-xs text-zinc-400">
                <Tag size={12} />
                Tags (up to 5)
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={tagInput}
                  onChange={(e) => setTagInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleAddTag(); } }}
                  className="flex-1 rounded border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-sm text-zinc-300 focus:border-blue-500 focus:outline-none"
                  placeholder="e.g. platformer, puzzle"
                  disabled={tags.length >= 5}
                />
                <button
                  type="button"
                  onClick={handleAddTag}
                  disabled={!tagInput.trim() || tags.length >= 5}
                  className="rounded bg-zinc-700 px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-600 disabled:opacity-40"
                >
                  Add
                </button>
              </div>
              {tags.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {tags.map((tag) => (
                    <span key={tag} className="flex items-center gap-1 rounded bg-zinc-800 px-2 py-0.5 text-xs text-zinc-300">
                      {tag}
                      <button onClick={() => handleRemoveTag(tag)} className="text-zinc-400 hover:text-zinc-300">
                        <X size={10} />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>

            <p className="text-xs text-zinc-400">
              Published games cannot do everything that Play in the editor can yet. Menus, dialogue and
              sound are missing, scripts may not run, and there are no on-screen controls for phones.
            </p>

            <p className="text-xs text-zinc-400">
              {PLAYER_LOADS_FILES
                ? 'Visitors get the files that your game uses. '
                : 'Your game keeps the files that it uses, but does not show them to visitors yet. When it does, they can download them. '}
              Where a photo was taken and the titles of sounds are taken out when you import them. The names and notes
              inside a model stay, such as its author, because many licences ask for that.
            </p>

            {publishError && (
              <div role="alert" className="rounded bg-red-900/30 p-2 text-xs text-red-300">
                {publishError}
                {missingFiles.length > 0 && (
                  <>
                    <ul className="mt-1 max-h-32 list-inside list-disc overflow-y-auto">
                      {missingFiles.map(({ id, name }) => <li key={id} className="break-words">{boundDisplayName(name)}</li>)}
                    </ul>
                    <p className="mt-1">
                      {canImport
                        ? 'You can import them again in the Assets panel, or publish the game without them.'
                        : 'This server does not store files yet, so the game can only be published without them.'}
                    </p>
                    <button
                      type="button" disabled={isPublishing}
                      onClick={() => void handlePublish(missingFiles.map(({ id }) => id))}
                      className="mt-2 rounded bg-zinc-700 px-3 py-1.5 text-zinc-100 hover:bg-zinc-600 disabled:opacity-50"
                    >
                      Publish without them
                    </button>
                  </>
                )}
              </div>
            )}

            <div className="flex gap-2">
              <button onClick={onClose}
                className="flex-1 rounded border border-zinc-700 py-2 text-sm text-zinc-400 hover:bg-zinc-800">
                Cancel
              </button>
              <button onClick={() => void handlePublish()}
                disabled={isPublishing || !title || slug.length < 3 || slugAvailable === false}
                className="flex flex-1 items-center justify-center gap-2 rounded bg-blue-600 py-2 text-sm text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50">
                {isPublishing ? <Loader2 size={14} className="animate-spin" /> : <Globe size={14} />}
                {isPublishing ? 'Publishing...' : 'Publish'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
