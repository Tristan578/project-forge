'use client';

import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import { screensAtStart, showsInScene } from '@/lib/ui/screenScenes';
import { useEditorStore } from '@/stores/editorStore';
import { UIPreviewRenderer } from './UIPreviewRenderer';

export function UIRuntimeRenderer() {
  const authored = useUIBuilderStore((s) => s.screens);
  const runtime = useUIBuilderStore((s) => s.runtimeScreens);
  const activeSceneId = useEditorStore((s) => s.activeSceneId);

  // Only render visible screens in play mode, and only those of the open scene
  const visibleScreens = (runtime ?? screensAtStart(authored)).filter((s) => s.visible && showsInScene(s, activeSceneId));

  if (visibleScreens.length === 0) return null;

  return (
    <div className="pointer-events-none absolute inset-0 z-20">
      {visibleScreens
        .sort((a, b) => a.zIndex - b.zIndex)
        .map((screen) => (
          <div
            key={screen.id}
            className="absolute inset-0"
            style={{
              zIndex: screen.zIndex,
              pointerEvents: screen.blockInput ? 'auto' : 'none',
            }}
          >
            <UIPreviewRenderer screen={screen} editorMode={false} />
          </div>
        ))}
    </div>
  );
}
