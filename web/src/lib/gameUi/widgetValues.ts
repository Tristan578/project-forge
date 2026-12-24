/** Which values the screens of a game use, and what `forge.ui` answers about them. */
import type { UIScreen } from '@/stores/uiBuilderTypes';
import { between, boundValue, canRead, isBinding, MAX_NAME, namesInTemplate, readNumber, textOf, textOfValue, type Lookup, type StateValue } from './values';

/** How many values of `forge.state` screens may use. */
export const MAX_KEYS = 1_000;

/**
 * The names of all values that the screens show or change. Everything in a widget's settings
 * is searched, because any of them can hold a binding or a `{{name}}`.
 */
export function keysOfScreens(screens: readonly UIScreen[]): string[] {
  const keys = new Set<string>();
  const add = (key: unknown) => {
    if (typeof key === 'string' && key !== '' && key.length <= MAX_NAME && keys.size < MAX_KEYS) keys.add(key);
  };
  const search = (value: unknown, name = '') => {
    // Image data is long and names nothing.
    if (typeof value === 'string') {
      if (name !== 'src') namesInTemplate(value).forEach(add);
      return;
    }
    if (typeof value !== 'object' || value === null) return;
    const fields = value as Record<string, unknown>;
    if (isBinding(value)) {
      add(value.stateKey);
      if (value.stateKey === 'health') add(MAX_HEALTH);
    }
    if (fields.type === 'set_state') add(fields.key);
    for (const [field, content] of Object.entries(fields)) search(content, field);
  };
  for (const { widgets, showOnNoHealth } of screens) {
    // A script can count the health itself.
    if (showOnNoHealth) add('health');
    for (const { config } of widgets) search(config);
  }
  return [...keys];
}

/** The highest health of the player. A bar that shows `health` is full there, if there is one. */
export const MAX_HEALTH = 'maxHealth';

type Config = Record<string, unknown>;
/** The settings that the value of a widget comes from. */
const VALUE_SETTINGS = ['valueBinding', 'binding', 'content', 'label', 'min', 'max'];

/** The part of a screen that is needed to find it and its widgets, and to answer for them. */
export interface KnownScreen extends Pick<UIScreen, 'id' | 'name' | 'sceneIds' | 'standsFor'> {
  widgets: { id: string; name: string; type: string; config: Config }[];
}

const configOf = (config: unknown): Config => (typeof config === 'object' && config !== null ? config as Config : {});

export const describeScreens = (screens: readonly UIScreen[]): KnownScreen[] => screens.map(({ id, name, sceneIds, standsFor, widgets }) => ({
  id, name, sceneIds, ...(standsFor ? { standsFor } : {}),
  widgets: widgets.map((widget) => ({
    id: widget.id, name: widget.name, type: widget.type,
    config: Object.fromEntries(Object.entries(configOf(widget.config)).filter(([setting]) => VALUE_SETTINGS.includes(setting))),
  })),
}));

/** The text of a text or button. A binding that has a value comes before the text. */
export function widgetText(config: unknown, lookup: Lookup, limit?: number): string {
  const { binding, content, label } = configOf(config);
  const bound = isBinding(binding) && canRead(binding) ? boundValue(binding, lookup) : undefined;
  return bound === undefined ? textOf(content ?? label, lookup, limit) : textOfValue(bound).slice(0, limit);
}

/** What a bar, slider or switch shows. One that only writes shows what it wrote. */
export function controlValue(config: unknown, lookup: Lookup): StateValue | undefined {
  const { valueBinding } = configOf(config);
  if (!isBinding(valueBinding)) return undefined;
  return canRead(valueBinding) ? boundValue(valueBinding, lookup) : lookup(valueBinding.stateKey);
}

/** Whether this is a bar of the player's health. Without a value it would look like death, so it is not drawn. */
export const showsHealth = ({ type, config }: { type: string; config: unknown }): boolean => {
  const { valueBinding } = configOf(config);
  return type === 'progress_bar' && isBinding(valueBinding) && valueBinding.stateKey === 'health';
};

/** Where a bar or slider ends. */
export function highest(config: unknown, lookup: Lookup): number {
  const { min, max, valueBinding } = configOf(config);
  const own = isBinding(valueBinding) && valueBinding.stateKey === 'health' && !valueBinding.transform ? lookup(MAX_HEALTH) : undefined;
  return Math.max(readNumber(min, 0), typeof own === 'number' ? own : readNumber(max, 100));
}

/** The value of a bar, slider or switch, the text of a text or button, and `null` for the rest. */
export function widgetValue({ type, config }: { type: string; config: unknown }, lookup: Lookup): StateValue | null {
  if (type === 'text' || type === 'button') return widgetText(config, lookup);
  if (type === 'toggle') return isOn(controlValue(config, lookup));
  if (type !== 'progress_bar' && type !== 'slider') return null;
  const { min } = configOf(config);
  return between(controlValue(config, lookup), min, type === 'progress_bar' ? highest(config, lookup) : configOf(config).max);
}

/** Whether a switch is on. Text can say no as well. */
export const isOn = (value: StateValue | undefined): boolean => value === 'true' || value === true || (typeof value === 'number' && value !== 0);

export const findWidget = <T extends { id: string; name: string }>(widgets: readonly T[], target: string): T | undefined =>
  widgets.find(({ id }) => id === target) ?? widgets.find(({ name }) => name === target);
