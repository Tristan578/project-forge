'use client';

import { useCallback, useId } from 'react';
import { Paintbrush, Eraser, PaintBucket, Square, Pipette, Mountain } from 'lucide-react';
import { useEditorStore } from '@/stores/editorStore';
import { TerrainBrush } from './TerrainBrush';

type TilemapTool = 'paint' | 'erase' | 'fill' | 'rectangle' | 'picker' | 'terrain';

export function TilemapToolbar() {
  // useId, not literal ids: the panel can mount more than once, and a
  // repeated id sends the second <label for> to the first panel's control.
  const baseId = useId();
  const fieldId = (key: string) => `${baseId}-${key}`;
  const primaryId = useEditorStore((s) => s.primaryId);
  const tilemapData = useEditorStore((s) => primaryId ? s.tilemaps?.[primaryId] : null);
  const projectType = useEditorStore((s) => s.projectType);
  const activeTool = useEditorStore((s) => s.tilemapActiveTool ?? 'paint');
  const setActiveTool = useEditorStore((s) => s.setTilemapActiveTool);
  const activeLayerIndex = useEditorStore((s) => s.tilemapActiveLayerIndex ?? 0);
  const setActiveLayerIndex = useEditorStore((s) => s.setTilemapActiveLayerIndex);

  const handleToolClick = useCallback((tool: TilemapTool) => {
    setActiveTool(tool);
  }, [setActiveTool]);

  // Only show when a tilemap entity is selected and project is 2D
  if (projectType !== '2d' || !tilemapData) {
    return null;
  }

  const tools: Array<{ id: TilemapTool; icon: typeof Paintbrush; label: string }> = [
    { id: 'paint', icon: Paintbrush, label: 'Paint (B)' },
    { id: 'erase', icon: Eraser, label: 'Erase (E)' },
    { id: 'fill', icon: PaintBucket, label: 'Fill (G)' },
    { id: 'rectangle', icon: Square, label: 'Rectangle (R)' },
    { id: 'picker', icon: Pipette, label: 'Tile Picker (Alt+Click)' },
    { id: 'terrain', icon: Mountain, label: 'Terrain' },
  ];

  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-zinc-800 bg-zinc-900 px-3 py-2">
      {/* Tool buttons */}
      <div className="flex items-center gap-1">
        {tools.map((tool) => {
          const Icon = tool.icon;
          const isActive = activeTool === tool.id;
          return (
            <button
              key={tool.id}
              onClick={() => handleToolClick(tool.id)}
              className={`rounded p-1.5 ${
                isActive
                  ? 'bg-blue-600 text-white'
                  : 'text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200'
              }`}
              title={tool.label}
            >
              <Icon size={16} />
            </button>
          );
        })}
      </div>

      {/* Divider */}
      <div className="h-6 w-px bg-zinc-700" />

      {/* Layer selector */}
      <div className="flex items-center gap-2">
        <label htmlFor={fieldId('layer')} className="text-xs text-zinc-400">Layer:</label>
        <select
          id={fieldId('layer')}
          value={activeLayerIndex}
          onChange={(e) => setActiveLayerIndex(parseInt(e.target.value, 10))}
          className="rounded border border-zinc-700 bg-zinc-800 px-2 py-1 text-xs text-zinc-300"
        >
          {tilemapData.layers.map((layer, index) => (
            <option key={index} value={index}>
              {layer.name}
            </option>
          ))}
        </select>
      </div>

      {activeTool === 'terrain' && <TerrainBrush />}
    </div>
  );
}
