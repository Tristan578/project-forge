import { describe, expect, it, vi } from 'vitest';
import type { UIScreen } from '@/stores/uiBuilderTypes';
import {
  barLabel, between, fillTemplate, readStateValue, sameValue, textOf, transformValue, untransformValue, type StateValue,
} from '../values';
import { describeScreens, keysOfScreens, widgetValue } from '../widgetValues';

const state: Record<string, StateValue> = { score: 5, name: 'Ada', items: ['a', { name: 'b' }, 2], long: 'x'.repeat(1000) };
const lookup = (key: string) => (Object.hasOwn(state, key) ? state[key] : undefined);

describe('readStateValue', () => {
  it.each<[unknown]>([['text'], [1.5], [false], [[1, 'a', true, { name: 'Sword', count: 2 }]], [[]]])('takes %j', (value) => {
    expect(readStateValue(value)).toEqual(value);
  });
  it.each<[string, unknown]>([
    ['a function', () => 1], ['nothing', null], ['NaN', NaN], ['a record alone', { a: 1 }], ['a list in a list', [[1]]],
    ['a record in a record', [{ a: { b: 1 } }]], ['long text', 'x'.repeat(1001)], ['201 entries', Array(201).fill(1)],
    ['21 fields', [Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`f${i}`, i]))]],
    ['a list that is too large', Array(30).fill('x'.repeat(900))], ['a hole', Array(3)],
  ])('refuses %s', (_name, value) => {
    expect(readStateValue(value)).toBeUndefined();
  });
  it('keeps a field called __proto__ a field', () => {
    const entry = JSON.parse('[{"__proto__": "x"}]') as unknown;
    expect(Object.keys((readStateValue(entry) as object[])[0])).toEqual(['__proto__']);
  });
  it('compares lists by their content', () => {
    expect(sameValue([1, { a: 1 }], [1, { a: 1 }])).toBe(true);
    expect(sameValue([1, { a: 1 }], [1, { a: 2 }])).toBe(false);
    expect(sameValue([{ a: 1 }], [{ b: 1 }])).toBe(false);
    expect(sameValue([], undefined)).toBe(false);
  });
});

describe('text', () => {
  it('fills in values, and leaves out what is not set', () => {
    expect(fillTemplate('{{name}}: {{ score }}{{nobody}} {{constructor}} {x}', lookup)).toBe('Ada: 5  {x}');
    expect(textOf({ stateKey: 'score', direction: 'read', transform: { type: 'multiply', factor: 2 } }, lookup)).toBe('10');
    expect(textOf('{{items}}', lookup)).toBe('a, 2');
    expect(textOf({ other: 1 }, lookup)).toBe('');
  });
  it('is not built beyond the limit', () => {
    const read = vi.fn(lookup);
    expect(fillTemplate('{{long}}'.repeat(1000), read, 2500)).toHaveLength(2500);
    expect(read).toHaveBeenCalledTimes(3);
  });
  it('names the parts of a bar', () => {
    expect(barLabel('{percent}% HP: {value}/{max} {{name}}', 30, 0, 60, lookup)).toBe('50% HP: 30/60 Ada');
    expect(barLabel('', 0, 5, 5, lookup)).toBe('0%');
  });
});

describe('transforms', () => {
  it.each<[StateValue, object, StateValue]>([
    [5, { type: 'format', template: 'HP: {value} of {{score}}' }, 'HP: 5 of 5'],
    [true, { type: 'map', entries: [{ from: 'true', to: 'Yes' }] }, 'Yes'],
    [7, { type: 'map', entries: [{ from: '8', to: 'x' }] }, 7],
    [500, { type: 'clamp', min: 0, max: 100 }, 100],
    ['4', { type: 'multiply', factor: 2.5 }, 10],
    [1.256, { type: 'round', decimals: 1 }, 1.3],
    ['text', { type: 'round', decimals: 1 }, 'text'],
    [5, { type: 'map' }, 5], [5, { type: 'format' }, 5], [5, { type: 'unknown' }, 5], [1.5, { type: 'round', decimals: 1e9 }, 1.5],
  ])('of %j with %j', (value, transform, expected) => {
    expect(transformValue(value, transform as never, lookup)).toEqual(expected);
  });
  it('are undone for a slider where that is possible', () => {
    expect(untransformValue(50, { type: 'multiply', factor: 100 })).toBe(0.5);
    expect(untransformValue(50, { type: 'multiply', factor: 0 })).toBe(50);
  });
  it('stay between the ends of a bar', () => {
    expect([between(undefined, 10, 20), between(15, 10, 20), between('99', 10, 20), between(3, 'x', -5)]).toEqual([10, 15, 20, 0]);
  });
});

describe('the screens of a game', () => {
  const read = (stateKey: string) => ({ stateKey, direction: 'read', transform: null });
  const widgets = [
    { id: 't', name: 'title', type: 'text', config: { content: 'Hi {{name}}', binding: null } },
    { id: 'b', name: 'bar', type: 'progress_bar', config: { valueBinding: read('score'), min: 0, max: 10, labelFormat: '{percent}% {{unit}}' } },
    { id: 'g', name: 'grid', type: 'grid', config: { itemBinding: read('items'), cellTemplate: { type: 'text', config: { content: '{{count}}' } } } },
    { id: 'x', name: 'buy', type: 'button', config: { label: 'Buy', action: { type: 'set_state', key: 'bought', value: 1 } } },
    { id: 'i', name: 'pic', type: 'image', config: { src: 'data:{{no}}' } },
    { id: 's', name: 'switch', type: 'toggle', config: { valueBinding: { ...read('sound'), direction: 'write' } } },
  ];
  const screens = [{ id: 'a', name: 'A', sceneIds: null, widgets }] as unknown as UIScreen[];

  it('name the values they use, wherever they stand', () => {
    expect(keysOfScreens(screens).sort()).toEqual(['bought', 'count', 'items', 'name', 'percent', 'score', 'sound', 'unit']);
  });
  it('answer with what the visitor sees, also from the part that scripts get', () => {
    const known = describeScreens(screens)[0].widgets;
    expect(known.map((widget) => widgetValue(widget, lookup))).toEqual(['Hi Ada', 5, null, 'Buy', null, false]);
    expect(widgets.map((widget) => widgetValue(widget, lookup))).toEqual(['Hi Ada', 5, null, 'Buy', null, false]);
    expect(JSON.stringify(known)).not.toContain('data:');
  });
});
