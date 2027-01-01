import { describe, expect, it } from 'vitest';
import { nameFromDescription } from '../projectName';

describe('nameFromDescription (#10149)', () => {
  it.each([
    ['a space platformer with lasers', 'Space platformer with lasers'],
    ['I want to make a game where a cat steals fish. It has 3 levels.', 'Cat steals fish'],
    ['Make me a racing game', 'Racing game'],
    ['a quiet forest walk where you find glowing crystals', 'Quiet forest walk'],
    ['zombies!', 'Zombies'],
    ['Game of thorns', 'Game of thorns'],
    ['', 'My Game'],
    ['   \n ', 'My Game'],
    ['...', 'My Game'],
  ])('%s -> %s', (text, name) => {
    expect(nameFromDescription(text)).toBe(name);
  });

  it('cuts text without spaces, and no emoji in half', () => {
    const name = nameFromDescription('\u{1F680}'.repeat(60));
    expect(Array.from(name)).toHaveLength(40);
    expect(name.isWellFormed()).toBe(true);
  });
});
