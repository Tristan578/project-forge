import { describe, expect, it } from 'vitest';
import { requestedLink, cleanLink, freeLink, isReservedLink, isValidLink, linkFromTitle, MAX_LINK_LENGTH } from '../gameLink';

describe('the link of a game', () => {
  it.each([
    ['Café Run!', 'cafe-run'], ['  My -- Game  ', 'my-game'], ['日本', 'my-game'], ['', 'my-game'], ['Go', 'go-game'], ['Play', 'play-game'],
    ['x'.repeat(80), 'x'.repeat(MAX_LINK_LENGTH)],
  ])('comes from the title %j', (title, link) => {
    expect(linkFromTitle(title)).toBe(link);
    expect(isValidLink(link) && !isReservedLink(link)).toBe(true);
  });

  it('is read from a tool call as the server reads it, and refused as there', () => {
    expect(requestedLink(' maze-run\n')).toBe('maze-run');
    for (const slug of ['Maze-Run', 'maze run', 'ab', '-maze', 'play', '', 7, undefined]) expect(requestedLink(slug)).toBeNull();
  });

  it('keeps a hyphen while the author is typing, which is not a valid end', () => {
    expect(cleanLink('My game')).toBe('my-game');
    expect(cleanLink('my-')).toBe('my-');
    expect(isValidLink('my-')).toBe(false);
  });

  it('is made free with a number, within the length', () => {
    expect(freeLink('run', new Set())).toBe('run');
    expect(freeLink('run', new Set(['run', 'run-2']))).toBe('run-3');
    const long = 'x'.repeat(MAX_LINK_LENGTH);
    expect(freeLink(long, new Set([long]))).toBe(`${'x'.repeat(MAX_LINK_LENGTH - 2)}-2`);
    expect(freeLink('play', new Set())).toBe('play-2');
  });
});
