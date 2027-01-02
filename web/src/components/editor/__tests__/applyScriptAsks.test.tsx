/**
 * The panels that put a finished script on the selected object, with the real store.
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentType } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@/test/utils/componentTestUtils';
import { useEditorStore } from '@/stores/editorStore';
import { saveScript } from '@/stores/scriptLibraryStore';
import { BehaviorTreePanel } from '../BehaviorTreePanel';
import { SaveSystemPanel } from '../SaveSystemPanel';
import { ScriptExplorerPanel } from '../ScriptExplorerPanel';

const press = async (name: string | RegExp) => {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
};

const PANELS: [string, ComponentType, () => Promise<void>][] = [
  ['Save System', SaveSystemPanel, async () => {
    await press('Analyze Scene');
    await press(/generate save system/i);
    await press('Apply Script to Entity');
  }],
  ['Behavior Tree', BehaviorTreePanel, async () => {
    await press('Toggle preset library');
    await press('Apply Patrol preset');
    await press('Apply behavior to selected entity');
  }],
  ['Script library', ScriptExplorerPanel, async () => {
    await press(/^Library/);
    await press('Attach Spinner to the selected entity');
  }],
];

describe.each(PANELS)('%s', (_name, Panel, apply) => {
  const setScript = vi.fn();
  const own = { source: 'forge.log("mine");', enabled: true };

  beforeEach(() => {
    localStorage.clear();
    setScript.mockClear();
    saveScript('Spinner', 'forge.log("spin");', '', []);
    useEditorStore.setState({
      setScript,
      primaryId: 'player',
      allScripts: { player: own },
      sceneGraph: {
        nodes: { player: { entityId: 'player', name: 'Player', parentId: null, children: [], components: [], visible: true } },
        rootIds: ['player'],
      },
    });
    render(<Panel />);
  });
  afterEach(cleanup);

  it('keeps the own script of the object unless the creator agrees', async () => {
    await apply();
    expect(setScript).not.toHaveBeenCalled();
    expect(screen.getByRole('alertdialog').textContent).toContain('"Player" already has a script');
    await press('Cancel');
    expect(setScript).not.toHaveBeenCalled();
  });

  it('replaces it after Confirm', async () => {
    await apply();
    await press('Confirm');
    expect(setScript).toHaveBeenCalledTimes(1);
    expect(setScript.mock.calls[0][0]).toBe('player');
  });

  it('does not ask for an object without a script', async () => {
    useEditorStore.setState({ allScripts: {} });
    await apply();
    expect(setScript).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});
