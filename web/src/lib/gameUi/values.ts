/**
 * The values that screens show: what one can be, and how text and bindings are made of them.
 *
 * Pure functions. The page and the script worker use the same ones, so that a script gets
 * the answer that the visitor sees. A stranger wrote the screens and can have written the
 * script, so nothing here trusts a type, a name or a size.
 */
import type { BindingTransform, DataBinding } from '@/stores/uiBuilderTypes';

export type Scalar = string | number | boolean;
export type Entry = Scalar | Record<string, Scalar>;
export type StateValue = Scalar | Entry[];
/** Returns `undefined` for what is not set. */
export type Lookup = (key: string) => StateValue | undefined;

/** Text in a value. */
export const MAX_VALUE_TEXT = 1_000;
export const MAX_LIST_ENTRIES = 200;
export const MAX_ENTRY_FIELDS = 20;
/** A whole list. */
export const MAX_LIST_SIZE = 20_000;
/** What a value may be, for a message to the author. */
export const VALUES_IN_WORDS = `text of up to ${MAX_VALUE_TEXT.toLocaleString('en')} characters, numbers, true or false, and lists of up to ${MAX_LIST_ENTRIES} of those or of simple records`;
/** The name of a value or of a field. */
export const MAX_NAME = 200;
/** One text on a screen, after its values are filled in. */
export const MAX_DRAWN_TEXT = 10_000;

type Fields = Record<string, unknown>;
const isRecord = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

function readScalar(value: unknown): Scalar | undefined {
  if (typeof value === 'boolean' || isNumber(value)) return value;
  return typeof value === 'string' && value.length <= MAX_VALUE_TEXT ? value : undefined;
}

function readEntry(value: unknown): Entry | undefined {
  if (!isRecord(value)) return readScalar(value);
  const names = Object.keys(value);
  if (names.length > MAX_ENTRY_FIELDS) return undefined;
  const fields: [string, Scalar][] = [];
  for (const name of names) {
    const field = readScalar(value[name]);
    if (field === undefined || name.length > MAX_NAME) return undefined;
    fields.push([name, field]);
  }
  return Object.fromEntries(fields);
}

const sizeOfScalar = (value: Scalar) => (typeof value === 'string' ? value.length : 8);

/** About how many characters a value takes. */
export function sizeOfValue(value: StateValue): number {
  if (!Array.isArray(value)) return sizeOfScalar(value);
  return value.reduce((sum: number, entry) => sum + (typeof entry === 'object'
    ? Object.entries(entry).reduce((size, [name, field]) => size + name.length + sizeOfScalar(field), 2)
    : sizeOfScalar(entry)), 2);
}

/** A copy of `value`, or `undefined` when a screen cannot show it. Throws only if reading it does. */
export function readStateValue(value: unknown): StateValue | undefined {
  if (!Array.isArray(value)) return readScalar(value);
  if (value.length > MAX_LIST_ENTRIES) return undefined;
  const entries: Entry[] = [];
  let size = 0;
  for (let index = 0; index < value.length; index += 1) {
    const entry = readEntry(value[index]);
    if (entry === undefined) return undefined;
    size += sizeOfValue([entry]);
    if (size > MAX_LIST_SIZE) return undefined;
    entries.push(entry);
  }
  return entries;
}

/** Whether two values have the same content. A script can change a list in place. */
export function sameValue(a: StateValue | undefined, b: StateValue | undefined): boolean {
  if (!Array.isArray(a) || !Array.isArray(b)) return Object.is(a, b);
  return a.length === b.length && a.every((entry, index) => {
    const other = b[index];
    if (typeof entry !== 'object' || typeof other !== 'object') return Object.is(entry, other);
    const names = Object.keys(entry);
    return names.length === Object.keys(other).length
      && names.every((name) => Object.hasOwn(other, name) && Object.is(entry[name], other[name]));
  });
}

/** A value as text. A list shows its entries, but not records, which only a grid can show. */
export function textOfValue(value: StateValue | undefined): string {
  if (value === undefined) return '';
  return Array.isArray(value) ? value.filter((entry) => typeof entry !== 'object').join(', ') : String(value);
}

/** Collects text up to a limit, and builds no more once it is reached. */
function limited(limit: number) {
  let text = '';
  return {
    add: (part: string) => { text += part.slice(0, limit - text.length); },
    isFull: () => text.length >= limit,
    text: () => text,
  };
}

function fill(template: string, pattern: RegExp, valueOf: (name: string) => string, limit: number): string {
  const result = limited(limit);
  let end = 0;
  for (const match of template.matchAll(pattern)) {
    result.add(template.slice(end, match.index));
    if (result.isFull()) return result.text();
    result.add(valueOf(match[1].trim()));
    if (result.isFull()) return result.text();
    end = match.index + match[0].length;
  }
  result.add(template.slice(end));
  return result.text();
}

const NAMES = /\{\{([^{}]{1,200})\}\}/g;
/** `{{name}}`, or `{value}` and its like with one bracket. */
const PARTS = /\{?\{([^{}]{1,200})\}\}?/g;

/** Fill in `{{name}}`. What is not set is left empty. */
export const fillTemplate = (template: string, lookup: Lookup, limit = MAX_DRAWN_TEXT): string =>
  fill(template, NAMES, (name) => textOfValue(lookup(name)), limit);

/** Fill in `{value}` and the other `parts`, and `{{name}}` from the state. */
const fillFormat = (template: string, parts: Record<string, Scalar | undefined>, lookup: Lookup, limit: number): string =>
  fill(template, PARTS, (name) => textOfValue(Object.hasOwn(parts, name) ? parts[name] : lookup(name)), limit);

/** The names in `{{...}}`, so that their values are asked for. */
export const namesInTemplate = (template: string): string[] => [...template.matchAll(PARTS)].map(([, name]) => name.trim());

/** A number, also from text that is one, as an author or a model may write it. */
export function readNumber(value: unknown, fallback: number): number {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return isNumber(number) ? number : fallback;
}

/** What a binding shows for `value`. A transform that does not fit the value leaves it as it is. */
export function transformValue(value: StateValue | undefined, transform: BindingTransform | null | undefined, lookup: Lookup): StateValue | undefined {
  if (!isRecord(transform) || value === undefined) return value;
  const settings: Fields = transform;
  const number = Array.isArray(value) || typeof value === 'boolean' ? NaN : readNumber(value, NaN);
  switch (settings.type) {
    case 'format':
      return typeof settings.template === 'string'
        ? fillFormat(settings.template, { value: textOfValue(value) }, lookup, MAX_DRAWN_TEXT) : value;
    case 'map': {
      const entries: unknown[] = Array.isArray(settings.entries) ? settings.entries : [];
      // The editor writes every `from` as text.
      const found = Array.isArray(value) ? undefined
        : entries.find((entry): entry is Fields => isRecord(entry) && readScalar(entry.from) !== undefined && String(entry.from) === String(value));
      return found ? readScalar(found.to) ?? value : value;
    }
    case 'clamp':
      return Number.isNaN(number) ? value
        : Math.max(readNumber(settings.min, -Infinity), Math.min(number, readNumber(settings.max, Infinity)));
    case 'multiply': {
      const product = number * readNumber(settings.factor, 1);
      return Number.isFinite(product) ? product : value;
    }
    case 'round':
      return Number.isNaN(number) ? value
        : Number(number.toFixed(Math.max(0, Math.min(20, Math.trunc(readNumber(settings.decimals, 0))))));
    default:
      return value;
  }
}

/** What a control that shows `shown` through a transform has to write. Only a factor can be undone. */
export function untransformValue(shown: StateValue, transform: BindingTransform | null | undefined): StateValue {
  if (typeof shown !== 'number' || !isRecord(transform) || transform.type !== 'multiply') return shown;
  const value = shown / readNumber(transform.factor, 1);
  return Number.isFinite(value) ? value : shown;
}

export const isBinding = (value: unknown): value is DataBinding => isRecord(value) && typeof value.stateKey === 'string';
export const canRead = ({ direction }: DataBinding) => direction !== 'write';
export const canWrite = ({ direction }: DataBinding) => direction === 'write' || direction === 'read_write';

export const boundValue = (binding: DataBinding, lookup: Lookup): StateValue | undefined =>
  transformValue(lookup(binding.stateKey), binding.transform, lookup);

/** The text of a property: a template, a number, or a binding in its place. */
export function textOf(property: unknown, lookup: Lookup, limit = MAX_DRAWN_TEXT): string {
  if (typeof property === 'string') return fillTemplate(property, lookup, limit);
  if (isBinding(property)) return textOfValue(boundValue(property, lookup)).slice(0, limit);
  return isNumber(property) ? String(property) : '';
}

/** A number between the two ends of a bar or slider, or its lower end when `value` is not one. */
export function between(value: StateValue | undefined, min: unknown, max: unknown): number {
  const low = readNumber(min, 0);
  const high = Math.max(low, readNumber(max, 100));
  return Math.max(low, Math.min(high, Array.isArray(value) || typeof value === 'boolean' ? low : readNumber(value, low)));
}

/** The label of a bar, which can name `{percent}`, `{value}`, `{min}` and `{max}`. */
export function barLabel(format: unknown, value: number, min: number, max: number, lookup: Lookup): string {
  const percent = max > min ? Math.round(((value - min) / (max - min)) * 100) : 0;
  return fillFormat(typeof format === 'string' && format !== '' ? format : '{percent}%', { percent, value, min, max }, lookup, MAX_DRAWN_TEXT);
}
