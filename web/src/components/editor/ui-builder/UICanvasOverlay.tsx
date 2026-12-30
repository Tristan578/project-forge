'use client';

import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import type { Insets, TooSmall } from '@/lib/gameUi/uiRenderer';
import { UIPreviewRenderer } from './UIPreviewRenderer';

export function UICanvasOverlay({ insets, onTooSmall }: { insets?: Insets | undefined; onTooSmall?: ((found: TooSmall[]) => void) | null }) {
  const activeScreenId = useUIBuilderStore((s) => s.activeScreenId);
  const screens = useUIBuilderStore((s) => s.screens);
  const selectedWidgetId = useUIBuilderStore((s) => s.selectedWidgetId);
  const selectWidget = useUIBuilderStore((s) => s.selectWidget);
  const showGrid = useUIBuilderStore((s) => s.showGrid);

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
      <UIPreviewRenderer screen={activeScreen} selectedWidgetId={selectedWidgetId} onWidgetClick={selectWidget} insets={insets} onTooSmall={onTooSmall} />
    </div>
  );
}
