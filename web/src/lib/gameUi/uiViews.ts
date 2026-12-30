/** What the renderer keeps for each widget and screen that is drawn. */
import type { UIScreen, UIWidget } from '@/stores/uiBuilderTypes';
import type { Lookup, StateValue } from './values';

export type Fields = Record<string, unknown>;

/** A widget on the screen. */
export interface View {
  widget: UIWidget;
  home: OpenScreen;
  /** The grid that it is a cell of. */
  grid: View | null;
  outer: HTMLElement;
  /** Carries the style. The outer element of a control can be larger, to be tapped. */
  face: HTMLElement;
  lookup: Lookup;
  /** What the visitor uses: a button, or the input of a slider. */
  control: HTMLElement | null;
  hit: HTMLElement | null;
  /** How far a finger can be off, across and down: the size of `hit`. */
  reach: [number, number];
  text: Text | null;
  textLength: number;
  /** The longest text since the last layout, to which the size was fitted. */
  fitted: number;
  /** It does not fit at the smallest size either, so there is nothing more to try. */
  isSmallest: boolean;
  /** What its style was made of. */
  styled: unknown[];
  hover: boolean;
  down: boolean;
  /** The value of a slider or switch that is bound to nothing. */
  own: StateValue | undefined;
  /** What it last drew, to leave out what is the same. */
  shown: unknown;
  level: number;
  /** The cells of a grid. */
  cells: { count: number; views: View[]; drawn: number } | null;
  update: (() => void) | null;
}

export interface OpenScreen {
  screen: UIScreen;
  element: HTMLElement;
  safe: HTMLElement;
  /** All but the cells of grids. */
  views: View[];
  byId: Map<string, UIWidget>;
  /** The elements that scroll, by the id of their widget. */
  scrolls: Map<string, HTMLElement>;
}

export const configOf = (widget: UIWidget): Fields => widget.config as unknown as Fields;
/** A widget and its cells, in the order in which they are on the screen. */
export const withCells = (item: View): View[] => [item, ...(item.cells?.views.flatMap(withCells) ?? [])];
export const isControl = ({ type }: UIWidget) => type === 'button' || type === 'slider' || type === 'toggle';
/** The whole of the element around it. */
export const fill: Partial<CSSStyleDeclaration> = { position: 'absolute', left: '0', top: '0', width: '100%', height: '100%', boxSizing: 'border-box' };
