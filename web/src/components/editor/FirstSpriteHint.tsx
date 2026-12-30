'use client';

import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { Button } from '@spawnforge/ui';
import { useEditorStore } from '@/stores/editorStore';
import { builtinSpriteId } from '@/lib/sprite/builtinSprites';
import { safeGetItem, safeSetItem } from '@/lib/storage/safeLocalStorage';
import { showError } from '@/lib/toast';

const DISMISSED_KEY = 'forge-first-sprite-hint-dismissed';

/** The first step in an empty 2D scene (#10802). A 3D scene starts with light and ground instead. */
export function FirstSpriteHint() {
  const isEmpty2d = useEditorStore((s) => s.projectType === '2d' && s.sceneGraph.rootIds.length === 0);
  const spawnSprite = useEditorStore((s) => s.spawnSprite);
  const selectEntity = useEditorStore((s) => s.selectEntity);
  const [isDismissed, setIsDismissed] = useState(() => safeGetItem(DISMISSED_KEY) !== null);
  const [spriteId, setSpriteId] = useState<string>();
  const isThere = useEditorStore((s) => spriteId !== undefined && s.sceneGraph.nodes[spriteId] !== undefined);

  // Not at once: the engine drops the selection of an object that it has not made yet.
  useEffect(() => {
    if (isThere && spriteId !== undefined) selectEntity(spriteId, 'replace');
  }, [isThere, spriteId, selectEntity]);

  const add = () => {
    const id = spawnSprite({ name: 'Sprite', textureAssetId: builtinSpriteId('hero') });
    if (id === undefined) showError('The sprite could not be added. Try again in a moment.');
    setSpriteId(id);
  };

  if (!isEmpty2d || isDismissed) return null;
  return (
    <div className="absolute left-1/2 top-12 z-10 flex w-max max-w-[calc(100%-1rem)] -translate-x-1/2 items-center gap-2 rounded-lg border border-[var(--sf-border)] bg-[var(--sf-bg-surface)] px-3 py-2 text-sm text-[var(--sf-text)] shadow-lg">
      <span>This scene is empty.</span>
      <Button size="sm" onClick={add}>Add your first sprite</Button>
      <button
        type="button"
        aria-label="Close this hint"
        onClick={() => {
          safeSetItem(DISMISSED_KEY, '1');
          setIsDismissed(true);
        }}
        className="rounded p-1 text-[var(--sf-text-secondary)] hover:text-[var(--sf-text)]"
      >
        <X size={14} />
      </button>
    </div>
  );
}
