/** The screens on which the editor can show a game (#10657). A choice of the view, and not of the game. */
import type { Insets } from './uiRenderer';

export interface Device {
  id: string;
  name: string;
  /** In CSS pixels, by which a published game measures itself. */
  width: number;
  height: number;
  /** What a notch, rounded corners and the bar of the system cover. */
  insets: Insets;
}

/** The smallest phone that a screen has to work on (specs/2026-12-23-published-game-ui.md, section 4), with the notch of an iPhone. */
export const DEVICES: readonly Device[] = [
  { id: 'phone', name: 'Phone, upright', width: 360, height: 640, insets: { top: 47, right: 0, bottom: 34, left: 0 } },
  { id: 'phone-sideways', name: 'Phone, sideways', width: 640, height: 360, insets: { top: 0, right: 47, bottom: 21, left: 47 } },
  { id: 'tablet', name: 'Tablet', width: 1024, height: 768, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
];
