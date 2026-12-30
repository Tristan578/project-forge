'use client';

import { useEffect, useRef } from 'react';
import { createUiRenderer } from '@/lib/gameUi/uiRenderer';
import type { UIScreen } from '@/stores/uiBuilderStore';
import { dragWidget } from './dragWidget';

interface UIPreviewRendererProps {
  screen: UIScreen;
  selectedWidgetId?: string | null;
  onWidgetClick: (widgetId: string) => void;
  onWidgetMove: (widgetId: string, x: number, y: number) => void;
}

/**
 * The screen that is being designed, at the size that it has in the game. It is drawn by the
 * renderer that draws it there. A value shows as its name, because no game sets it yet.
 */
export function UIPreviewRenderer({ screen, selectedWidgetId = null, onWidgetClick, onWidgetMove }: UIPreviewRendererProps) {
  const root = useRef<HTMLDivElement>(null);
  const shown = useRef({ screen, selectedWidgetId, onWidgetClick, onWidgetMove });
  const redraw = useRef(() => {});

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
      design: {
        select: (id) => shown.current.onWidgetClick(id), selected: () => shown.current.selectedWidgetId,
        grab: (widget, element, area, event) => dragWidget(widget, element, area, event, (x, y) => shown.current.onWidgetMove(widget.id, x, y)),
      },
    });
    return renderer.destroy;
  }, []);

  useEffect(() => {
    shown.current = { screen, selectedWidgetId, onWidgetClick, onWidgetMove };
    redraw.current();
  }, [screen, selectedWidgetId, onWidgetClick, onWidgetMove]);

  return <div ref={root} data-testid="ui-design" className="pointer-events-none absolute inset-0 overflow-hidden" />;
}
