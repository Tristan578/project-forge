/**
 * The terrain brush on the real store, with the engine answering as it does.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@/test/utils/componentTestUtils';
import { answerMeshOperation, type MeshOperationAnswer } from '@/lib/engine/meshOperations';
import { useEditorStore } from '@/stores/editorStore';
import { setSpriteDispatcher } from '@/stores/slices/spriteSlice';
import type { AutotileRuleSet } from '@/stores/slices/types';
import { TerrainBrush } from '../TerrainBrush';
import { TilemapInspector } from '../TilemapInspector';
import { TilemapToolbar } from '../TilemapToolbar';

const grass: AutotileRuleSet = { id: 'grass', name: 'Grass', neighbors: 'four', rules: [], defaultTile: 1 };
const dispatch = vi.fn<(command: string, payload: unknown) => { success: boolean; error?: string }>();

const map = (ruleSets?: AutotileRuleSet[]) => ({
  tilesetAssetId: 't', tileSize: [16, 16] as [number, number], mapSize: [4, 3] as [number, number], origin: 'TopLeft' as const,
  layers: [undefined, ruleSets].map((autotileRuleSets, index) =>
    ({ name: `Layer ${index}`, tiles: Array(12).fill(null), visible: true, opacity: 1, isCollision: false, ...(autotileRuleSets && { autotileRuleSets }) })),
});
const paintRegion = (region: Record<string, string>) => {
  for (const [label, value] of Object.entries(region)) fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: 'Paint terrain' }));
};
const answer = (reply: MeshOperationAnswer) => act(async () => {
  answerMeshOperation((dispatch.mock.lastCall?.[1] as { requestId: string }).requestId, reply);
});

describe('TerrainBrush', () => {
  beforeEach(() => {
    dispatch.mockReturnValue({ success: true });
    setSpriteDispatcher(dispatch);
    useEditorStore.setState({
      primaryId: 'map', projectType: '2d', tilemapActiveTool: null, tilemapActiveLayerIndex: 1,
      tilemaps: { map: map([grass, { ...grass, id: 'sand', name: 'Sand' }]), other: map([grass]) },
    });
  });
  afterEach(() => { cleanup(); dispatch.mockReset(); });

  it('sends one command for the region, and says when it is painted', async () => {
    render(<TerrainBrush />);
    fireEvent.change(screen.getByLabelText('Terrain to paint'), { target: { value: 'sand' } });
    paintRegion({ X: '1', Y: '0', Width: '3', Height: '2' });
    expect(dispatch).toHaveBeenCalledExactlyOnceWith('paint_terrain_region', {
      entityId: 'map', layer: 1, x: 1, y: 0, width: 3, height: 2, ruleSetId: 'sand', requestId: expect.any(String),
    });
    await answer({ status: 'done', name: '', entityId: 'map', leftOut: '', gone: 0 });
    expect(screen.getByRole('status')).toHaveTextContent('Painted 3x2 cells at (1, 0).');
  });

  it('shows why the engine refused, on the object that it was about', async () => {
    render(<TerrainBrush />);
    paintRegion({ Width: '9' });
    await answer({ status: 'refused', reason: 'the region leaves the map' });
    expect(screen.getByRole('alert')).toHaveTextContent('Nothing was painted: the region leaves the map');
    act(() => useEditorStore.setState({ primaryId: 'other' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says so when the engine does not take the command', async () => {
    setSpriteDispatcher(null);
    render(<TerrainBrush />);
    paintRegion({});
    expect(await screen.findByRole('alert')).toHaveTextContent('The engine is not ready');
  });

  it.each([{ X: '' }, { X: '-1' }, { Y: '0.5' }, { Width: '0' }, { Height: '0' }])('does not send %o', (region) => {
    render(<TerrainBrush />);
    paintRegion(region);
    expect(screen.getByRole('button', { name: 'Paint terrain' })).toBeDisabled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('asks for a terrain first on a layer without one', () => {
    useEditorStore.setState({ tilemapActiveLayerIndex: 0 });
    render(<TerrainBrush />);
    expect(screen.getByText(/no terrain to paint with/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('is a tool of the toolbar', () => {
    render(<TilemapToolbar />);
    expect(screen.queryByRole('button', { name: 'Paint terrain' })).toBeNull();
    fireEvent.click(screen.getByTitle('Terrain'));
    expect(screen.getByRole('button', { name: 'Paint terrain' })).toBeInTheDocument();
  });

  it('is in the inspector', () => {
    render(<TilemapInspector />);
    expect(screen.getByRole('button', { name: 'Paint terrain' })).toBeInTheDocument();
  });
});
