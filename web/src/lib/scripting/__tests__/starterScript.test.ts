import { describe, expect, it, vi } from 'vitest';
import { starterScript } from '../starterScript';

/** Run a start script the way the worker does, and call its two functions. */
function run(source: string) {
  const forge = { log: vi.fn(), translate: vi.fn() };
  const script = new Function('forge', 'entityId', `${source}; return { onStart, onUpdate };`)(forge, 'ent-1');
  script.onStart();
  script.onUpdate(0.5);
  return forge;
}

describe('starterScript (#10689)', () => {
  it('runs, and says which object it belongs to', () => {
    const source = starterScript('Player');
    expect(source).toContain('// The script of Player.');
    expect(run(source).log).toHaveBeenCalledWith('Player is ready!');
  });

  it('moves the object when the two slashes are taken away, as its comment says', () => {
    const source = starterScript('Player');
    const changed = source.replace('// forge.translate', 'forge.translate');
    expect(changed).not.toBe(source);
    expect(run(source).translate).not.toHaveBeenCalled();
    expect(run(changed).translate).toHaveBeenCalledWith('ent-1', 0.5, 0, 0);
  });

  it.each(['a "quoted" \\ name', 'two\nlines; throw 1', 'line\u2028separator; throw 1', "it's `${x}`"])(
    'is valid code for the name %j',
    (name) => {
      expect(run(starterScript(name)).log).toHaveBeenCalledTimes(1);
    },
  );

  it.each([null, undefined, ' \n '])('has words for an object without a name (%j)', (name) => {
    expect(run(starterScript(name)).log).toHaveBeenCalledWith('This object is ready!');
  });
});
