'use client';

import { useEffect, useRef } from 'react';
import { createUiRenderer, type Insets, type TooSmall, type UiRenderer } from '@/lib/gameUi/uiRenderer';
import type { UIScreen } from '@/stores/uiBuilderStore';

interface UIPreviewRendererProps {
  screen: UIScreen;
  selectedWidgetId?: string | null;
  onWidgetClick: (widgetId: string) => void;
  insets?: Insets | undefined;
  onTooSmall?: ((found: TooSmall[]) => void) | null | undefined;
}

const NO_INSETS: Insets = { top: 0, right: 0, bottom: 0, left: 0 };

/**
 * The screen that is being designed, at the size that it has in the game. It is drawn by the
 * renderer that draws it there. A value shows as its name, because no game sets it yet.
 */
export function UIPreviewRenderer({ screen, selectedWidgetId = null, onWidgetClick, insets = NO_INSETS, onTooSmall = null }: UIPreviewRendererProps) {
  const root = useRef<HTMLDivElement>(null);
  const shown = useRef({ screen, selectedWidgetId, onWidgetClick });
  const redraw = useRef(() => {});
  const drawn = useRef<UiRenderer | null>(null);

  useEffect(() => {
    if (!root.current) return;
    const uiOf = (one: UIScreen) => ({
      of: one,
      screens: {
        open: () => [one], override: () => undefined, act: () => false, change: () => false, visible: () => ({}), version: () => 0,
      },
      state: { get: (key: string) => `{{${key}}}` },
    });
    let ui = uiOf(shown.current.screen);
    const renderer = createUiRenderer({
      root: root.current, game: root.current,
      session: {
        ui: () => {
          if (ui.of !== shown.current.screen) ui = uiOf(shown.current.screen);
          return ui;
        },
        onChange: (listener) => {
          redraw.current = listener;
          return () => { redraw.current = () => {}; };
        },
        write: () => false, press: () => false, report: () => {},
      },
      escape: () => false,
      design: { select: (id) => shown.current.onWidgetClick(id), selected: () => shown.current.selectedWidgetId },
    });
    drawn.current = renderer;
    return renderer.destroy;
  }, []);
  useEffect(() => { drawn.current?.setInsets(insets); }, [insets]);
  useEffect(() => {
    drawn.current?.watchSizes(onTooSmall);
    return () => onTooSmall?.([]);
  }, [onTooSmall]);

  useEffect(() => {
    shown.current = { screen, selectedWidgetId, onWidgetClick };
    redraw.current();
  }, [screen, selectedWidgetId, onWidgetClick]);

  return <div ref={root} data-testid="ui-design" className="pointer-events-none absolute inset-0 overflow-hidden" />;
}
