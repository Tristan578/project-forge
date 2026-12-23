import { describe, expect, it } from 'vitest';
import { envelope, readFrameMessage, readPageMessage, type FrameMessage, type PageMessage } from '../playerMessages';

describe('player messages', () => {
  it.each<PageMessage>([
    { type: 'start', title: 'Game', scene: { entities: [] }, engineRoot: 'https://cdn.example/1' },
    { type: 'start', title: 'Game', scene: {}, engineRoot: null },
    { type: 'stop' },
  ])('the frame reads $type', (message) => {
    expect(readPageMessage(envelope(message))).toEqual(message);
    expect(readFrameMessage(envelope(message))).toBeNull();
  });

  it.each<FrameMessage>([
    { type: 'ready' },
    { type: 'status', state: 'playing' },
    { type: 'status', state: 'failed', reason: 'No camera' },
    { type: 'render-error', payload: { outcome: 'stopped' } },
    { type: 'engine', backend: 'webgl2', fromCdn: true },
    { type: 'problem', kind: 'refused', text: 'set_quality' },
  ])('the page reads $type', (message) => {
    expect(readFrameMessage(envelope(message))).toEqual(message);
    expect(readPageMessage(envelope(message))).toBeNull();
  });

  it.each([
    null, 'ready', 7, [], {}, { type: 'ready' }, { type: 'stop', channel: 'other' },
    envelope({ type: 'navigate' } as never), envelope({ type: 'constructor' } as never),
    envelope({ type: 'status', state: 'won' } as never), envelope({ type: 'engine', backend: 'x' } as never),
    envelope({ type: 'problem', kind: 'x' } as never), envelope({ type: 'start', title: 'No scene' } as never),
  ])('ignores %j', (data) => {
    expect(readFrameMessage(data)).toBeNull();
    expect(readPageMessage(data)).toBeNull();
  });

  it('keeps text short, and text only', () => {
    const long = readFrameMessage(envelope({ type: 'status', state: 'failed', reason: 'x'.repeat(9999) }));
    expect(long).toMatchObject({ reason: 'x'.repeat(500) });
    expect(readFrameMessage(envelope({ type: 'status', state: 'failed', reason: { html: 1 } } as never))).toMatchObject({ reason: '' });
  });
});
