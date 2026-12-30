/**
 * The terrain rule editor on the real store.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@/test/utils/componentTestUtils';
import { useEditorStore } from '@/stores/editorStore';
import { setSpriteDispatcher } from '@/stores/slices/spriteSlice';
import type { AutotileRuleSet, TilemapData } from '@/stores/slices/types';
import { AutotileRuleSets } from '../AutotileRuleSets';
import { TilemapInspector } from '../TilemapInspector';
import { TilemapLayerPanel } from '../TilemapLayerPanel';

const dispatch = vi.fn();
const layer = (name: string, autotileRuleSets?: AutotileRuleSet[]) =>
  ({ name, tiles: [7, null], visible: true, opacity: 1, isCollision: false, ...(autotileRuleSets && { autotileRuleSets }) });
const grass: AutotileRuleSet = { id: 'grass', name: 'Grass', neighbors: 'four', rules: [{ mask: 3, tile: 5 }], defaultTile: 1 };

function open(layers: TilemapData['layers'], component = <AutotileRuleSets />) {
  useEditorStore.setState({
    primaryId: 'map', projectType: '2d', tilemapActiveLayerIndex: null,
    tilemaps: { map: { tilesetAssetId: 't', tileSize: [16, 16], mapSize: [2, 1], origin: 'TopLeft', layers } },
  });
  return render(component);
}
const ruleSets = (index = 0) => useEditorStore.getState().tilemaps.map.layers[index].autotileRuleSets;
const fill = (label: string, value: string) => {
  const field = screen.getByLabelText(label);
  fireEvent.change(field, { target: { value } });
  fireEvent.blur(field);
};

describe('AutotileRuleSets', () => {
  beforeEach(() => { setSpriteDispatcher(dispatch); });
  afterEach(() => { cleanup(); dispatch.mockReset(); });

  it('makes a terrain, and sends it to the engine with the rest of the map', () => {
    open([layer('Ground')]);
    fireEvent.click(screen.getByRole('button', { name: 'New terrain' }));
    expect(ruleSets()).toEqual([{ id: 'terrain-1', name: 'Terrain 1', neighbors: 'four', rules: [], defaultTile: null }]);
    expect(dispatch).toHaveBeenCalledExactlyOnceWith('set_tilemap_data', expect.objectContaining({
      entityId: 'map', layers: [expect.objectContaining({ tiles: [7, null], autotileRuleSets: ruleSets() })],
    }));
  });

  it('gives a new terrain an id that no other one has, and opens it', () => {
    open([layer('Ground', [{ ...grass, id: 'terrain-1' }, { ...grass, id: 'terrain-3' }])]);
    fireEvent.click(screen.getByRole('button', { name: 'New terrain' }));
    expect(ruleSets()?.map(({ id }) => id)).toEqual(['terrain-1', 'terrain-3', 'terrain-2']);
    expect(screen.getByLabelText('Terrain to edit')).toHaveValue('terrain-2');
  });

  it('sets, changes and clears the tile of a situation', () => {
    open([layer('Ground', [grass])]);
    expect(screen.getByLabelText('Tile with terrain at top, right')).toHaveValue(5);
    fill('Tile with terrain at right, bottom', '9');
    fill('Tile with terrain at top, right', '6');
    expect(ruleSets()?.[0].rules).toEqual([{ mask: 6, tile: 9 }, { mask: 3, tile: 6 }]);
    fill('Tile with terrain at right, bottom', '');
    expect(ruleSets()?.[0].rules).toEqual([{ mask: 3, tile: 6 }]);
    fill('Default tile', '');
    expect(ruleSets()?.[0].defaultTile).toBeNull();
  });

  it.each(['-1', '1.5', '4294967296'])('puts the stored tile back instead of %s, which the engine cannot read', (value) => {
    open([layer('Ground', [grass])]);
    fill('Tile with terrain at top, right', value);
    expect(screen.getByLabelText('Tile with terrain at top, right')).toHaveValue(5);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('renames when the field is left, not on each key, and not without a change', () => {
    open([layer('Ground', [grass])]);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Mea' } });
    expect(dispatch).not.toHaveBeenCalled();
    fill('Name', 'Meadow');
    fill('Name', 'Meadow');
    expect(ruleSets()?.[0].name).toBe('Meadow');
    expect(dispatch).toHaveBeenCalledOnce();
  });

  it('changes the neighbors only while no rule depends on them', () => {
    open([layer('Ground', [grass])]);
    expect(screen.getByLabelText(/^Neighbors/)).toBeDisabled();
    fill('Tile with terrain at top, right', '');
    fireEvent.change(screen.getByLabelText(/^Neighbors/), { target: { value: 'eight' } });
    expect(ruleSets()?.[0].neighbors).toBe('eight');
    expect(within(screen.getByRole('list')).getAllByRole('listitem')).toHaveLength(47);
  });

  it('deletes one terrain and keeps the others', () => {
    open([layer('Ground', [grass, { ...grass, id: 'sand', name: 'Sand' }])]);
    fireEvent.change(screen.getByLabelText('Terrain to edit'), { target: { value: 'sand' } });
    fireEvent.click(screen.getByRole('button', { name: 'Delete terrain' }));
    expect(ruleSets()).toEqual([grass]);
  });

  it('edits the first layer when the chosen one is not on this map', () => {
    open([layer('Ground', [grass])]);
    useEditorStore.setState({ tilemapActiveLayerIndex: 4 });
    fill('Default tile', '2');
    expect(ruleSets()?.[0].defaultTile).toBe(2);
  });

  it('is in the inspector, for the layer chosen there', () => {
    open([layer('Ground', [grass]), layer('Walls')], <TilemapInspector />);
    fireEvent.change(screen.getByLabelText('Layer for terrains'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'New terrain' }));
    expect(ruleSets(0)).toEqual([grass]);
    expect(ruleSets(1)).toHaveLength(1);
  });

  it('is in the layer panel, for the active layer', () => {
    open([layer('Ground', [grass]), layer('Walls')], <TilemapLayerPanel />);
    expect(screen.getByLabelText('Terrain to edit')).toHaveValue('grass');
  });
});
