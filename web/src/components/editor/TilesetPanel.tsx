'use client';

import { useCallback, useMemo, useState, useRef } from 'react';
import { Upload } from 'lucide-react';
import { importProjectFile } from '@/lib/assets/projectAssets';
import { fileReadFailureMessage, readTextureFile, textureApplyFailureMessage } from '@/lib/engine/textureFormatGuard';
import { showError } from '@/lib/toast';
import { useEditorStore } from '@/stores/editorStore';

interface TileSelection {
  tilesetId: string;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
}

/** A scene file can claim any grid, and each tile is an element on the page. */
const MAX_TILES_SHOWN = 10_000;

/** The whole value, so that nothing after the image can be read as more CSS. */
const IMAGE_DATA_URL = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

export function TilesetPanel() {
  const tilesets = useEditorStore((s) => s.tilesets ?? {});
  const activeTilesetId = useEditorStore((s) => s.activeTilesetId);
  const setActiveTileset = useEditorStore((s) => s.setActiveTileset);
  const setTileset = useEditorStore((s) => s.setTileset);
  const setTilesetImage = useEditorStore((s) => s.setTilesetImage);
  const restoreAsset = useEditorStore((s) => s.restoreAsset);
  const image = useEditorStore((s) => (s.activeTilesetId ? s.tilesetImages[s.activeTilesetId] : undefined));
  const backgroundImage = useMemo(
    () => (image && IMAGE_DATA_URL.test(image) ? `url("${image}")` : 'none'),
    [image],
  );

  const [selection, setSelection] = useState<TileSelection | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const activeTileset = activeTilesetId ? tilesets[activeTilesetId] : null;
  const tilesetEntries = Object.entries(tilesets);
  const tileCount = activeTileset ? activeTileset.gridSize[0] * activeTileset.gridSize[1] : 0;

  const handleImportClick = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleFileChange = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    const file = files[0];
    // Reset input
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }

    let dataUrl: string;
    try {
      dataUrl = await readTextureFile(file);
    } catch {
      showError(fileReadFailureMessage(file.name));
      return;
    }
    importProjectFile(file, 'texture', (storedAs) => {
      const assetId = storedAs ?? crypto.randomUUID();
      // The engine draws the tiles from the image that it has under the tileset's id. No
      // object has this image, so `load_texture`, which is for the slot of an object, does not fit.
      const sent = restoreAsset(assetId, 'texture', dataUrl);
      if (!sent.success) {
        showError(textureApplyFailureMessage(file.name, sent.error ?? 'the engine refused it'));
        return sent;
      }
      setTileset(assetId, {
        assetId,
        name: file.name.replace(/\.[^.]+$/, ''),
        tileSize: [32, 32],
        gridSize: [8, 8],
        spacing: 0,
        margin: 0,
        tiles: [],
      });
      setTilesetImage(assetId, dataUrl);
      setActiveTileset(assetId);
      return sent;
    });
  }, [restoreAsset, setTileset, setTilesetImage, setActiveTileset]);

  const handleTileMouseDown = useCallback((tilesetId: string, tileX: number, tileY: number) => {
    setIsDragging(true);
    setSelection({
      tilesetId,
      startX: tileX,
      startY: tileY,
      endX: tileX,
      endY: tileY,
    });
  }, []);

  const handleTileMouseMove = useCallback((tileX: number, tileY: number) => {
    if (!isDragging || !selection) return;
    setSelection((prev) => prev ? { ...prev, endX: tileX, endY: tileY } : null);
  }, [isDragging, selection]);

  const handleMouseUp = useCallback(() => {
    setIsDragging(false);
  }, []);

  if (tilesetEntries.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center">
        <p className="text-xs text-zinc-400">No tilesets imported yet</p>
        <button
          onClick={handleImportClick}
          className="flex items-center gap-2 rounded bg-blue-600 px-3 py-1.5 text-xs text-white hover:bg-blue-700"
        >
          <Upload size={14} />
          Import Tileset
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".png,.jpg,.jpeg"
          onChange={handleFileChange}
          className="hidden"
        />
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Header */}
      <div className="shrink-0 border-b border-zinc-800 p-3">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-400">
            Tileset
          </h3>
          <button
            onClick={handleImportClick}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-400"
            title="Import Tileset"
          >
            <Upload size={14} />
          </button>
        </div>

        {/* Tileset selector */}
        <select
          aria-label="Active tileset"
          value={activeTilesetId ?? ''}
          onChange={(e) => setActiveTileset(e.target.value || null)}
          className="w-full rounded border border-zinc-700 bg-zinc-800 px-2 py-1 text-xs text-zinc-300"
        >
          <option value="">Select tileset...</option>
          {tilesetEntries.map(([id, tileset]) => (
            <option key={id} value={id}>
              {tileset.name ?? id}
            </option>
          ))}
        </select>

        <input
          ref={fileInputRef}
          type="file"
          accept=".png,.jpg,.jpeg"
          onChange={handleFileChange}
          className="hidden"
        />
      </div>

      {/* Tileset grid */}
      {activeTileset && (
        <div className="flex-1 overflow-auto p-3">
          <div
            className="grid gap-0.5"
            style={{
              gridTemplateColumns: `repeat(${activeTileset.gridSize[0]}, 32px)`,
            }}
            onMouseUp={handleMouseUp}
            onMouseLeave={handleMouseUp}
          >
            {Array.from({ length: Math.min(tileCount, MAX_TILES_SHOWN) }).map((_, i) => {
              const tileX = i % activeTileset.gridSize[0];
              const tileY = Math.floor(i / activeTileset.gridSize[0]);
              const tileId = i;

              // Check if this tile is in the selection
              const isSelected = selection &&
                selection.tilesetId === activeTilesetId &&
                tileX >= Math.min(selection.startX, selection.endX) &&
                tileX <= Math.max(selection.startX, selection.endX) &&
                tileY >= Math.min(selection.startY, selection.endY) &&
                tileY <= Math.max(selection.startY, selection.endY);

              return (
                <div
                  key={tileId}
                  className={`h-8 w-8 cursor-pointer border ${
                    isSelected ? 'border-blue-500 bg-blue-900/30' : 'border-zinc-700 bg-zinc-800'
                  } hover:border-zinc-500`}
                  title={`Tile ${tileId}`}
                  onMouseDown={() => activeTilesetId && handleTileMouseDown(activeTilesetId, tileX, tileY)}
                  onMouseMove={() => handleTileMouseMove(tileX, tileY)}
                  style={{
                    backgroundImage,
                    backgroundPosition: `-${tileX * activeTileset.tileSize[0]}px -${tileY * activeTileset.tileSize[1]}px`,
                    backgroundSize: `${activeTileset.gridSize[0] * activeTileset.tileSize[0]}px ${activeTileset.gridSize[1] * activeTileset.tileSize[1]}px`,
                    imageRendering: 'pixelated',
                  }}
                />
              );
            })}
          </div>
          {backgroundImage === 'none' && (
            <p className="mt-2 text-xs text-zinc-400">The image for this tileset is not available. Import it again to see the tiles.</p>
          )}
          {tileCount > MAX_TILES_SHOWN && (
            <p className="mt-2 text-xs text-zinc-400">
              Showing the first {MAX_TILES_SHOWN.toLocaleString('en-US')} of {tileCount.toLocaleString('en-US')} tiles.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
