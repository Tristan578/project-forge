'use client';

/** Linked prefabs by hand. The assistant's tools call the same functions (#10049). */
import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { Button, Card, Select } from '@spawnforge/ui';
import { Boxes } from 'lucide-react';
import {
  addNestedPrefab,
  getBuiltInPrefabs,
  listAllPrefabs,
  subscribeToPrefabChanges,
  type PrefabInstanceOpResult,
} from '@/lib/prefabs/prefabStore';
import { applyPrefab, placedInstances, placePrefabInstance, type PlacedInstance, type PrefabApplied, type PrefabEditor } from '@/lib/prefabs/prefabScene';
import { showError, showSuccess } from '@/lib/toast';
import { getCommandDispatcher, useEditorStore } from '@/stores/editorStore';

/** Wait for a pause, because a drag changes the scene in every frame. */
const READ_DELAY_MS = 300;

const count = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;

function editor(): PrefabEditor {
  return {
    store: useEditorStore.getState(),
    dispatchCommand: getCommandDispatcher() ?? (() => ({ success: false })),
  };
}

function appliedText({ instances, updated, added, kept }: PrefabApplied): string {
  if (instances === 0) return 'No instance is in the scene.';
  return [
    `Updated ${updated} of ${count(instances, 'instance')}.`,
    added > 0 && `Added ${count(added, 'nested object')}.`,
    kept.length > 0 && `${count(kept.length, 'instance')} kept what was changed on ${kept.length === 1 ? 'it' : 'them'}.`,
  ].filter(Boolean).join(' ');
}

/** The objects of a prefab, read again when the library, the scene or the history changes. */
function usePlacedInstances(prefabId: string, revision: number): PlacedInstance[] | null {
  const [placed, setPlaced] = useState<PlacedInstance[] | null>(null);
  const sceneGraph = useEditorStore((s) => s.sceneGraph);
  const undoDescription = useEditorStore((s) => s.undoDescription);
  const redoDescription = useEditorStore((s) => s.redoDescription);
  const transform = useEditorStore((s) => s.primaryTransform);
  const mode = useEditorStore((s) => s.engineMode);
  useEffect(() => {
    // A game moves and changes objects, and Stop puts them back.
    if (mode !== 'edit') return undefined;
    let isCurrent = true;
    const timer = setTimeout(() => {
      void placedInstances(editor(), prefabId).then((found) => { if (isCurrent) setPlaced(found); });
    }, READ_DELAY_MS);
    return () => { isCurrent = false; clearTimeout(timer); };
  }, [prefabId, revision, sceneGraph, undoDescription, redoDescription, transform, mode]);
  return placed;
}

/** One object in the scene, with what is its own. A click selects it. */
function InstanceRow({ instance: { link, now, overridden } }: { instance: PlacedInstance }) {
  const selectEntity = useEditorStore((s) => s.selectEntity);
  return (
    <li>
      <Button variant="ghost" size="sm" className="w-full justify-between gap-2" onClick={() => selectEntity(link.entityId, 'replace')}>
        <span className="truncate">{now.name}</span>
        <span className="text-[var(--sf-text-secondary)]">
          {overridden.length === 0 ? 'follows the prefab' : `own: ${overridden.join(', ')}`}
        </span>
      </Button>
    </li>
  );
}

/** Place, nest and update linked prefabs, and see what is different on each one. */
export function PrefabLibraryPanel() {
  const sourceId = useId();
  const childId = useId();
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  useEffect(() => subscribeToPrefabChanges(refresh), [refresh]);
  const prefabs = useMemo(() => {
    void revision;
    return listAllPrefabs();
  }, [revision]);
  const [selection, setSelection] = useState('');
  const [childSelection, setChildSelection] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  // A deleted prefab cannot stay selected.
  const source = prefabs.find((prefab) => prefab.id === selection) ?? prefabs[0];
  const child = prefabs.find((prefab) => prefab.id === childSelection) ?? prefabs[0];
  const placed = usePlacedInstances(source?.id ?? '', revision);
  const primaryId = useEditorStore((s) => s.primaryId);

  async function run<T>(change: () => PrefabInstanceOpResult<T> | Promise<PrefabInstanceOpResult<T>>, text: (value: T) => string) {
    setIsBusy(true);
    try {
      const done = await change();
      if (done.ok) showSuccess(text(done.value));
      else if (done.cycle) showError(`A prefab cannot contain itself: ${done.cycle.map((id) => prefabs.find((prefab) => prefab.id === id)?.name ?? id).join(' → ')}`);
      else showError(done.error);
    } catch {
      showError('The browser has no room to keep the change.');
    } finally {
      setIsBusy(false);
    }
  }

  if (!source || !child) {
    return (
      <div className="flex flex-1 items-center justify-center p-4">
        <Card className="w-full border-dashed text-center">
          <div className="flex flex-col items-center gap-3">
            <Boxes size={28} className="text-[var(--sf-text-secondary)]" aria-hidden="true" />
            <div className="space-y-1">
              <h3 className="text-sm font-medium">No prefabs yet</h3>
              <p className="text-xs text-[var(--sf-text-secondary)]">
                Save an object as a prefab to use it again.
              </p>
            </div>
          </div>
        </Card>
      </div>
    );
  }
  const isBuiltIn = getBuiltInPrefabs().some((prefab) => prefab.id === source.id);
  const options = prefabs.map((prefab) => ({ value: prefab.id, label: `${prefab.name} (${prefab.category})` }));
  return (
    <div className="flex flex-col gap-3 overflow-y-auto p-2 text-[var(--sf-text-secondary)]">
      <div className="flex flex-col gap-1 text-xs">
        <label htmlFor={sourceId}>Prefab</label>
        <Select className="min-h-[44px] sm:min-h-0" id={sourceId} value={source.id} options={options}
          onChange={(event) => setSelection(event.target.value)} />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={isBusy}
          onClick={() => void run(() => placePrefabInstance(editor(), source.id), () => `Placed ${source.name}. It follows the prefab.`)}>
          Place linked
        </Button>
        <Button size="sm" variant="outline" disabled={isBusy}
          onClick={() => void run(() => applyPrefab(editor(), source.id), appliedText)}>
          Update instances
        </Button>
        {!isBuiltIn && (
          <Button size="sm" variant="outline" disabled={isBusy || !primaryId}
            title={primaryId ? 'Make the prefab like the selected object, and update its instances' : 'Select an object first'}
            onClick={() => void run(() => applyPrefab(editor(), source.id, primaryId ?? undefined), (done) => `${source.name} is like the selected object now. ${appliedText(done)}`)}>
            Update from selected
          </Button>
        )}
      </div>
      {isBuiltIn ? (
        <p className="text-xs">A built-in prefab cannot be changed. Save an object as a prefab of your own to nest others in it.</p>
      ) : (
        <div className="flex flex-col gap-1 text-xs">
          <label htmlFor={childId}>Nest inside {source.name}</label>
          <div className="flex gap-2">
            <Select className="min-h-[44px] sm:min-h-0" id={childId} value={child.id} options={options}
              onChange={(event) => setChildSelection(event.target.value)} />
            <Button size="sm" variant="outline" disabled={isBusy}
              onClick={() => void run(() => addNestedPrefab(source.id, child.id), () => `${child.name} is in ${source.name}. Update the instances to add it to them.`)}>
              Nest
            </Button>
          </div>
        </div>
      )}
      <div className="flex flex-col gap-1 text-xs">
        <span>In the scene{placed ? ` (${placed.length})` : ''}</span>
        {!placed && <p>The scene is not ready.</p>}
        {placed?.length === 0 && <p>No linked instance of this prefab.</p>}
        {placed && placed.length > 0 && (
          <ul className="flex flex-col gap-1">{placed.map((instance) => <InstanceRow key={instance.link.instanceId} instance={instance} />)}</ul>
        )}
      </div>
    </div>
  );
}
