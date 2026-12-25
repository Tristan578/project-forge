/** The scenes that a published or exported game can change to with `forge.scene.load` (#10819). */
import type { FoundLevel } from '@/lib/gameSession/gameSession';

export interface PlayedLevels {
  /** All scenes of the game, the one that it starts with first. */
  list: readonly { id: string; name: string }[];
  /** Get a scene that is not the first. A text says why the game does not have it any more. Rejects when it can be tried again. */
  load: (id: string) => Promise<{ scene: unknown } | string>;
}

/** @returns What `forge.scene.load(name)` opens. By name first and then by id, as in the editor. */
export function findLevel({ list, load }: PlayedLevels, name: string): FoundLevel | Promise<FoundLevel> {
  const wanted = list.find((each) => each.name === name) ?? list.find((each) => each.id === name);
  if (!wanted) return `This game has no scene "${name.slice(0, 60)}".`;
  if (wanted === list[0]) return { level: null };
  return load(wanted.id).then((found) => (typeof found === 'string' ? found : { level: { name: wanted.name, scene: found.scene } }));
}
