'use client';

import { useId, useState, type FocusEvent } from 'react';
import { Button, Input, Select } from '@spawnforge/ui';
import { useEditorStore } from '@/stores/editorStore';
import type { AutotileRuleSet } from '@/stores/slices/types';
import { terrainSituations } from '@/lib/tilemap/terrainMasks';

const PICTURE = ['top left', 'top', 'top right', 'left', 'center', 'right', 'bottom left', 'bottom', 'bottom right'];
const FIELD = 'min-h-[44px] sm:min-h-0';
const MAX_TILE = 0xffff_ffff;

interface TileFieldProps {
  label: string;
  tile: number | null;
  onChange: (tile: number | null) => void;
}

/** Written when it is left, not on each key: every change is one step of Undo. */
function TileField({ label, tile, onChange }: TileFieldProps) {
  const handleBlur = ({ currentTarget: input }: FocusEvent<HTMLInputElement>) => {
    const next = input.value === '' ? null : Number(input.value);
    // A browser reports text that is no number as an empty value.
    if (input.validity.badInput || (next !== null && (!Number.isInteger(next) || next < 0 || next > MAX_TILE))) {
      input.value = tile === null ? '' : String(tile);
    } else if (next !== tile) onChange(next);
  };
  return (
    <Input
      className={FIELD}
      type="number"
      min={0}
      step={1}
      aria-label={label}
      key={tile}
      defaultValue={tile ?? ''}
      onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }}
      onBlur={handleBlur}
    />
  );
}

/** The terrains of the active layer: which tile a cell gets for the neighbors it has. */
export function AutotileRuleSets() {
  const id = useId();
  const primaryId = useEditorStore((s) => s.primaryId);
  const tilemap = useEditorStore((s) => primaryId ? s.tilemaps?.[primaryId] : null);
  const chosenLayer = useEditorStore((s) => s.tilemapActiveLayerIndex ?? 0);
  const setTilemapData = useEditorStore((s) => s.setTilemapData);
  const [selectedId, setSelectedId] = useState('');

  // The choice outlives the selection, and the next tilemap can have fewer layers.
  const activeLayer = tilemap?.layers[chosenLayer] ? chosenLayer : 0;
  const layer = tilemap?.layers[activeLayer];
  if (!primaryId || !tilemap || !layer) return null;

  const ruleSets = layer.autotileRuleSets ?? [];
  const ruleSet = ruleSets.find((set) => set.id === selectedId) ?? ruleSets[0];

  const save = (autotileRuleSets: AutotileRuleSet[]) => setTilemapData(primaryId, {
    ...tilemap,
    layers: tilemap.layers.map((other, index) => index === activeLayer ? { ...other, autotileRuleSets } : other),
  });
  const update = (change: Partial<AutotileRuleSet>) =>
    save(ruleSets.map((set) => set === ruleSet ? { ...set, ...change } : set));

  const add = () => {
    let number = 1;
    while (ruleSets.some((set) => set.id === `terrain-${number}`)) number++;
    const added: AutotileRuleSet = { id: `terrain-${number}`, name: `Terrain ${number}`, neighbors: 'four', rules: [], defaultTile: null };
    save([...ruleSets, added]);
    setSelectedId(added.id);
  };

  // Another terrain starts with fields of its own.
  const fieldKey = `${primaryId}-${activeLayer}-${ruleSet?.id}`;

  return (
    <section
      className="space-y-2 rounded border border-[var(--sf-border)] bg-[var(--sf-bg-surface)] p-3 text-[var(--sf-text)]"
      aria-labelledby={`${id}-title`}
    >
      <h4 id={`${id}-title`} className="text-xs font-medium">Terrains of {layer.name || `Layer ${activeLayer + 1}`}</h4>
      <p className="text-xs text-[var(--sf-text-secondary)]">
        A terrain picks the tile of a cell from its neighbors, so edges and corners join.
      </p>
      {ruleSet && (
        <>
          <Select
            className={FIELD}
            aria-label="Terrain to edit"
            value={ruleSet.id}
            onChange={(event) => setSelectedId(event.target.value)}
            options={ruleSets.map((set) => ({ value: set.id, label: set.name || set.id }))}
          />
          <label htmlFor={`${id}-name`} className="text-xs">Name</label>
          <Input
            className={FIELD}
            id={`${id}-name`}
            key={`${fieldKey}-${ruleSet.name}`}
            defaultValue={ruleSet.name}
            onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }}
            onBlur={(event) => { if (event.target.value !== ruleSet.name) update({ name: event.target.value }); }}
          />
          <p className="text-xs text-[var(--sf-text-secondary)]">Id for scripts: <code>{ruleSet.id}</code></p>
          <label htmlFor={`${id}-neighbors`} className="text-xs">Neighbors{ruleSet.rules.length > 0 && ' (clear the tiles below to change)'}</label>
          <Select
            className={FIELD}
            id={`${id}-neighbors`}
            value={ruleSet.neighbors}
            disabled={ruleSet.rules.length > 0}
            onChange={(event) => update({ neighbors: event.target.value === 'eight' ? 'eight' : 'four' })}
            options={[{ value: 'four', label: '4: the sides' }, { value: 'eight', label: '8: sides and corners' }]}
          />
          <p className="text-xs">Tile numbers, counted from 0. A cell without a tile of its own gets the default.</p>
          <div className="flex items-center gap-2 text-xs">
            Default
            <TileField key={`${fieldKey}-default`} label="Default tile" tile={ruleSet.defaultTile} onChange={(defaultTile) => update({ defaultTile })} />
          </div>
          <ul className="grid max-h-64 grid-cols-4 gap-2 overflow-y-auto">
            {terrainSituations(ruleSet.neighbors).map(({ mask, around }) => {
              const others = ruleSet.rules.filter((rule) => rule.mask !== mask);
              const tile = ruleSet.rules.find((rule) => rule.mask === mask)?.tile ?? null;
              const label = around.length > 0 ? `Tile with terrain at ${around.join(', ')}` : 'Tile with no terrain around';
              return (
                <li key={mask} className="space-y-1" title={label}>
                  <div aria-hidden="true" className="mx-auto grid w-6 grid-cols-3 gap-px">
                    {PICTURE.map((place) => (
                      <span
                        key={place}
                        className={`h-2 ${place === 'center' ? 'bg-[var(--sf-accent)]' : around.includes(place) ? 'bg-[var(--sf-text)]' : 'bg-[var(--sf-border)]'}`}
                      />
                    ))}
                  </div>
                  <TileField
                    key={fieldKey}
                    label={label}
                    tile={tile}
                    onChange={(next) => update({ rules: next === null ? others : [...others, { mask, tile: next }] })}
                  />
                </li>
              );
            })}
          </ul>
          <Button type="button" size="sm" variant="outline" className="w-full" onClick={() => save(ruleSets.filter((set) => set !== ruleSet))}>
            Delete terrain
          </Button>
        </>
      )}
      <Button type="button" size="sm" className="w-full" onClick={add}>New terrain</Button>
    </section>
  );
}
