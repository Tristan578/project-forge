/** Finds the size of texts, so that they fit their boxes. */
import { applyStyle, minimumSize, scaledSize } from './safeStyle';
import type { Fields, View } from './uiViews';
import { readNumber } from './values';

const isTooLarge = (item: View, size: number): boolean => {
  const box = item.widget.type === 'button' ? item.text!.parentElement!.parentElement! : item.face;
  const oneLine = size * readNumber(item.face.style.lineHeight, 1.2) * 1.5;
  const inner = item.text!.parentElement!;
  const height = item.widget.type === 'button' ? inner.scrollHeight : box.scrollHeight;
  return inner.scrollWidth > inner.clientWidth + 1 || box.scrollWidth > box.clientWidth + 1 || (height > box.clientHeight + 1 && height > oneLine);
};

/**
 * @param items Texts that are new, or longer than before.
 * @param styleOf The style of a widget, with what a script changed.
 */
export function fitTexts(items: Iterable<View>, scale: number, styleOf: (item: View) => Fields): void {
  const waiting = [...items].filter((item) => item.text !== null && !(item.isSmallest && item.fitted > 0));
  for (const item of waiting) {
    if (item.fitted === 0) {
      if (item.isSmallest) {
        applyStyle(item.face, styleOf(item), scale);
        Object.assign(item.face.style, { pointerEvents: '', overflowWrap: '' });
        if (item.widget.type === 'button') Object.assign(item.text!.parentElement!.style, { whiteSpace: '', textOverflow: '' });
      }
      item.isSmallest = false;
      item.face.style.fontSize = `${scaledSize(styleOf(item), scale)}px`;
    }
    item.fitted = Math.max(1, item.textLength);
  }
  // All are written before one is read, or the browser would lay out the page for each.
  let tooLarge = waiting.filter((item) => (item.widget.type === 'text' || item.widget.type === 'button')
    && isTooLarge(item, parseFloat(item.face.style.fontSize)))
    .map((item) => ({ item, low: minimumSize(styleOf(item)), high: parseFloat(item.face.style.fontSize), size: 0 }));
  for (let searching = tooLarge; searching.length > 0;) {
    for (const one of searching) {
      one.size = (one.low + one.high) / 2;
      one.item.face.style.fontSize = `${one.size}px`;
    }
    for (const [one, large] of searching.map((each) => [each, isTooLarge(each.item, each.size)] as const)) one[large ? 'high' : 'low'] = one.size;
    searching = searching.filter(({ low, high }) => high - low > 0.5);
  }
  for (const { item, low } of tooLarge) item.face.style.fontSize = `${low}px`;
  tooLarge = tooLarge.filter(({ item, low }) => isTooLarge(item, low));
  for (const { item } of tooLarge) {
    item.isSmallest = true;
    if (item.widget.type === 'text') Object.assign(item.face.style, { overflow: 'auto', pointerEvents: 'auto', overflowWrap: 'break-word' });
    // Cut, but one can see that it is. Its whole name is still read out.
    else Object.assign(item.text!.parentElement!.style, { whiteSpace: 'nowrap', textOverflow: 'ellipsis' });
  }
}
