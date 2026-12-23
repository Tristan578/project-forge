'use client';

import { useRef } from 'react';
import { Loader2 } from 'lucide-react';
import {
  importAgain, NOT_KEPT_NOTICE, restoreFiles, retryUploads, useProjectAssets,
} from '@/lib/assets/projectAssets';
import { useEditorStore, type AssetMetadata } from '@/stores/editorStore';

const ACCEPT: Record<AssetMetadata['kind'], string> = {
  gltf_model: '.glb,.gltf', texture: '.png,.jpg,.jpeg', audio: '.mp3,.ogg,.wav,.flac',
};
const BUTTON = 'min-h-[24px] rounded bg-zinc-700 px-2 text-xs text-zinc-100 hover:bg-zinc-600';

/** What the Assets panel says about storing the project's files (#10565). */
export function ProjectFilesStatus() {
  const { storage, listFailed, stored, present, uploading, failedUploads, restoring, failedRestores } = useProjectAssets();
  const assetRegistry = useEditorStore((s) => s.assetRegistry);
  const notUploaded = Object.entries(failedUploads);
  const notLoaded = Object.entries(failedRestores);
  // Until the list has been read, a file that is not here may still be stored.
  const listRead = storage !== 'unknown' && !listFailed;
  const missing = listRead ? Object.values(assetRegistry).filter(({ id }) => !present.has(id) && !stored.has(id)) : [];

  return (
    <div className="space-y-1 px-2 pt-2 text-xs text-zinc-300">
      <div role="status">
        {restoring && restoring.total > 0 && (
          <p className="flex items-center gap-1">
            <Loader2 size={12} className="animate-spin" aria-hidden="true" />
            Loading files, {restoring.done} of {restoring.total}
          </p>
        )}
        {uploading.size > 0 && <p>Storing {uploading.size === 1 ? '1 file' : `${uploading.size} files`}…</p>}
      </div>
      {storage === 'off' && <p>{NOT_KEPT_NOTICE}</p>}
      {listFailed && (
        <p role="alert">
          Your project&apos;s files could not be loaded.{' '}
          <button type="button" className={BUTTON} onClick={() => void restoreFiles()}>Try again</button>
        </p>
      )}
      {notUploaded.length > 0 && (
        <FileList title="Not stored with your project:" files={notUploaded}>
          <button type="button" className={BUTTON} onClick={retryUploads}>Retry</button>
        </FileList>
      )}
      {notLoaded.length > 0 && (
        <FileList title="Could not be loaded:" files={notLoaded}>
          <button type="button" className={BUTTON} disabled={restoring !== null} onClick={() => void restoreFiles()}>
            Try again
          </button>
        </FileList>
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

function FileList({ title, files, children }: {
  title: string; files: [string, { name: string; reason: string }][]; children: React.ReactNode;
}) {
  return (
    <div>
      <p>{title} {children}</p>
      <ul className="max-h-32 list-inside list-disc overflow-y-auto">
        {files.map(([id, { name, reason }]) => <li key={id} className="break-words">{name}: {reason}</li>)}
      </ul>
    </div>
  );
}

function MissingFile({ asset }: { asset: AssetMetadata }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <li className="flex items-center justify-between gap-2 py-0.5">
      <span className="truncate" title={asset.name}>{asset.name}</span>
      <button type="button" className={BUTTON} aria-label={`Import ${asset.name} again`} onClick={() => input.current?.click()}>
        Import
      </button>
      <input
        ref={input} type="file" hidden accept={ACCEPT[asset.kind]} aria-label={`File for ${asset.name}`}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void importAgain(asset.id, file);
        }}
      />
    </li>
  );
}
