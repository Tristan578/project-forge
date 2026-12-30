'use client';

import { useCallback, useId } from 'react';
import { Plus, Trash2, Eye, EyeOff, Shield, GripVertical } from 'lucide-react';
import { useEditorStore } from '@/stores/editorStore';
import { useConfirmDialog } from '@/hooks/useConfirmDialog';
import { AutotileRuleSets } from './AutotileRuleSets';

interface _TilemapLayer {
  name: string;
  visible: boolean;
  opacity: number;
  isCollision: boolean;
}

export function TilemapLayerPanel() {
  // useId, not literal ids: the panel can mount more than once, and a
  // repeated id sends the second <label for> to the first panel's control.
  const baseId = useId();
  const fieldId = (key: string) => `${baseId}-${key}`;
  const primaryId = useEditorStore((s) => s.primaryId);
  const tilemapData = useEditorStore((s) => primaryId ? s.tilemaps?.[primaryId] : null);
  const activeLayerIndex = useEditorStore((s) => s.tilemapActiveLayerIndex ?? 0);
  const setActiveLayerIndex = useEditorStore((s) => s.setTilemapActiveLayerIndex);

  const setTilemapData = useEditorStore((s) => s.setTilemapData);
  const { confirm, ConfirmDialogPortal } = useConfirmDialog();

  const handleAddLayer = useCallback(() => {
    if (!primaryId || !tilemapData) return;
    const layerCount = tilemapData.layers.length;
    const tileCount = tilemapData.mapSize[0] * tilemapData.mapSize[1];
    const newLayer = { name: `Layer ${layerCount + 1}`, tiles: Array(tileCount).fill(null) as (number | null)[], visible: true, opacity: 1, isCollision: false };
    setTilemapData(primaryId, { ...tilemapData, layers: [...tilemapData.layers, newLayer] });
  }, [primaryId, tilemapData, setTilemapData]);

  const handleRemoveLayer = useCallback(async (layerIndex: number) => {
    if (!primaryId || !tilemapData) return;
    const layer = tilemapData.layers[layerIndex];
    if (await confirm(`Remove layer "${layer.name}"?`)) {
      setTilemapData(primaryId, { ...tilemapData, layers: tilemapData.layers.filter((_, i) => i !== layerIndex) });
    }
  }, [primaryId, tilemapData, setTilemapData, confirm]);

  const handleUpdateLayer = useCallback((layerIndex: number, partial: Partial<_TilemapLayer>) => {
    if (!primaryId || !tilemapData) return;
    const updatedLayers = tilemapData.layers.map((layer, i) =>
      i === layerIndex ? { ...layer, ...partial } : layer
    );
    setTilemapData(primaryId, { ...tilemapData, layers: updatedLayers });
  }, [primaryId, tilemapData, setTilemapData]);

  const handleLayerClick = useCallback((layerIndex: number) => {
    setActiveLayerIndex(layerIndex);
  }, [setActiveLayerIndex]);

  if (!tilemapData) return null;

  return (
    <div className="flex h-full flex-col overflow-hidden bg-zinc-900">
      {/* Header */}
      <div className="shrink-0 border-b border-zinc-800 p-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-400">
            Layers
          </h3>
          <button
            type="button"
            onClick={handleAddLayer}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-300"
            title="Add Layer"
            aria-label="Add layer"
          >
            <Plus size={14} aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Layer list */}
      <div className="flex-1 space-y-2 overflow-auto p-2">
        <div className="space-y-1">
          {tilemapData.layers.map((layer, index) => {
            const isActive = index === activeLayerIndex;
            return (
              <div
                key={index}
                onClick={() => handleLayerClick(index)}
                className={`flex cursor-pointer items-center gap-2 rounded border p-2 ${
                  isActive
                    ? 'border-blue-500 bg-blue-900/30'
                    : 'border-zinc-700 bg-zinc-800 hover:border-zinc-600'
                }`}
              >
                {/* Drag handle */}
                <div className="cursor-move text-zinc-400" title="Drag to reorder" aria-hidden="true">
                  <GripVertical size={14} />
                </div>

                {/* Layer name */}
                <input
                  type="text"
                  value={layer.name}
                  onChange={(e) => {
                    e.stopPropagation();
                    handleUpdateLayer(index, { name: e.target.value });
                  }}
                  onClick={(e) => e.stopPropagation()}
                  className="min-w-0 flex-1 rounded border-0 bg-transparent px-1 py-0.5 text-xs text-zinc-300 focus:bg-zinc-900 focus:outline-none"
                  aria-label={`Name of layer ${index + 1}`}
                />

                {/* Visibility toggle. `title` gives every row's control the same
                    name, so the layer being acted on has to be in the label. */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleUpdateLayer(index, { visible: !layer.visible });
                  }}
                  className="rounded p-1 text-zinc-400 hover:bg-zinc-700 hover:text-zinc-300"
                  title={layer.visible ? 'Hide layer' : 'Show layer'}
                  aria-label={`${layer.visible ? 'Hide' : 'Show'} layer ${layer.name || index + 1}`}
                  aria-pressed={layer.visible}
                >
                  {layer.visible
                    ? <Eye size={12} aria-hidden="true" />
                    : <EyeOff size={12} aria-hidden="true" />}
                </button>

                {/* Collision toggle */}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleUpdateLayer(index, { isCollision: !layer.isCollision });
                  }}
                  className={`rounded p-1 ${
                    layer.isCollision ? 'text-yellow-500' : 'text-zinc-400'
                  } hover:bg-zinc-700`}
                  title={layer.isCollision ? 'Collision enabled' : 'Collision disabled'}
                  aria-label={`Collision on layer ${layer.name || index + 1}`}
                  aria-pressed={layer.isCollision}
                >
                  <Shield size={12} aria-hidden="true" />
                </button>

                {/* Opacity display */}
                <div
                  className="text-xs text-zinc-400"
                  title={`Opacity: ${(layer.opacity * 100).toFixed(0)}%`}
                >
                  {(layer.opacity * 100).toFixed(0)}%
                </div>

                {/* Delete button */}
                {tilemapData.layers.length > 1 && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleRemoveLayer(index);
                    }}
                    className="rounded p-1 text-zinc-400 hover:bg-zinc-700 hover:text-red-500"
                    title="Delete layer"
                    aria-label={`Delete layer ${layer.name || index + 1}`}
                  >
                    <Trash2 size={12} aria-hidden="true" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
        <AutotileRuleSets />
      </div>

      {/* Opacity slider for active layer */}
      {tilemapData.layers[activeLayerIndex] && (
        <div className="shrink-0 border-t border-zinc-800 p-3">
          <label htmlFor={fieldId('layer-opacity')} className="mb-1 block text-xs text-zinc-400">Layer Opacity</label>
          <input
            id={fieldId('layer-opacity')}
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={tilemapData.layers[activeLayerIndex].opacity}
            onChange={(e) => handleUpdateLayer(activeLayerIndex, { opacity: parseFloat(e.target.value) })}
            className="w-full"
          />
          <div className="mt-1 text-center text-xs text-zinc-400">
            {(tilemapData.layers[activeLayerIndex].opacity * 100).toFixed(0)}%
          </div>
        </div>
      )}
      <ConfirmDialogPortal />
    </div>
  );
}
