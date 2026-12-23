'use client';

import { useCallback, useRef, memo, useState, useEffect } from 'react';
import { FolderOpen, Upload, Image as ImageIcon, Trash2, Box, Music, Sparkles, ChevronDown, Loader2, Lock } from 'lucide-react';
import { Tabs } from '@spawnforge/ui';
import { useEditorStore, type AssetMetadata } from '@/stores/editorStore';
import { useUserStore } from '@/stores/userStore';
import { canAccessPanel, canAccessPanelBeforeProfileLoad, effectiveTier, getRequiredTier, TIER_LABELS } from '@/lib/ai/tierAccess';
import { useGenerationGate, combineGenerationGates } from '@/hooks/useGenerationGate';
import { EmptyState } from '@/components/ui/EmptyState';
import { MaterialLibraryPanel } from './MaterialLibraryPanel';
import { PrefabLibraryPanel } from './PrefabLibraryPanel';
import { GenerateModelDialog } from './GenerateModelDialog';
import { GenerateTextureDialog } from './GenerateTextureDialog';
import { GenerateSoundDialog } from './GenerateSoundDialog';
import { GenerateMusicDialog } from './GenerateMusicDialog';
import { GenerateSkyboxDialog } from './GenerateSkyboxDialog';
import {
  readTextureFile,
  fileReadFailureMessage,
  fileTypeNotAcceptedMessage,
  textureLoadFailureMessage,
  assetImportFailureMessage,
  textureNeedsTargetMessage,
} from '@/lib/engine/textureFormatGuard';
import { defaultTextureSlot } from '@/lib/engine/textureSlot';
import { importProjectFile } from '@/lib/assets/projectAssets';
import { textureKindForSlot } from '@/lib/assets/textureKinds';
import { useProjectAssets } from '@/lib/assets/projectAssets';
import { showInfo } from '@/lib/toast';
import { ProjectFilesStatus } from './ProjectFilesStatus';
import { createBatchFailureReporter, type BatchFailureReporter } from '@/lib/assets/batchFailureReporter';

/**
 * Read a file as a data URL: `data:<file.type>;base64,<body>`.
 *
 * A pure read: it rejects when the FileReader fails and shows nothing, so a
 * caller that reports per file reports once. Models and audio take the body
 * alone (`fileToBase64`): their importers read bytes, not a type. Textures
 * go through `readTextureFile` instead, whole, because the header is how the
 * engine learns the format (#10396).
 */
function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error(`FileReader error for "${file.name}"`));
    reader.readAsDataURL(file);
  });
}

async function fileToBase64(file: File): Promise<string> {
  // Strip the data:...;base64, prefix
  return (await fileToDataUrl(file)).split(',')[1];
}

/**
 * Read `file` with `read`, or report the failure to the batch's reporter and
 * return null so the caller moves on to the next file. One unreadable file
 * must not stop the rest of a batch.
 */
async function readOrReport(
  file: File,
  read: (file: File) => Promise<string>,
  failures: BatchFailureReporter,
): Promise<string | null> {
  try {
    return await read(file);
  } catch {
    failures.report(fileReadFailureMessage(file.name));
    return null;
  }
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Another scene of the project, or a recovery copy, can still need the file. */
const STILL_STORED_NOTICE =
  'Removed from this scene. The file is still stored with your project, and counts towards your storage until you delete the project.';

function AssetCard({ asset }: { asset: AssetMetadata }) {
  const placeAsset = useEditorStore((s) => s.placeAsset);
  const deleteAsset = useEditorStore((s) => s.deleteAsset);
  const isStored = useProjectAssets((s) => s.stored.has(asset.id));

  const icon = asset.kind === 'gltf_model' ? <Box size={20} /> : asset.kind === 'audio' ? <Music size={20} /> : <ImageIcon size={20} />;
  const canPlace = asset.kind === 'gltf_model';

  return (
    <div
      className={`group relative flex flex-col items-center gap-1 rounded border border-zinc-700 bg-zinc-800/50 p-2 hover:border-zinc-500 hover:bg-zinc-800 ${canPlace ? 'cursor-pointer' : ''}`}
      onClick={() => canPlace && placeAsset(asset.id)}
      title={canPlace ? `Click to place ${asset.name} in scene` : asset.name}
    >
      <button
        className="absolute right-1 top-1 hidden rounded p-0.5 text-zinc-400 hover:bg-zinc-700 hover:text-red-400 group-hover:block"
        onClick={(e) => {
          e.stopPropagation();
          deleteAsset(asset.id);
          if (isStored) showInfo(STILL_STORED_NOTICE);
        }}
        aria-label={`Delete asset ${asset.name}`}
        title="Delete asset"
      >
        <Trash2 size={12} />
      </button>
      <div className="flex h-8 w-8 items-center justify-center text-zinc-400">
        {icon}
      </div>
      <span className="max-w-full truncate text-[10px] text-zinc-400">{asset.name}</span>
      <span className="text-[9px] text-zinc-400">{formatFileSize(asset.fileSize)}</span>
    </div>
  );
}

type AssetPanelTab = 'assets' | 'materials' | 'prefabs';

export const AssetPanel = memo(function AssetPanel() {
  const [activeTab, setActiveTab] = useState<AssetPanelTab>('assets');
  const [showAiDropdown, setShowAiDropdown] = useState(false);
  const [generateModelOpen, setGenerateModelOpen] = useState(false);
  const [generateTextureOpen, setGenerateTextureOpen] = useState(false);
  const [generateSoundOpen, setGenerateSoundOpen] = useState(false);
  const [generateMusicOpen, setGenerateMusicOpen] = useState(false);
  const [generateSkyboxOpen, setGenerateSkyboxOpen] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [importProgress, setImportProgress] = useState<{ current: number; total: number } | null>(null);
  const dragCounterRef = useRef(0);

  const rawTier = useUserStore((s) => s.tier);
  const spendableTokens = useUserStore((s) => s.spendableTokens);
  const profileLoaded = useUserStore((s) => s.profileLoaded);
  // A starter account with trial tokens reads as hobbyist here (#7715).
  const tier = effectiveTier(rawTier, spendableTokens);
  // #9117: every AI-menu item is gated by its own capability (a fixed set, so
  // one hook call each), never just music — the next UNAVAILABLE_CAPABILITIES
  // entry must disable its item here, not drop the user into a dead dialog.
  const gates = {
    'generate-model': useGenerationGate('model-generation'),
    'generate-texture': useGenerationGate('texture-generation'),
    // The Sound dialog runs sfx OR voice and keeps its type radios enabled so
    // the user can switch: gating this item on sfx alone would make voice
    // generation unreachable from the UI the moment sfx were declared
    // unavailable, and the dialog's own escape hatch unexercisable (#9725 p8).
    'generate-sound': combineGenerationGates([
      useGenerationGate('sfx-generation'),
      useGenerationGate('voice-generation'),
    ]),
    'generate-music': useGenerationGate('music-generation'),
    'generate-skybox': useGenerationGate('texture-generation'),
  } as const;

  const assetRegistry = useEditorStore((s) => s.assetRegistry);
  const importGltf = useEditorStore((s) => s.importGltf);
  const loadTexture = useEditorStore((s) => s.loadTexture);
  const importAudio = useEditorStore((s) => s.importAudio);
  const primaryId = useEditorStore((s) => s.primaryId);
  // Where an imported texture goes on the selected entity: a 2D sprite's own
  // slot, or the material's base colour. `base_color` on a sprite found no
  // material and changed nothing (#10399). A string, so the panel re-renders
  // only when the answer changes, not on every sprite edit.
  const textureSlot = useEditorStore((s) => defaultTextureSlot(s.primaryId, s.sprites));
  const gltfInputRef = useRef<HTMLInputElement>(null);
  const textureInputRef = useRef<HTMLInputElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);
  const aiDropdownRef = useRef<HTMLDivElement>(null);

  const assets = Object.values(assetRegistry);

  const importModel = useCallback((file: File, base64: string) => {
    importProjectFile(file, 'model', (assetId) => assetId
      ? importGltf(base64, file.name, undefined, assetId)
      : importGltf(base64, file.name));
  }, [importGltf]);

  const importTexture = useCallback((file: File, dataUrl: string, entityId: string) => {
    importProjectFile(file, textureKindForSlot(textureSlot), (assetId) => assetId
      ? loadTexture(dataUrl, file.name, entityId, textureSlot, assetId)
      : loadTexture(dataUrl, file.name, entityId, textureSlot));
  }, [loadTexture, textureSlot]);

  const handleGltfImport = useCallback(async (files: FileList | null) => {
    if (!files) return;
    const failures = createBatchFailureReporter();
    try {
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        // Lower-cased like the drop zone's filter: a picked MODEL.GLB is a model.
        const ext = file.name.split('.').pop()?.toLowerCase();
        if (ext !== 'glb' && ext !== 'gltf') continue;
        const base64 = await readOrReport(file, fileToBase64, failures);
        if (base64 === null) continue;
        // A throw from the store action is an import failure, not an
        // unreadable file; caught so the rest of the batch still imports.
        try {
          importModel(file, base64);
        } catch (error) {
          failures.report(assetImportFailureMessage(file.name, error));
        }
      }
    } finally {
      failures.finish();
    }
  }, [importModel]);

  const handleTextureImport = useCallback(async (files: FileList | null) => {
    if (!files) return;
    const failures = createBatchFailureReporter();
    try {
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        // A texture is applied to a slot on an entity: with nothing selected
        // it has nowhere to go, and the person is told so rather than left
        // with a picker that did nothing.
        if (!primaryId) {
          failures.report(textureNeedsTargetMessage(file.name));
          continue;
        }
        // Header kept (and filled in from the extension when the OS declared
        // no type): the engine reads the format from it and refuses anything
        // but PNG/JPEG by name; the slice shows that refusal. A file that
        // cannot be read at all is reported here and the rest still load.
        const dataUrl = await readOrReport(file, readTextureFile, failures);
        if (dataUrl === null) continue;
        // A throw from the store action is a load failure, not an unreadable
        // file; caught so the rest of the batch still loads, and reported
        // through the batch's reporter so it counts against the toast cap.
        try {
          importTexture(file, dataUrl, primaryId);
        } catch (error) {
          failures.report(textureLoadFailureMessage(file.name, error));
        }
      }
    } finally {
      failures.finish();
    }
  }, [importTexture, primaryId]);

  const handleAudioImport = useCallback(async (files: FileList | null) => {
    if (!files) return;
    const failures = createBatchFailureReporter();
    try {
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const ext = file.name.split('.').pop()?.toLowerCase();
        if (!['mp3', 'ogg', 'wav', 'flac'].includes(ext ?? '')) continue;
        const base64 = await readOrReport(file, fileToBase64, failures);
        if (base64 === null) continue;
        // As for a model: a throw from the store action is reported as an
        // import failure and the next file still imports.
        try {
          importAudio(base64, file.name);
        } catch (error) {
          failures.report(assetImportFailureMessage(file.name, error));
        }
      }
    } finally {
      failures.finish();
    }
  }, [importAudio]);

  const handleDrop = useCallback(async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current = 0;
    setIsDragging(false);

    const files = e.dataTransfer.files;
    const validFiles: File[] = [];
    const failures = createBatchFailureReporter();
    for (let i = 0; i < files.length; i++) {
      const ext = files[i].name.split('.').pop()?.toLowerCase();
      // Only the texture formats the engine decodes (PNG, JPEG) are taken
      // from a drop; a .webp would be refused by name downstream. A file of
      // any other type is not dropped silently: it is named in a toast, through
      // the batch's reporter so a drop of many such files is still capped.
      if (ext === 'glb' || ext === 'gltf' || ['png', 'jpg', 'jpeg'].includes(ext ?? '') || ['mp3', 'ogg', 'wav', 'flac'].includes(ext ?? '')) {
        validFiles.push(files[i]);
      } else {
        failures.report(fileTypeNotAcceptedMessage(files[i].name));
      }
    }

    if (validFiles.length === 0) {
      // Nothing to import, so no progress bar; what was dropped is still named.
      failures.finish();
      return;
    }
    setImportProgress({ current: 0, total: validFiles.length });

    // Every read, and every store action, is caught per file so one
    // unreadable or unimportable model, texture or audio file does not stop
    // the batch. With every throwing path caught, the finally is
    // belt-and-braces: it clears the progress indicator on an exit path no
    // test can reach today, so a regression that adds one still cannot
    // leave the bar stuck.
    try {
      for (let i = 0; i < validFiles.length; i++) {
        const file = validFiles[i];
        const ext = file.name.split('.').pop()?.toLowerCase();
        setImportProgress({ current: i + 1, total: validFiles.length });
        if (ext === 'glb' || ext === 'gltf') {
          const base64 = await readOrReport(file, fileToBase64, failures);
          if (base64 === null) continue;
          // Outside the read: a throw from the store action is an import
          // failure, not an unreadable file, and is reported as itself.
          try {
            importModel(file, base64);
          } catch (error) {
            failures.report(assetImportFailureMessage(file.name, error));
          }
        } else if (['png', 'jpg', 'jpeg'].includes(ext ?? '')) {
          if (!primaryId) {
            failures.report(textureNeedsTargetMessage(file.name));
            continue;
          }
          const dataUrl = await readOrReport(file, readTextureFile, failures);
          if (dataUrl === null) continue;
          try {
            importTexture(file, dataUrl, primaryId);
          } catch (error) {
            failures.report(textureLoadFailureMessage(file.name, error));
          }
        } else if (['mp3', 'ogg', 'wav', 'flac'].includes(ext ?? '')) {
          const base64 = await readOrReport(file, fileToBase64, failures);
          if (base64 === null) continue;
          try {
            importAudio(base64, file.name);
          } catch (error) {
            failures.report(assetImportFailureMessage(file.name, error));
          }
        }
      }
    } finally {
      // The bar clears first: nothing the toasts do can leave it stuck.
      setImportProgress(null);
      failures.finish();
    }
  }, [importModel, importTexture, importAudio, primaryId]);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
  }, []);

  const handleDragEnter = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current++;
    setIsDragging(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current--;
    if (dragCounterRef.current === 0) {
      setIsDragging(false);
    }
  }, []);

  // Close AI dropdown on outside click
  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (aiDropdownRef.current && !aiDropdownRef.current.contains(e.target as Node)) {
        setShowAiDropdown(false);
      }
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, []);

  return (
    <div
      className="relative flex min-h-[140px] w-full flex-col border-t border-[var(--sf-border)] bg-[var(--sf-bg-app)]"
      onDrop={handleDrop}
      onDragOver={handleDragOver}
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
    >
      {/* Drag-over overlay */}
      {isDragging && (
        <div className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center rounded border-2 border-dashed border-blue-500 bg-blue-500/10">
          <div className="flex flex-col items-center gap-1">
            <Upload size={24} className="text-blue-400" />
            <span className="text-xs font-medium text-blue-400">Drop to import</span>
          </div>
        </div>
      )}

      {/* Import progress bar */}
      {importProgress && (
        <div className="flex items-center gap-2 border-b border-zinc-800 bg-zinc-800/50 px-3 py-1.5">
          <Loader2 size={12} className="animate-spin text-blue-400" />
          <span className="text-xs text-zinc-400">
            Importing {importProgress.current}/{importProgress.total}...
          </span>
          <div className="flex-1 rounded-full bg-zinc-700 h-1">
            <div
              className="h-1 rounded-full bg-blue-500 transition-all duration-200"
              style={{ width: `${(importProgress.current / importProgress.total) * 100}%` }}
            />
          </div>
        </div>
      )}
      <Tabs
        activeTab={activeTab}
        onChange={(tabId) => {
          if (tabId === 'assets' || tabId === 'materials' || tabId === 'prefabs') {
            setActiveTab(tabId);
          }
        }}
        className="[&>[role=tablist]]:rounded-none [&>[role=tabpanel]]:py-0 [&_[role=tab]]:min-h-[44px] sm:[&_[role=tab]]:min-h-0 [&_[role=tab][aria-selected=false]]:text-[var(--sf-text-secondary)]"
        tabs={[
          {
            id: 'assets',
            label: 'Assets',
            content: activeTab === 'assets' ? (
              <>
                <ProjectFilesStatus />
                <div className="flex items-center justify-end gap-1 border-b border-[var(--sf-border)] p-2">
                  {/* AI Generate dropdown */}
                  <div className="relative" ref={aiDropdownRef}>
                    <button
                      className="flex items-center gap-1 rounded bg-purple-900/30 px-2 py-0.5 text-xs text-purple-400 hover:bg-purple-900/50"
                      onClick={() => setShowAiDropdown(!showAiDropdown)}
                      aria-label="AI Generate"
                      aria-expanded={showAiDropdown}
                      aria-haspopup="true"
                      title="AI Generate"
                    >
                      <Sparkles size={14} />
                      <ChevronDown size={10} />
                    </button>
                    {showAiDropdown && (
                      <div role="menu" aria-label="AI generation options" className="absolute right-0 top-full z-50 mt-1 w-48 rounded border border-zinc-700 bg-zinc-900 shadow-xl">
                        {([
                          { id: 'generate-model', label: 'Generate 3D Model', open: setGenerateModelOpen },
                          { id: 'generate-texture', label: 'Generate Texture', open: setGenerateTextureOpen },
                          { id: 'generate-sound', label: 'Generate Sound', open: setGenerateSoundOpen },
                          { id: 'generate-music', label: 'Generate Music', open: setGenerateMusicOpen },
                          { id: 'generate-skybox', label: 'Generate Skybox', open: setGenerateSkyboxOpen },
                        ] as const).map(({ id, label, open }) => {
                          // #9117: a capability NO key can enable (`unprovisionable`,
                          // e.g. music pending #9522) is disabled here at the entry
                          // point, like the tier lock below. A capability that is
                          // merely unconfigured stays clickable on purpose: its
                          // reason is actionable, and the dialog's notice — which
                          // names the provider and links to Settings — is the only
                          // place that reason is readable by a touch user at all
                          // (#9725 p7). Disabling both made "not offered" and "add
                          // your own key" read identically.
                          const gate = gates[id];
                          const gated = gate.unprovisionable;
                          // Until the first /api/capabilities body lands nothing is
                          // known, so the item must not paint as ready and then flip
                          // to a disabled amber badge when the answer arrives
                          // (#9725 p8).
                          // Before /api/user/profile resolves, `tier`/
                          // `spendableTokens` are still defaults. An item the
                          // trial could open reads as access-unknown rather
                          // than flash a lock badge at a trial-eligible
                          // starter; a creator-gated item (3D model, skybox)
                          // stays locked until the profile loads, since no $0
                          // account can open it (#7715 review round 3).
                          const tierOk = profileLoaded
                            ? canAccessPanel(id, tier)
                            : canAccessPanelBeforeProfileLoad(id);
                          const allowed = tierOk && !gated && !gate.loading;
                          const required = getRequiredTier(id);
                          return (
                            <button
                              key={id}
                              role="menuitem"
                              onClick={() => { if (allowed) { open(true); setShowAiDropdown(false); } }}
                              aria-disabled={!allowed || undefined}
                              aria-busy={gate.loading || undefined}
                              aria-label={
                                gated
                                  ? `${label} — ${gate.reason ?? 'not available yet'}`
                                  : gate.loading
                                    ? `${label} — checking availability`
                                    : undefined
                              }
                              className={`flex w-full items-center justify-between px-3 py-2 text-left text-xs ${
                                allowed ? 'text-zinc-300 hover:bg-zinc-800' : 'cursor-not-allowed text-zinc-500'
                              }`}
                              title={
                                allowed
                                  ? label
                                  : gated
                                    ? (gate.reason ?? 'Not available yet')
                                    : gate.loading
                                      ? 'Checking availability'
                                      : `Requires ${required ? TIER_LABELS[required] : ''} tier`
                              }
                            >
                              <span>{label}</span>
                              {gated ? (
                                // Not a tier lock: a distinct badge so "not available
                                // yet" and "upgrade your plan" never read the same.
                                <span className="rounded border border-amber-700/40 px-1 text-[10px] text-amber-400">
                                  Unavailable
                                </span>
                              ) : !allowed && (
                                <span className="flex items-center gap-1 text-[10px] text-zinc-500">
                                  <Lock size={10} />
                                  {required ? TIER_LABELS[required] : ''}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <button
                    className="rounded px-1.5 py-0.5 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                    onClick={() => gltfInputRef.current?.click()}
                    aria-label="Import 3D model"
                    title="Import 3D model (.glb/.gltf)"
                  >
                    <Upload size={14} />
                  </button>
                  <button
                    className="rounded px-1.5 py-0.5 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                    onClick={() => textureInputRef.current?.click()}
                    aria-label="Import texture"
                    title="Import texture (.png/.jpg)"
                  >
                    <ImageIcon size={14} />
                  </button>
                  <button
                    className="rounded px-1.5 py-0.5 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                    onClick={() => audioInputRef.current?.click()}
                    aria-label="Import audio"
                    title="Import audio (.mp3/.ogg/.wav)"
                  >
                    <Music size={14} />
                  </button>
                </div>
                {assets.length === 0 ? (
                  <div className="flex flex-1 items-center justify-center p-4">
                    <EmptyState
                      icon={FolderOpen}
                      title="No assets imported"
                      description="Drag files here or use AI to generate assets"
                      action={{ label: 'Import File', onClick: () => gltfInputRef.current?.click() }}
                    />
                  </div>
                ) : (
                  <div className="grid grid-cols-4 gap-1.5 overflow-y-auto p-2">
                    {assets.map((asset) => (
                      <AssetCard key={asset.id} asset={asset} />
                    ))}
                  </div>
                )}
              </>
            ) : null,
          },
          {
            id: 'materials',
            label: 'Materials',
            content: activeTab === 'materials' ? (
              <div className="flex-1 overflow-y-auto"><MaterialLibraryPanel /></div>
            ) : null,
          },
          {
            id: 'prefabs',
            label: 'Prefabs',
            content: activeTab === 'prefabs' ? (
              <div className="flex flex-1 flex-col overflow-y-auto"><PrefabLibraryPanel /></div>
            ) : null,
          },
        ]}
      />

      {/* Hidden file inputs */}
      <input
        ref={gltfInputRef}
        type="file"
        accept=".glb,.gltf"
        multiple
        className="hidden"
        onChange={(e) => handleGltfImport(e.target.files)}
      />
      <input
        ref={textureInputRef}
        type="file"
        accept=".png,.jpg,.jpeg"
        multiple
        className="hidden"
        onChange={(e) => handleTextureImport(e.target.files)}
      />
      <input
        ref={audioInputRef}
        type="file"
        accept=".mp3,.ogg,.wav,.flac"
        multiple
        className="hidden"
        onChange={(e) => handleAudioImport(e.target.files)}
      />

      {/* Generation dialogs */}
      <GenerateModelDialog isOpen={generateModelOpen} onClose={() => setGenerateModelOpen(false)} />
      {primaryId && (
        <>
          <GenerateTextureDialog isOpen={generateTextureOpen} onClose={() => setGenerateTextureOpen(false)} entityId={primaryId} />
          <GenerateSoundDialog isOpen={generateSoundOpen} onClose={() => setGenerateSoundOpen(false)} entityId={primaryId} />
          <GenerateMusicDialog isOpen={generateMusicOpen} onClose={() => setGenerateMusicOpen(false)} entityId={primaryId} />
        </>
      )}
      <GenerateSkyboxDialog isOpen={generateSkyboxOpen} onClose={() => setGenerateSkyboxOpen(false)} />
    </div>
  );
});
