'use client';

import { useEffect } from 'react';
import { EDITOR_CANVAS_ID } from '@/lib/engine/canvasId';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import { UIPreviewRenderer } from './UIPreviewRenderer';

export function UICanvasOverlay() {
  const activeScreenId = useUIBuilderStore((s) => s.activeScreenId);
  const screens = useUIBuilderStore((s) => s.screens);
  const selectedWidgetId = useUIBuilderStore((s) => s.selectedWidgetId);
  const selectWidget = useUIBuilderStore((s) => s.selectWidget);
  const moveWidget = useUIBuilderStore((s) => s.moveWidget);
  const showGrid = useUIBuilderStore((s) => s.showGrid);

  // The view behind the screen stays usable, so a click beside the widgets goes there.
  useEffect(() => {
    const canvas = document.getElementById(EDITOR_CANVAS_ID);
    const leave = () => selectWidget(null);
    canvas?.addEventListener('click', leave);
    return () => canvas?.removeEventListener('click', leave);
  }, [selectWidget]);

  const activeScreen = screens.find((s) => s.id === activeScreenId);

  if (!activeScreen) return null;

  return (
    <div className="pointer-events-none absolute inset-0 isolate z-0">
      {/* Grid overlay */}
      {showGrid && (
        <div
          className="absolute inset-0"
          style={{
            backgroundImage:
              'linear-gradient(to right, rgba(255,255,255,0.05) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.05) 1px, transparent 1px)',
            backgroundSize: '5% 5%',
          }}
        />
      )}

      {/* Widget preview */}
      <UIPreviewRenderer
        screen={activeScreen} selectedWidgetId={selectedWidgetId} onWidgetClick={selectWidget}
        onWidgetMove={(id, x, y) => moveWidget(activeScreen.id, id, x, y)}
      />
    </div>
  );
}
