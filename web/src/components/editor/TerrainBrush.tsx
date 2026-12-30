'use client';

import { useId, useState } from 'react';
import { Button, Input, Select } from '@spawnforge/ui';
import { useEditorStore } from '@/stores/editorStore';

const REGION_FIELDS = [
  { key: 'x', label: 'X', min: 0 },
  { key: 'y', label: 'Y', min: 0 },
  { key: 'width', label: 'Width', min: 1 },
  { key: 'height', label: 'Height', min: 1 },
] as const;

/** Paints a region of the active layer with one of its terrains. The engine picks the tiles. */
export function TerrainBrush() {
  const id = useId();
  const primaryId = useEditorStore((s) => s.primaryId);
  const layers = useEditorStore((s) => primaryId ? s.tilemaps?.[primaryId]?.layers : undefined);
  const chosenLayer = useEditorStore((s) => s.tilemapActiveLayerIndex ?? 0);
  const paintTerrainRegion = useEditorStore((s) => s.paintTerrainRegion);
  const [selectedId, setSelectedId] = useState('');
  const [region, setRegion] = useState({ x: '0', y: '0', width: '1', height: '1' });
  const [result, setResult] = useState<{ entityId: string; text: string; isError: boolean } | null>(null);

  const activeLayer = layers?.[chosenLayer] ? chosenLayer : 0;
  const ruleSets = layers?.[activeLayer]?.autotileRuleSets ?? [];
  const ruleSet = ruleSets.find((set) => set.id === selectedId) ?? ruleSets[0];
  if (!primaryId || !ruleSet) {
    return <p className="text-xs text-[var(--sf-text-secondary)]">This layer has no terrain to paint with yet.</p>;
  }

  const isWhole = REGION_FIELDS.every(({ key, min }) => region[key].trim() !== '' && Number.isInteger(Number(region[key])) && Number(region[key]) >= min);

  const paint = async () => {
    const [x, y, width, height] = REGION_FIELDS.map(({ key }) => Number(region[key]));
    setResult(null);
    const answer = await paintTerrainRegion(primaryId, activeLayer, { x, y, width, height }, ruleSet.id);
    setResult({
      entityId: primaryId,
      isError: answer.status !== 'done',
      text: answer.status === 'done' ? `Painted ${width}x${height} cells at (${x}, ${y}).`
        : answer.status === 'unanswered' ? 'The engine did not answer in time. Look at the map before you try again.'
          : `Nothing was painted: ${answer.reason ?? 'the engine did not take the command'}`,
    });
  };

  return (
    <div className="space-y-2 text-[var(--sf-text)]">
      <Select
        className="min-h-[44px] sm:min-h-0"
        aria-label="Terrain to paint"
        value={ruleSet.id}
        onChange={(event) => setSelectedId(event.target.value)}
        options={ruleSets.map((set) => ({ value: set.id, label: set.name || set.id }))}
      />
      <div className="grid grid-cols-4 gap-2">
        {REGION_FIELDS.map(({ key, label, min }) => (
          <div key={key}>
            <label htmlFor={`${id}-${key}`} className="text-xs">{label}</label>
            <Input
              className="min-h-[44px] sm:min-h-0"
              id={`${id}-${key}`}
              type="number"
              min={min}
              step={1}
              value={region[key]}
              onChange={(event) => setRegion({ ...region, [key]: event.target.value })}
            />
          </div>
        ))}
      </div>
      <Button type="button" size="sm" className="w-full" disabled={!isWhole} onClick={() => { void paint(); }}>Paint terrain</Button>
      {result?.entityId === primaryId && (
        <p role={result.isError ? 'alert' : 'status'} className="text-xs text-[var(--sf-text-secondary)]">{result.text}</p>
      )}
    </div>
  );
}
