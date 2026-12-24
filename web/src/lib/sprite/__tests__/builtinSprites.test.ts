/** @vitest-environment node */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import commands from '@/data/commands.json';
import {
  BUILTIN_SPRITES,
  builtinSpriteFor,
  builtinSpriteId,
  isBuiltinSpriteId,
  newSpriteSize,
} from '../builtinSprites';

const RUST = readFileSync(
  resolve(__dirname, '../../../../../engine/src/core/builtin_sprites.rs'),
  'utf8',
);

describe('built-in pictures', () => {
  it('lists exactly the pictures the engine has, in the same order', () => {
    const inEngine = [...RUST.matchAll(/^ {8}name: "([a-z]+)",$/gm)].map(match => match[1]);
    expect(inEngine.length).toBeGreaterThan(0);
    expect(BUILTIN_SPRITES.map(sprite => sprite.name)).toEqual(inEngine);
  });

  it('tells the assistant about every one of them', () => {
    for (const tool of ['create_sprite', 'set_sprite_texture']) {
      const text = JSON.stringify(commands.commands.find(command => command.name === tool));
      for (const sprite of BUILTIN_SPRITES) expect(text).toContain(builtinSpriteId(sprite.name));
    }
  });

  it.each([
    ['player', 'Fox', undefined, 'fox'],
    ['interactable', 'Berry 1', undefined, 'berry'],
    ['interactable', 'GoldenBerries', undefined, 'berry'],
    ['interactable', 'Pickup', 'sprite:coin-spin', 'coin'],
    ['trigger', 'Exit Portal', 'primitive:cube', 'door'],
    ['decoration', 'Pine_Tree', undefined, 'tree'],
    ['enemy', 'Snapper', undefined, 'slime'],
    ['player', 'Starling', undefined, 'hero'],
    ['decoration', 'Flagstone', undefined, 'tree'],
    ['constructor', 'Thing', undefined, 'crate'],
  ])('draws a %s named %s (%s) as %s', (role, name, appearance, picture) => {
    expect(builtinSpriteFor(role, name, appearance)).toBe(picture);
  });

  it('recognises its own ids and no others', () => {
    expect(isBuiltinSpriteId('builtin:fox')).toBe(true);
    expect(isBuiltinSpriteId('builtin:dragon')).toBe(false);
    expect(isBuiltinSpriteId('fox')).toBe(false);
  });

  it('sizes a new sprite to the zoom it will be seen at', () => {
    expect(newSpriteSize(48)).toEqual([1, 1]);
    expect(newSpriteSize(1)).toEqual([64, 64]);
    expect(newSpriteSize(undefined)).toEqual([64, 64]);
  });
});
