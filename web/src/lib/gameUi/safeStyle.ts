/**
 * Puts a widget's style on an element, one property at a time, from a fixed list. A stranger
 * or a script wrote the values, so none may load anything or reach outside its box.
 */
import { readNumber } from './values';

/** What could load something, or read a variable of the page around the game. */
const REACHES_OUT = /url\s*\(|image-set|image\s*\(|element\s*\(|var\s*\(|env\s*\(|attr\s*\(|[\\;{}]/i;

const allows = (property: string, value: unknown): value is string =>
  typeof value === 'string' && value.length <= 500 && !REACHES_OUT.test(value) && globalThis.CSS?.supports(property, value) === true;

/** A colour, or `fallback` when it is none. */
export const safeColor = (value: unknown, fallback = ''): string => (allows('color', value) ? value : fallback);

const FONTS = /^[\p{L}\p{N} _-]+(,[\p{L}\p{N} _-]+)*$/u;
const OVERFLOWS = ['visible', 'hidden', 'scroll'];
const ALIGNMENTS = ['left', 'center', 'right'];

const pixels = (value: unknown, fallback: number, max: number): number => {
  const text = typeof value === 'string' ? value.trim().replace(/px$/, '') : value;
  return Math.max(0, Math.min(max, readNumber(text, fallback)));
};
const between = (value: unknown, fallback: number, min: number, max: number) => Math.max(min, Math.min(max, readNumber(value, fallback)));

/** The smallest text that scaling and fitting may make. An author's own smaller size stays. */
export const MIN_TEXT = 12;
export const authorSize = (style: Record<string, unknown>): number => Math.max(1, pixels(style.fontSize, 16, 1000));
export const minimumSize = (style: Record<string, unknown>): number => Math.min(MIN_TEXT, authorSize(style));
export const scaledSize = (style: Record<string, unknown>, scale: number): number => Math.max(minimumSize(style), authorSize(style) * scale);

/** Everything but the size of the text, which has to be fitted. */
export function applyStyle(element: HTMLElement, style: Record<string, unknown>, scale: number): void {
  const css = element.style;
  css.backgroundColor = safeColor(style.backgroundColor);
  const border = pixels(style.borderWidth, 0, 500) * scale;
  css.borderWidth = `${border}px`;
  css.borderStyle = border > 0 ? 'solid' : 'none';
  css.borderColor = safeColor(style.borderColor, '#333333');
  css.borderRadius = `${pixels(style.borderRadius, 0, 5000) * scale}px`;
  const padding: unknown[] = Array.isArray(style.padding) ? style.padding : [];
  css.padding = [0, 1, 2, 3].map((side) => `${pixels(padding[side], 0, 1000) * scale}px`).join(' ');
  css.opacity = String(between(style.opacity, 1, 0, 1));
  css.overflow = OVERFLOWS.includes(style.overflow as string) ? style.overflow as string : 'visible';
  css.fontFamily = typeof style.fontFamily === 'string' && style.fontFamily.length <= 200 && FONTS.test(style.fontFamily) ? style.fontFamily : 'system-ui';
  const weight = String(style.fontWeight);
  css.fontWeight = /^(normal|bold|[1-9]00)$/.test(weight) ? weight : 'normal';
  css.color = safeColor(style.color, '#ffffff');
  css.textAlign = ALIGNMENTS.includes(style.textAlign as string) ? style.textAlign as string : 'left';
  css.lineHeight = String(between(style.lineHeight, 1.2, 0.5, 5));
  css.textShadow = allows('text-shadow', style.textShadow) ? style.textShadow : 'none';
}

/** The turn and stretch that the author gave a widget. */
export function transformOf(style: Record<string, unknown>): string {
  const turn = between(style.rotation, 0, -3600, 3600);
  const [x, y] = [between(style.scaleX, 1, -100, 100), between(style.scaleY, 1, -100, 100)];
  return turn === 0 && x === 1 && y === 1 ? 'none' : `rotate(${turn}deg) scale(${x}, ${y})`;
}
