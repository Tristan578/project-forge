/** Makes what is inside each type of widget, and draws its value. */
import type { UIWidget } from '@/stores/uiBuilderTypes';
import { IMAGE_LIMITS_IN_WORDS } from './limits';
import { safeColor } from './safeStyle';
import { fill, type Fields, type View } from './uiViews';
import { barLabel, between, readNumber, textOf, type StateValue } from './values';
import { controlValue, highest, isOn, widgetText } from './widgetValues';

/** What the renderer gives them. */
export interface MakerKit {
  page: Document;
  make: (tag: string, css?: Partial<CSSStyleDeclaration>) => HTMLElement;
  report: (message: string) => void;
  /** Whether a press counts now. */
  accepts: () => boolean;
  /** The visitor sets a slider or switch. */
  change: (item: View, value: StateValue) => void;
  canUse: (item: View) => boolean;
  /** The value of a slider or switch. */
  shownValue: (item: View) => StateValue | undefined;
  /** Set a text within what a frame and all texts together may have. */
  setText: (item: View, text: string) => void;
  /** How long the text of a widget may be now. */
  textLimit: (item: View) => number;
  /** The text that a script has given it. */
  textOverride: (item: View) => string | undefined;
  /** Whether a widget has to be drawn, because this is not what it shows already. */
  isNew: (item: View, shown: unknown) => boolean;
  allowsImage: (src: string) => boolean;
  /** For the author, who has no game with values yet. */
  isDesign: boolean;
}

/** Makes the content of a face, and returns what draws its value. */
type Maker = (item: View, config: Fields) => (() => void) | null;

export function createMakers({
  page, make, report, accepts, change, canUse, shownValue, setText, textLimit, textOverride, isNew, allowsImage, isDesign,
}: MakerKit): Record<UIWidget['type'], Maker | undefined> {
  const nameOf = (item: View, label: string) => (label.trim() === '' ? item.widget.name : label);
  const addText = (item: View, parent: HTMLElement) => {
    item.text = page.createTextNode('');
    parent.append(item.text);
  };

  return {
    text: (item, config) => {
      addText(item, item.face);
      return () => setText(item, textOverride(item) ?? widgetText(config, item.lookup, textLimit(item)));
    },
    panel: () => null,
    image: (item, config) => {
      const image = make('img', { width: '100%', height: '100%', display: 'block', objectFit: ['contain', 'cover', 'fill', 'none'].includes(config.fit as string) ? config.fit as string : 'contain' }) as HTMLImageElement;
      image.alt = typeof config.alt === 'string' ? config.alt.slice(0, 1000) : '';
      image.draggable = false;
      const src = typeof config.src === 'string' ? config.src : '';
      if (src !== '') {
        if (allowsImage(src)) image.src = src;
        else report(`The image "${item.widget.name.slice(0, 60)}" is not shown. Games can show still PNG, JPEG, WebP and GIF images that are part of the project, up to ${IMAGE_LIMITS_IN_WORDS}.`);
      }
      item.face.append(image);
      return null;
    },
    button: (item, config) => {
      const label = make('span', { maxWidth: '100%', maxHeight: '100%', overflow: 'hidden' });
      Object.assign(item.face.style, { display: 'flex', alignItems: 'center', justifyContent: 'center' });
      item.face.append(label);
      addText(item, label);
      return () => {
        setText(item, textOverride(item) ?? textOf(config.label, item.lookup, textLimit(item)));
        item.control!.setAttribute('aria-label', nameOf(item, item.text!.data));
      };
    },
    progress_bar: (item, config) => {
      const radial = config.direction === 'radial';
      const vertical = config.direction === 'vertical';
      const color = safeColor(config.fillColor, '#22c55e');
      const track = safeColor(config.trackColor, '#374151');
      const back = make('div', { ...fill, backgroundColor: track, borderRadius: radial ? '50%' : 'inherit', overflow: 'hidden' });
      const bar = make('div', { position: 'absolute', left: '0', bottom: '0', width: '100%', height: '100%', backgroundColor: radial ? '' : color });
      back.append(bar);
      item.face.append(back);
      if (config.showLabel === true) {
        const label = make('div', { ...fill, display: 'flex', alignItems: 'center', justifyContent: 'center' });
        addText(item, label);
        item.face.append(label);
      }
      item.outer.setAttribute('role', 'progressbar');
      item.outer.setAttribute('aria-label', item.widget.name);
      return () => {
        const min = readNumber(config.min, 0);
        const max = highest(config, isDesign ? () => undefined : item.lookup);
        const value = isDesign ? (min + max) / 2 : between(controlValue(config, item.lookup), min, max);
        setText(item, barLabel(config.labelFormat, value, min, max, item.lookup).slice(0, textLimit(item)));
        if (!isNew(item, `${value}/${max}`)) return;
        const share = max > min ? (value - min) / (max - min) : 0;
        if (radial) bar.style.background = `conic-gradient(${color} ${share * 360}deg, transparent 0deg)`;
        else bar.style[vertical ? 'height' : 'width'] = `${share * 100}%`;
        for (const [name, content] of [['valuemin', min], ['valuemax', max], ['valuenow', value]] as const) item.outer.setAttribute(`aria-${name}`, String(content));
      };
    },
    slider: (item, config) => {
      const vertical = config.orientation === 'vertical';
      const min = readNumber(config.min, 0);
      const max = Math.max(min, readNumber(config.max, 100));
      const step = Math.max(0, readNumber(config.step, 1));
      const slider = item.control as HTMLInputElement;
      const track = make('div', { position: 'absolute', borderRadius: '9999px', backgroundColor: safeColor(config.trackColor, '#374151') });
      const bar = make('div', { position: 'absolute', borderRadius: '9999px', backgroundColor: safeColor(config.fillColor, '#3b82f6') });
      const thumb = make('div', { position: 'absolute', borderRadius: '50%', width: '16px', height: '16px', backgroundColor: safeColor(config.thumbColor, '#3b82f6') });
      Object.assign(track.style, vertical ? { left: 'calc(50% - 2px)', width: '4px', height: '100%' } : { top: 'calc(50% - 2px)', height: '4px', width: '100%' });
      Object.assign(bar.style, vertical ? { left: 'calc(50% - 2px)', width: '4px', bottom: '0' } : { top: 'calc(50% - 2px)', height: '4px', left: '0' });
      Object.assign(thumb.style, vertical ? { left: 'calc(50% - 8px)' } : { top: 'calc(50% - 8px)' });
      item.face.append(track, bar, thumb);
      Object.assign(slider, { type: 'range', min: String(min), max: String(max), step: step > 0 ? String(step) : 'any' });
      slider.setAttribute('aria-label', item.widget.name);
      if (vertical) slider.setAttribute('aria-orientation', 'vertical');
      // For keys and screen readers. A finger or mouse is read below, so that a HUD can leave the keys to the game.
      slider.addEventListener('input', () => {
        if (accepts()) change(item, Number(slider.value));
        else slider.value = String(item.shown);
      });
      const hit = item.hit!;
      let dragging: number | null = null;
      const follow = ({ clientX, clientY }: PointerEvent) => {
        const { left: x, bottom, width, height } = item.face.getBoundingClientRect();
        const share = vertical ? (bottom - clientY) / height : (clientX - x) / width;
        const exact = min + Math.max(0, Math.min(1, Number.isFinite(share) ? share : 0)) * (max - min);
        const stepped = step > 0 ? min + Math.round((exact - min) / step) * step : exact;
        change(item, Number(Math.min(max, stepped).toFixed(10)));
      };
      hit.addEventListener('pointerdown', (event) => {
        if (!canUse(item) || event.button !== 0 || dragging !== null || !accepts()) return;
        dragging = event.pointerId;
        hit.setPointerCapture?.(event.pointerId);
        follow(event);
      });
      hit.addEventListener('pointermove', (event) => { if (event.pointerId === dragging) follow(event); });
      for (const type of ['pointerup', 'pointercancel']) hit.addEventListener(type, () => { dragging = null; });
      return () => {
        const value = isDesign ? (min + max) / 2 : between(shownValue(item), min, max);
        if (Number(slider.value) !== value) slider.value = String(value);
        if (!isNew(item, value)) return;
        const share = max > min ? (value - min) / (max - min) : 0;
        bar.style[vertical ? 'height' : 'width'] = `${share * 100}%`;
        thumb.style[vertical ? 'bottom' : 'left'] = `calc(${share * 100}% - ${share * 16}px)`;
      };
    },
    toggle: (item, config) => {
      Object.assign(item.face.style, { display: 'flex', alignItems: 'center', gap: '8px' });
      const track = make('div', { position: 'relative', flex: 'none', width: '48px', height: '24px', borderRadius: '9999px' });
      const thumb = make('div', { position: 'absolute', top: '2px', width: '20px', height: '20px', borderRadius: '50%', backgroundColor: safeColor(config.thumbColor, '#ffffff') });
      track.append(thumb);
      const label = make('span');
      item.face.append(track, label);
      addText(item, label);
      item.control!.setAttribute('role', 'switch');
      item.control!.setAttribute('aria-label', item.widget.name);
      return () => {
        const on = isOn(shownValue(item));
        setText(item, textOf(on ? config.onLabel : config.offLabel, item.lookup, textLimit(item)));
        if (!isNew(item, on)) return;
        track.style.backgroundColor = safeColor(on ? config.trackColorOn : config.trackColorOff, on ? '#22c55e' : '#6b7280');
        thumb.style.left = on ? '26px' : '2px';
        item.control!.setAttribute('aria-checked', String(on));
      };
    },
    scroll_view: (item, config) => {
      const show = (direction: string) => (config.direction === 'both' || (config.direction ?? 'vertical') === direction ? 'auto' : 'hidden');
      const content = make('div', { ...fill, overflowX: show('horizontal'), overflowY: show('vertical'), pointerEvents: 'auto', overscrollBehavior: 'contain' });
      const thumb = safeColor(config.scrollbarColor, '#666666');
      content.style.setProperty('scrollbar-color', `${thumb} transparent`);
      if (config.showScrollbar === false) content.style.setProperty('scrollbar-width', 'none');
      content.setAttribute('role', 'group');
      content.setAttribute('aria-label', item.widget.name);
      item.face.append(content);
      return null;
    },
    grid: (item) => {
      Object.assign(item.face.style, { display: 'grid', alignContent: 'start' });
      return null;
    },
    minimap: isDesign ? (item) => {
      const label = make('div', { ...fill, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '12px' });
      label.textContent = 'Minimap (not in Play yet)';
      item.face.append(label);
      return null;
    } : undefined,
  };
}
