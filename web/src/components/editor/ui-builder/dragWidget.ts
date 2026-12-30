import { resolveWidgetRect } from '@/lib/gameUi/widgetRenderer';
import type { UIWidget } from '@/stores/uiBuilderTypes';

/** A pointer that goes less far than this only presses. */
const DRAG_FROM = 4;
const ENDS = ['pointerup', 'pointercancel'] as const;

/**
 * Let a widget follow the pointer that has just pressed on it. It is moved where the pointer lets go,
 * and as a whole into the area, where one can take hold of it again.
 * @param area What the place of the widget is a share of.
 * @param move Gets the new place, in percent.
 */
export function dragWidget(widget: UIWidget, element: HTMLElement, area: HTMLElement, start: PointerEvent, move: (x: number, y: number) => void): void {
  if (start.button !== 0) return;
  const { width, height } = area.getBoundingClientRect();
  // The page can show the whole view smaller than it is.
  const zoom = width / area.clientWidth;
  // From its place, which its anchor decides, to its edges.
  const edge = resolveWidgetRect({ ...widget, x: 0, y: 0 }, area.clientWidth, area.clientHeight);
  let by: { x: number; y: number } | null = null;
  const follow = ({ clientX, clientY, pointerId }: PointerEvent) => {
    if (pointerId !== start.pointerId) return;
    const x = clientX - start.clientX;
    const y = clientY - start.clientY;
    if (!by && Math.hypot(x, y) < DRAG_FROM) return;
    by = { x, y };
    element.style.translate = `${x / zoom}px ${y / zoom}px`;
  };
  const end = (event: PointerEvent) => {
    if (event.pointerId !== start.pointerId) return;
    element.removeEventListener('pointermove', follow);
    for (const type of ENDS) element.removeEventListener(type, end);
    element.style.translate = '';
    const place = (from: number, share: number, before: number, size: number, whole: number) => {
      const ends = [(0 - before) / whole, (whole - before - size) / whole];
      // One that is larger than the area has them the other way round, and covers it.
      const inside = Math.max(Math.min(...ends), Math.min(Math.max(...ends), from / 100 + share));
      return Math.round(inside * 1000) / 10;
    };
    if (by && event.type === 'pointerup') {
      move(place(widget.x, by.x / width, edge.left, edge.width, area.clientWidth), place(widget.y, by.y / height, edge.top, edge.height, area.clientHeight));
    }
  };
  element.setPointerCapture?.(start.pointerId);
  element.addEventListener('pointermove', follow);
  for (const type of ENDS) element.addEventListener(type, end);
}
