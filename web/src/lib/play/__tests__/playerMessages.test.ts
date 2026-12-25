import { describe, expect, it } from 'vitest';
import { envelope, PROTOCOL_VERSION, readFrameMessage, readPageMessage, type FrameMessage, type PageMessage } from '../playerMessages';

describe('player messages', () => {
  it.each<PageMessage>([
    { type: 'start', title: 'Game', scene: { entities: [] }, engineRoot: 'https://cdn.example/1', scripts: true, missing: true },
    { type: 'insets', top: 1, right: 0, bottom: 34, left: 0 },
    { type: 'start', title: 'Game', scene: {}, engineRoot: null, scripts: false, missing: false },
    { type: 'start', title: 'Game', scene: {}, engineRoot: null, scripts: true, missing: false, levels: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] },
    { type: 'level', id: 'b', scene: { entities: [] } },
    { type: 'level', id: 'b', problem: 'changed' },
    { type: 'level', id: 'b', problem: 'failed' },
    { type: 'stop' },
  ])('the frame reads $type', (message) => {
    expect(readPageMessage(envelope(message))).toEqual(message);
    expect(readFrameMessage(envelope(message))).toBeNull();
  });

  it.each<FrameMessage>([
    { type: 'ready', version: PROTOCOL_VERSION },
    { type: 'status', state: 'playing' },
    { type: 'failed', reason: 'scene' },
    { type: 'level-wanted', id: 'b' },
    { type: 'render-error', payload: { outcome: 'stopped' } },
    { type: 'command-error', command: 'insert<Collider>' },
    { type: 'engine', backend: 'webgl2', fromCdn: true },
    { type: 'origin-skipped' },
    { type: 'refused', command: 'set_quality' },
    { type: 'scripts-stopped', reason: 'timeout' },
  ])('the page reads $type', (message) => {
    expect(readFrameMessage(envelope(message))).toEqual(message);
    expect(readPageMessage(envelope(message))).toBeNull();
  });

  it.each([
    null, 'ready', 7, [], {}, { type: 'ready' }, { type: 'stop', channel: 'other' },
    envelope({ type: 'navigate' } as never), envelope({ type: 'constructor' } as never),
    envelope({ type: 'status', state: 'won' } as never), envelope({ type: 'engine', backend: 'x' } as never),
    envelope({ type: 'failed', reason: 'Sign in again' } as never), envelope({ type: 'refused', command: 'x' } as never),
    envelope({ type: 'start', title: 'No scene' } as never), envelope({ type: 'level', scene: {} } as never),
    envelope({ type: 'level-wanted', id: 'x'.repeat(65) }), envelope({ type: 'level-wanted', id: 5 } as never),
  ])('ignores %j', (data) => {
    expect(readFrameMessage(data)).toBeNull();
    expect(readPageMessage(data)).toBeNull();
  });

  it('cuts the engine\'s own words about a render error', () => {
    const read = (payload: unknown) => readFrameMessage(envelope({ type: 'render-error', payload } as never));
    expect(read({ outcome: 'stopped', detail: 'x'.repeat(5000) })).toEqual({ type: 'render-error', payload: { outcome: 'stopped', detail: 'x'.repeat(2000) } });
    expect(read({ errorClass: 'internal', outcome: 'stopped', detail: 'x', occurrence: 2, html: '<b>', later: {} }))
      .toEqual({ type: 'render-error', payload: { errorClass: 'internal', outcome: 'stopped', detail: 'x', occurrence: 2 } });
    expect(read('text')).toBeNull();
    expect(read(null)).toBeNull();
  });

  it('cuts the name of a skipped command, and passes nothing on without one', () => {
    const read = (command: unknown) => readFrameMessage(envelope({ type: 'command-error', command } as never));
    expect(read('x'.repeat(500))).toEqual({ type: 'command-error', command: 'x'.repeat(200) });
    expect(read({})).toBeNull();
  });

  it('runs no scripts for a page that does not say so', () => {
    for (const scripts of [undefined, 'true', 1]) {
      expect(readPageMessage(envelope({ type: 'start', title: '', scene: {}, engineRoot: null, scripts } as never))).toMatchObject({ scripts: false });
    }
  });

  it('passes on no field that it does not know', () => {
    const more = { text: '<b>', later: 1 };
    expect(readFrameMessage(envelope({ type: 'failed', reason: 'start', ...more } as never))).toEqual({ type: 'failed', reason: 'start' });
    expect(readPageMessage(envelope({ type: 'stop', ...more } as never))).toEqual({ type: 'stop' });
  });

  it('reads a player that names no version as another version', () => {
    expect(readFrameMessage(envelope({ type: 'ready' } as never))).toEqual({ type: 'ready', version: 0 });
  });
});
