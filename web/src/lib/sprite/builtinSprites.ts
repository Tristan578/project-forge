/**
 * The pictures that ship with the engine (#10464).
 *
 * A sprite whose texture asset id is `builtin:<name>` draws one of these. They
 * are compiled into the engine (`engine/src/core/builtin_sprites.rs`), so they
 * work in every scene, saved project and exported game without an upload. The
 * test compares this list with the engine's.
 */

export const BUILTIN_SPRITE_PREFIX = 'builtin:';

/** Name in the engine, and what a creator reads in the Sprite inspector. */
export const BUILTIN_SPRITES = [
  { name: 'hero', label: 'Hero' },
  { name: 'fox', label: 'Fox' },
  { name: 'person', label: 'Person' },
  { name: 'slime', label: 'Slime' },
  { name: 'berry', label: 'Berry' },
  { name: 'coin', label: 'Coin' },
  { name: 'gem', label: 'Gem' },
  { name: 'star', label: 'Star' },
  { name: 'flag', label: 'Flag' },
  { name: 'door', label: 'Door' },
  { name: 'spikes', label: 'Spikes' },
  { name: 'crate', label: 'Crate' },
  { name: 'tree', label: 'Tree' },
] as const;

export type BuiltinSpriteName = (typeof BUILTIN_SPRITES)[number]['name'];

/** The texture asset id that draws a built-in picture. */
export function builtinSpriteId(name: BuiltinSpriteName): string {
  return `${BUILTIN_SPRITE_PREFIX}${name}`;
}

/** Whether an asset id names one of the built-in pictures. */
export function isBuiltinSpriteId(assetId: string): boolean {
  return BUILTIN_SPRITES.some(sprite => builtinSpriteId(sprite.name) === assetId);
}

/**
 * Words that pick a picture, tried in order. Matched as whole words, plural
 * included, so "Flagstone" is no flag and "Starter" is no star.
 */
const WORDS: ReadonlyArray<readonly [BuiltinSpriteName, string]> = [
  ['fox', 'fox|foxes|cat|dog|wolf|animal|kitten|puppy|squirrel|raccoon'],
  ['berry', 'berry|berries|strawberry|strawberries|blueberry|blueberries|raspberry|raspberries|fruit|apple|cherry|cherries|food|mushroom'],
  ['coin', 'coin|gold|money|token|ring'],
  ['gem', 'gem|crystal|diamond|jewel|ruby|rubies|emerald|sapphire|treasure'],
  ['star', 'star'],
  ['spikes', 'spike|thorn|trap|saw|hazard'],
  ['door', 'door|portal|gate|exit|cave|house|home|den'],
  ['flag', 'flag|goal|finish|checkpoint'],
  ['tree', 'tree|bush|bushes|plant|forest|pine|oak'],
  ['crate', 'crate|box|boxes|barrel|chest|block'],
  ['slime', 'slime|blob|monster|ghost|goblin|bat|spider|snake'],
];

const MATCHERS = WORDS.map(
  ([name, words]) => [name, new RegExp(`\\b(?:${words})s?\\b`, 'gi')] as const,
);

const ROLE_SPRITE: Readonly<Record<string, BuiltinSpriteName>> = {
  player: 'hero',
  enemy: 'slime',
  npc: 'person',
  decoration: 'tree',
  trigger: 'flag',
  interactable: 'coin',
  projectile: 'star',
};

/**
 * The pictures that the words may choose from. Without it, a player called
 * "Treasure Hunter" was a gem, and an enemy called "Cave Bat" a door.
 */
const ROLE_CHOICES: Readonly<Record<string, readonly BuiltinSpriteName[]>> = {
  player: ['fox', 'slime'],
  enemy: ['fox', 'slime', 'spikes'],
  npc: ['fox', 'slime'],
  projectile: ['berry', 'coin', 'gem', 'star'],
};

/** "BerryBush_2" and "sprite:coin-spin" read as separate words. */
function words(text: string): string {
  return text.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[^A-Za-z]+/g, ' ');
}

/**
 * The picture that fits a designed entity best: its name first, then what the
 * design says it looks like, then its role. The role also limits the choice. Of
 * several words the last one counts, because it says what the thing is: a berry
 * bush is a bush, and a treasure chest a chest.
 */
export function builtinSpriteFor(
  role: string,
  name: string,
  appearance: string | undefined,
): BuiltinSpriteName {
  const choices = Object.hasOwn(ROLE_CHOICES, role) ? ROLE_CHOICES[role] : undefined;
  for (const text of [name, appearance ?? '']) {
    const readable = words(text);
    let last = -1;
    let picture: BuiltinSpriteName | undefined;
    for (const [sprite, matcher] of MATCHERS) {
      if (choices && !choices.includes(sprite)) continue;
      const at = [...readable.matchAll(matcher)].at(-1)?.index ?? -1;
      if (at > last) [last, picture] = [at, sprite];
    }
    if (picture) return picture;
  }
  return Object.hasOwn(ROLE_SPRITE, role) ? (ROLE_SPRITE[role] ?? 'crate') : 'crate';
}

/** Pixels on screen that one sprite of a new, unzoomed 2D scene covers. */
const UNZOOMED_SPRITE_SIZE = 64;

/**
 * World size of a new sprite: one unit where the view is zoomed in on a level
 * measured in units, as in every generated game, and 64 where a unit is still
 * about a pixel. A fixed size would be a speck in one and fill the other.
 */
export function newSpriteSize(zoom: number | undefined): [number, number] {
  const size = zoom !== undefined && zoom >= 8 ? 1 : UNZOOMED_SPRITE_SIZE;
  return [size, size];
}
