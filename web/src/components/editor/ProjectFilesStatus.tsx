'use client';

import { useMemo, useRef } from 'react';
import { Loader2 } from 'lucide-react';
import {
  downloadUnstoredFile, forgetAsset, importAgain, NOT_KEPT_NOTICE, restoreFiles, retryUploads, sceneFiles, useProjectAssets, type SceneFile,
} from '@/lib/assets/projectAssets';
import type { ProjectAssetKind } from '@/lib/config/projectAssets';
import { useEditorStore } from '@/stores/editorStore';

const ACCEPT: Record<ProjectAssetKind, string> = {
  model: '.glb,.gltf', texture: '.png,.jpg,.jpeg', data_texture: '.png,.jpg,.jpeg', audio: '.mp3,.ogg,.wav,.flac', skybox: '.png',
};
const BUTTON = 'min-h-[24px] rounded bg-zinc-700 px-2 text-xs text-zinc-100 hover:bg-zinc-600';

/** What the Assets panel says about storing the project's files (#10565). */
export function ProjectFilesStatus() {
  const { storage, listRead, listFailed, stored, present, uploading, failedUploads, restoring, failedRestores, unusable } = useProjectAssets();
  const assetRegistry = useEditorStore((s) => s.assetRegistry);
  const tilesets = useEditorStore((s) => s.tilesets);
  const environment = useEditorStore((s) => s.environment);
  const used = useMemo(() => sceneFiles({ assetRegistry, tilesets, environment }), [assetRegistry, tilesets, environment]);
  const notUploaded = Object.entries(failedUploads);
  const notLoaded = Object.entries(failedRestores);
  const notShown = Object.entries(unusable);
  // Until the list has been read, a file that is not here may still be stored.
  const missing = listRead || storage === 'off' ? used.filter(({ id }) => !present.has(id) && !stored.has(id)) : [];

  return (
    <div className="space-y-1 px-2 pt-2 text-xs text-zinc-300">
      {/* The count is not announced: it changes with every file. */}
      {restoring && restoring.total > 0 && (
        <p className="flex items-center gap-1" aria-hidden="true">
          <Loader2 size={12} className="animate-spin" />
          Loading files, {restoring.done} of {restoring.total}
        </p>
      )}
      <div role="status">
        {restoring && restoring.total > 0 && <p className="sr-only">Loading your project&apos;s files</p>}
        {uploading.size > 0 && <p>Storing {uploading.size === 1 ? '1 file' : `${uploading.size} files`}…</p>}
      </div>
      {storage === 'off' && <p>{NOT_KEPT_NOTICE}</p>}
      {listFailed && (
        <p role="alert">
          Your project&apos;s files could not be loaded.{' '}
          <button type="button" className={BUTTON} aria-label="Try again: load the list of files" onClick={() => void restoreFiles()}>Try again</button>
        </p>
      )}
      {notUploaded.length > 0 && (
        <FileList title="Not stored with your project:" files={notUploaded} onDownload={downloadUnstoredFile} onDismiss={forgetAsset}>
          <button type="button" className={BUTTON} aria-label="Retry: store these files" onClick={retryUploads}>Retry</button>
        </FileList>
      )}
      {notLoaded.length > 0 && (
        <FileList title="Could not be loaded:" files={notLoaded}>
          <button
            type="button" className={BUTTON} aria-label="Try again: load these files"
            disabled={restoring !== null} onClick={() => void restoreFiles()}
          >
            Try again
          </button>
        </FileList>
      )}
      {notShown.length > 0 && (
        <FileList title="Loaded, but cannot be shown. Import a repaired copy, and delete the empty object. Delete the file in the Assets list to clear this line:" files={notShown} />
      )}
      {missing.length > 0 && (
        <div>
          <p>These files were not stored. Import them again to get them back where they were used:</p>
          <ul className="max-h-32 overflow-y-auto">
            {missing.map((asset) => <MissingFile key={asset.id} asset={asset} />)}
          </ul>
        </div>
      )}
    </div>
  );
}

function FileList({ title, files, onDownload, onDismiss, children }: {
  title: string; files: [string, { name: string; reason: string }][]; children?: React.ReactNode;
  onDownload?: (id: string) => void; onDismiss?: (id: string) => void;
}) {
  return (
    <div>
      <p>{title} {children}</p>
      <ul className="max-h-32 list-inside list-disc overflow-y-auto">
        {files.map(([id, { name, reason }]) => (
          <li key={id} className="break-words">
            {name}: {reason}
            {onDownload && (
              <button type="button" aria-label={`Download: ${name}`} className={`${BUTTON} ml-1`} onClick={() => onDownload(id)}>
                Download
              </button>
            )}
            {onDismiss && (
              <button type="button" aria-label={`Dismiss: ${name}`} className={`${BUTTON} ml-1`} onClick={() => onDismiss(id)}>
                Dismiss
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function MissingFile({ asset }: { asset: SceneFile }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <li className="flex items-center justify-between gap-2 py-0.5">
      <span className="truncate" title={asset.name}>{asset.name}</span>
      <button type="button" className={BUTTON} aria-label={`Import: ${asset.name}`} onClick={() => input.current?.click()}>
        Import
      </button>
      <input
        ref={input} type="file" hidden accept={ACCEPT[asset.kind]} aria-label={`File for ${asset.name}`}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void importAgain(asset, file);
        }}
      />
    </li>
  );
}
