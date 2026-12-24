/**
 * @vitest-environment node
 */
import { describe, it, expect, vi, type Mock } from 'vitest';
import {
  attachGeneratedAudio,
  generatedAudioAssetName,
  type GeneratedAudioSink,
} from '../attachGeneratedAudio';

/**
 * `Mock<T>` and not `ReturnType<typeof vi.fn>`: the bare return type is
 * `Mock<Procedure | Constructable>`, which does not satisfy the sink's own
 * signatures, so intersecting the two produces a type nothing can inhabit.
 * Parameterising each mock keeps the spy assertions typed against the real
 * signature instead.
 */
function sink(): {
  importSound: Mock<GeneratedAudioSink['importSound']>;
  setAudio: Mock<GeneratedAudioSink['setAudio']>;
} {
  return { importSound: vi.fn(() => ({ assetId: 'clip-id', success: true })), setAudio: vi.fn() };
}

describe('generatedAudioAssetName', () => {
  it('prefixes with the kind and truncates the prompt', () => {
    expect(generatedAudioAssetName('sfx', 'a sword clashing against a metal shield')).toBe(
      'sfx-a sword clashing aga'
    );
  });

  it('is only for people: the entity points at the id of the clip', () => {
    const s = sink();
    const name = attachGeneratedAudio({
      kind: 'voice',
      prompt: 'Welcome, adventurer',
      audioBase64: 'AAA',
      entityId: 'e1',
      sink: s,
    });

    expect(name).toBe(generatedAudioAssetName('voice', 'Welcome, adventurer'));
    expect(s.importSound).toHaveBeenCalledWith('AAA', name);
    expect(s.setAudio.mock.calls[0][1].assetId).toBe('clip-id');
  });
});

describe('attachGeneratedAudio', () => {
  it('imports without attaching when no entity is given', () => {
    const s = sink();
    attachGeneratedAudio({ kind: 'sfx', prompt: 'explosion', audioBase64: 'AAA', sink: s });

    expect(s.importSound).toHaveBeenCalledTimes(1);
    expect(s.setAudio).not.toHaveBeenCalled();
  });

  it('puts a sound effect on the sfx bus and leaves it silent until played', () => {
    const s = sink();
    attachGeneratedAudio({
      kind: 'sfx',
      prompt: 'explosion',
      audioBase64: 'AAA',
      entityId: 'e1',
      sink: s,
    });

    const [entityId, data] = s.setAudio.mock.calls[0];
    expect(entityId).toBe('e1');
    expect(data.bus).toBe('sfx');
    expect(data.autoplay).toBe(false);
    expect(data.pitch).toBe(1.0);
  });

  it('puts dialogue on the voice bus', () => {
    const s = sink();
    attachGeneratedAudio({
      kind: 'voice',
      prompt: 'Hello there',
      audioBase64: 'AAA',
      entityId: 'e1',
      sink: s,
    });

    expect(s.setAudio.mock.calls[0][1].bus).toBe('voice');
  });

  it('makes music a non-spatial looping bed that starts on its own', () => {
    // Music is the one kind `getSpatialDefaults` has no category for: a track
    // that plays positionally, once, is not music.
    const s = sink();
    attachGeneratedAudio({
      kind: 'music',
      prompt: 'tense dungeon theme',
      audioBase64: 'AAA',
      entityId: 'e1',
      sink: s,
    });

    expect(s.setAudio.mock.calls[0][1]).toEqual({
      assetId: 'clip-id',
      volume: 0.7,
      pitch: 1.0,
      loopAudio: true,
      spatial: false,
      maxDistance: 100,
      refDistance: 1,
      rolloffFactor: 1,
      autoplay: true,
      bus: 'music',
    });
  });
});
