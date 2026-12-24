'use client';

import { useEditorStore } from '@/stores/editorStore';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';

/** How many things were collected, until the creator makes a score display (#10674). */
export function SimpleScore() {
  const collected = useEditorStore((s) => s.collectedCount);
  const total = useEditorStore((s) => s.collectibleCount);
  const hasOwnDisplay = useEditorStore((s) => s.hudElements.length > 0);
  const hasOwnScreens = useUIBuilderStore((s) => s.screens.length > 0);
  if (total === 0 || hasOwnDisplay || hasOwnScreens) return null;
  return (
    <p
      role="status"
      className="pointer-events-none absolute left-3 top-2 rounded bg-[var(--sf-bg-surface)]/80 px-3 py-1 text-lg font-bold text-[var(--sf-text)]"
    >
      Collected: {collected} of {total}
    </p>
  );
}
