import { describe, expect, it, vi } from 'vitest';
import { quarantineRemixedScripts } from '@/lib/security/remixSanitizer';
import { turnOffFileScripts } from '../fileScripts';

vi.mock('@/lib/security/remixSanitizer', async (original) => {
  const actual = await original<typeof import('@/lib/security/remixSanitizer')>();
  return { quarantineRemixedScripts: vi.fn(actual.quarantineRemixedScripts) };
});

const FILE = JSON.stringify({ entities: [{ entityId: 'a' }], prefabDefinitions: [{ snapshot: { script: { source: 'p()', enabled: true } } }] });

describe('turnOffFileScripts', () => {
  it('returns the same text when the sanitizer changed nothing', () => {
    const spaced = '{ "entities": [] }';
    expect(turnOffFileScripts(spaced)).toEqual({ json: spaced, turnedOff: [] });
  });

  // The sanitizer can turn off scripts that it does not count, such as those in prefabs.
  it('loads what the sanitizer changed, even when it counted no script', () => {
    const safe = JSON.parse(FILE.replace('true', 'false'));
    vi.mocked(quarantineRemixedScripts).mockReturnValueOnce({ sceneData: safe, quarantined: 0 });
    expect(turnOffFileScripts(FILE)).toEqual({ json: JSON.stringify(safe), turnedOff: [] });
  });

  it('reports what was on in a file whose entity list has gaps', () => {
    const scripts = [null, { entityId: 'a', scriptData: ['a()', true] }, { entityId: 'b', scriptData: ['b()', 'true'] }];
    expect(turnOffFileScripts(JSON.stringify({ entities: scripts })).turnedOff).toEqual([{ entityId: 'a', name: '', source: 'a()' }]);
  });
});
