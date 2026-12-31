import { useEffect } from 'react';
import { useEditorStore } from '@/stores/editorStore';
import { elementsFor } from '@/stores/slices/editModeSlice';
import { eventToKeyCombo, getEffectiveKey, getMergedBindings } from '@/lib/workspace/keybindings';
import { isOutsideTheScene } from '@/lib/workspace/pendingEdits';

const SELECT: Partial<Record<string, 'all' | 'none' | 'invert'>> = {
  'select-all': 'all',
  deselect: 'none',
  'invert-selection': 'invert',
};

/**
 * While a mesh is edited, the selection keys and Delete work on its parts. Without this,
 * Escape takes the object out of the selection, and Delete removes the whole object.
 */
export function useEditModeShortcuts(): void {
  const editing = useEditorStore((s) => s.editModeActive && s.engineMode === 'edit');

  useEffect(() => {
    if (!editing) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || isOutsideTheScene(e.target)) return;
      const combo = eventToKeyCombo(e);
      const action = getMergedBindings().find((binding) => getEffectiveKey(binding) === combo)?.action ?? '';
      const which = SELECT[action];
      // Escape also closes menus.
      const isInMenu = !(e.target instanceof HTMLCanvasElement || e.target === document.body);
      if ((!which && action !== 'delete') || (which === 'none' && isInMenu)) return;
      e.preventDefault();
      e.stopPropagation();
      const store = useEditorStore.getState();
      if (which) {
        store.selectElements(elementsFor(which, store));
      } else if (store.selectedIndices.length > 0) {
        store.performMeshOperation('delete', { indices: store.selectedIndices, mode: store.selectionMode });
      }
    };
    // Before the canvas and the sidebar, which have the same keys for whole objects.
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [editing]);
}
