import { describe, it, expect } from 'vitest';
import { MAX_CARRIED_STATE } from '../scriptLimits';
import { readWorkerMessage } from '../workerMessage';

/** Throws when it is turned into text or a number. A worker can post one. */
const TRAP = { toString: 1, valueOf: 1 };
const JUNK = [undefined, null, TRAP, [], [TRAP], NaN, -Infinity, -1e9, '', 'x', true, new Map(), BigInt(10)];

/** One good message of each kind that has fields. */
const GOOD = [
  { type: 'commands', commands: [{ cmd: 'stop' }] },
  { type: 'log', entityId: 'e', level: 'warn', message: 'hi' },
  { type: 'error', entityId: 'e', line: 3, message: 'bad' },
  { type: 'script_timeout', entityId: 'e', hookName: 'onUpdate', message: 'loop' },
  { type: 'ui', elements: [{ id: 'a', text: 'Score', x: 5, y: 10, fontSize: 12, color: 'red', visible: true }] },
  { type: 'ui_screen', action: 'show', target: 'HUD', count: 1 },
  { type: 'ui_widget', action: 'set_style', screen: 'HUD', widget: 'w', text: 'a', visible: false, style: { color: 'red', opacity: 0.5, padding: [1, 2, 3, 4] }, count: 2 },
  { type: 'ui_state', changed: [['score', 3]], seen: 4 },
  { type: 'camera_set_mode', mode: 'topDown' },
  { type: 'camera_set_target', entityId: 'e' },
  { type: 'camera_shake', intensity: 1, duration: 2 },
  { type: 'camera_set_property', property: 'followDistance', value: 4 },
  { type: 'scene_load', sceneName: 'Two', transition: { type: 'wipe', duration: 100, color: '#fff', direction: 'left', easing: 'linear' }, state: '{"lives":2}' },
  { type: 'dialogue_start', treeId: 't' },
  { type: 'dialogue_set_variable', treeId: 't', key: 'k', value: { any: 1 }, count: 3 },
  { type: 'game_set_score', score: 7 },
  { type: 'async_request', requestId: 'r', channel: 'physics', method: 'raycast', args: { a: 1 } },
];

describe('readWorkerMessage', () => {
  it.each(GOOD.map((message) => [message.type, message]))('passes a good %s on as it is', (_type, message) => {
    expect(readWorkerMessage(message)).toEqual(message);
  });

  it('hands on no more of forge.state than a level may get', () => {
    const load = (state: unknown) => readWorkerMessage({ type: 'scene_load', sceneName: 'Two', transition: {}, state });
    const most = 'x'.repeat(MAX_CARRIED_STATE);
    expect(load(most)).toMatchObject({ state: most });
    for (const state of [`${most}x`, undefined, { lives: 2 }]) expect(load(state)).toMatchObject({ sceneName: 'Two', state: '{}' });
  });

  it.each(['scene_restart', 'dialogue_end', 'dialogue_advance', 'dialogue_skip', 'game_win', 'init_done', 'tick_done'])(
    'passes %s on without anything added to it', (type) => {
      expect(readWorkerMessage({ type, extra: TRAP })).toEqual({ type });
    },
  );

  it('ignores what is not a message', () => {
    for (const data of [...JUNK, { type: TRAP }, { type: 'unknown' }, { type: 'constructor' }]) expect(readWorkerMessage(data)).toBeNull();
  });

  // Whatever a field holds, the result is null or holds only what its type says.
  it.each(GOOD.map((message) => [message.type, message]))('survives junk in every field of %s', (type, message) => {
    const isPlain = (value: unknown): boolean => value === null || typeof value === 'string' || typeof value === 'boolean'
      || (typeof value === 'number' && Number.isFinite(value));
    for (const field of Object.keys(message).filter((key) => key !== 'type')) {
      for (const junk of JUNK) {
        const read = readWorkerMessage({ ...message, [field]: junk });
        if (read === null) continue;
        expect(read.type).toBe(type);
        // These are lists of unknown things, which their own readers check.
        if (field === 'commands' || field === 'args' || field === 'changed' || (type === 'dialogue_set_variable' && field === 'value')) continue;
        const value = (read as unknown as Record<string, unknown>)[field];
        const parts = typeof value === 'object' && value !== null ? Object.values(value) : [value ?? null];
        expect(parts.every(isPlain), `${field} from ${typeof junk}`).toBe(true);
      }
    }
  });

  it('accepts only a list of commands', () => {
    for (const commands of [{ length: -1e9 }, { length: 5, slice: 1 }, 'stop', undefined]) {
      expect(readWorkerMessage({ type: 'commands', commands })).toBeNull();
    }
  });

  it('shows numbers as text, and limits how much there is', () => {
    expect(readWorkerMessage({ type: 'ui', elements: [{ id: 'a', text: 5, x: '7', y: TRAP, visible: true }, null, { text: 'no id' }] }))
      .toEqual({ type: 'ui', elements: [{ id: 'a', text: '5', x: 7, y: 0, fontSize: 24, color: 'white', visible: true }] });
    const elements = Array.from({ length: 5000 }, (_, i) => ({ id: `e${i}` }));
    expect((readWorkerMessage({ type: 'ui', elements }) as { elements: unknown[] }).elements).toHaveLength(1000);
    expect((readWorkerMessage({ type: 'log', message: 'x'.repeat(1e6) }) as { message: string }).message).toHaveLength(10_000);
  });

  it('does not let a script replace the mode or target of a camera as if it were a number', () => {
    for (const property of ['mode', 'targetEntity', 'engineParams']) {
      expect(readWorkerMessage({ type: 'camera_set_property', property, value: 1 })).toBeNull();
    }
  });

  it('drops style values that CSS cannot take', () => {
    const style = { color: TRAP, padding: 'wide', opacity: NaN, fontSize: 12, rotation: null };
    expect(readWorkerMessage({ type: 'ui_widget', action: 'set_style', screen: 's', widget: 'w', style }))
      .toMatchObject({ style: { fontSize: 12, rotation: null } });
  });
});
