import type { WidgetConstraints } from '@/stores/uiBuilderTypes';

/**
 * Minimal shape needed to resolve a widget's on-screen box: percentage
 * position/size, a 9-point anchor, and optional pixel constraints. The UI
 * builder, Play and the export (which has its own copy of the rules in
 * `web/src/lib/export/uiRuntime.ts`) place a widget in the same way.
 */
export interface WidgetPosition {
  x: number;
  y: number;
  width: number;
  height: number;
  anchor: string;
  constraints?: WidgetConstraints | null;
}

export interface ResolvedRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export type { WidgetConstraints };

export const DEFAULT_WIDGET_CONSTRAINTS: WidgetConstraints = {
  offsetX: 0,
  offsetY: 0,
  minWidth: null,
  maxWidth: null,
  minHeight: null,
  maxHeight: null,
};

function finiteOr(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function nonNegBoundOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return null;
  // A negative size bound is meaningless; clamp to 0 rather than emit a broken
  // (potentially empty) widget.
  return Math.max(0, n);
}

/**
 * Repair arbitrary/untrusted constraint input into a safe, fully-populated
 * `WidgetConstraints`, or `null` when there are no constraints at all. This is
 * the recovery layer for the "invalid work shows actionable errors instead of
 * empty widgets" scenario: NaN offsets collapse to 0, negative or non-finite
 * size bounds collapse to a safe value/`null`, and a fully-absent input stays
 * `null` (pure percentage positioning).
 */
export function normalizeConstraints(raw: unknown): WidgetConstraints | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'object') return null;
  const c = raw as Partial<Record<keyof WidgetConstraints, unknown>>;
  return {
    offsetX: finiteOr(c.offsetX, 0),
    offsetY: finiteOr(c.offsetY, 0),
    minWidth: nonNegBoundOrNull(c.minWidth),
    maxWidth: nonNegBoundOrNull(c.maxWidth),
    minHeight: nonNegBoundOrNull(c.minHeight),
    maxHeight: nonNegBoundOrNull(c.maxHeight),
  };
}

/**
 * Clamp a base pixel size against optional min/max bounds, matching CSS
 * resolution order: max is applied first, then min wins (so `min > max`
 * resolves to `min`, never a collapsed/negative box).
 */
export function clampSize(base: number, min: number | null, max: number | null): number {
  let v = Number.isFinite(base) ? base : 0;
  if (max !== null && Number.isFinite(max)) v = Math.min(v, max);
  if (min !== null && Number.isFinite(min)) v = Math.max(v, min);
  return Math.max(0, v);
}

/** Horizontal anchor factor: 0 = left edge, 0.5 = centered, 1 = right edge. */
function horizontalFactor(anchor: string): number {
  if (anchor === 'top_center' || anchor === 'center' || anchor === 'bottom_center') return 0.5;
  if (anchor === 'top_right' || anchor === 'center_right' || anchor === 'bottom_right') return 1;
  // Unknown/missing anchor falls back to absolute (top-left) positioning.
  return 0;
}

/** Vertical anchor factor: 0 = top edge, 0.5 = centered, 1 = bottom edge. */
function verticalFactor(anchor: string): number {
  if (anchor === 'center_left' || anchor === 'center' || anchor === 'center_right') return 0.5;
  if (anchor === 'bottom_left' || anchor === 'bottom_center' || anchor === 'bottom_right') return 1;
  return 0;
}

/** Where a widget is, in pixels, in a box of this size. Offsets and bounds are pixels, the rest is a share of the box. */
export function resolveWidgetRect(
  widget: WidgetPosition,
  containerWidthPx: number,
  containerHeightPx: number
): ResolvedRect {
  const c = normalizeConstraints(widget.constraints);
  const cw = finiteOr(containerWidthPx, 0);
  const ch = finiteOr(containerHeightPx, 0);

  const baseW = (finiteOr(widget.width, 0) / 100) * cw;
  const baseH = (finiteOr(widget.height, 0) / 100) * ch;
  const width = clampSize(baseW, c?.minWidth ?? null, c?.maxWidth ?? null);
  const height = clampSize(baseH, c?.minHeight ?? null, c?.maxHeight ?? null);

  const anchor = widget.anchor || 'top_left';
  const kx = horizontalFactor(anchor);
  const ky = verticalFactor(anchor);
  const offX = c?.offsetX ?? 0;
  const offY = c?.offsetY ?? 0;

  const left = (finiteOr(widget.x, 0) / 100) * cw + offX - kx * width;
  const top = (finiteOr(widget.y, 0) / 100) * ch + offY - ky * height;

  return { left, top, width, height };
}
