'use client';

import { useSyncExternalStore } from 'react';
import { getRunningSession, onRunningSession } from '@/lib/gameSession/runningSession';
import type { UIScreen, UIWidget } from '@/stores/uiBuilderTypes';
import { UIPreviewRenderer } from './UIPreviewRenderer';

/** Draws the open screens of the game that runs. */
export function UIRuntimeRenderer() {
  const session = useSyncExternalStore(onRunningSession, getRunningSession, () => null);
  useSyncExternalStore(
    (changed) => session?.onChange(changed) ?? (() => {}), () => session?.ui()?.screens.version() ?? -1, () => -1,
  );
  const screens = session?.ui()?.screens;
  if (!screens) return null;
  const withChanges = (screen: UIScreen): UIScreen => ({
    ...screen,
    widgets: screen.widgets.map((widget) => {
      const { text, visible = widget.visible, style } = screens.override(screen.id, widget) ?? {};
      const config = text !== undefined && widget.type === 'text' ? { ...widget.config, content: text } : widget.config;
      return { ...widget, visible, style: { ...widget.style, ...style }, config } as UIWidget;
    }),
  });
  return (
    <div className="pointer-events-none absolute inset-0 z-20">
      {screens.open().map((screen) => (
        <div key={screen.id} className="absolute inset-0" style={{ zIndex: screen.zIndex, pointerEvents: screen.blockInput ? 'auto' : 'none' }}>
          <UIPreviewRenderer screen={withChanges(screen)} editorMode={false} />
        </div>
      ))}
    </div>
  );
}
