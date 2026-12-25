/** The scenes that a published or exported game can change to with `forge.scene.load` (#10819). */
import type { FoundLevel } from '@/lib/gameSession/gameSession';

export type LoadedLevel = { scene: unknown } | string;

export interface PlayedLevels {
  /** All scenes of the game, the one that it starts with first. */
  list: readonly { id: string; name: string }[];
  /** Get a scene that is not the first. A text says why the game does not have it any more. Rejects when it can be tried again. */
  load: (id: string) => Promise<LoadedLevel>;
}

/** How long to wait before each further attempt. */
export const TRY_AGAIN_AFTER_MS = [500, 2000];

/** The levels of a game, each loaded once. */
export function createLevels({ list, load }: PlayedLevels) {
  const loads = new Map<string, Promise<LoadedLevel>>();
  const tryToLoad = async (id: string): Promise<LoadedLevel> => {
    for (const wait of TRY_AGAIN_AFTER_MS) {
      try {
        return await load(id);
      } catch {
        await new Promise((resolve) => { setTimeout(resolve, wait); });
      }
    }
    return load(id);
  };
  const get = (id: string) => {
    let loading = loads.get(id);
    if (!loading) {
      loading = tryToLoad(id);
      loads.set(id, loading);
      loading.catch(() => { loads.delete(id); });
    }
    return loading;
  };
  return {
    names: list.map(({ name }) => name),
    /** What `forge.scene.load(name)` opens. By name first and then by id, as in the editor. */
    find: (name: string): FoundLevel | Promise<FoundLevel> => {
      const wanted = list.find((each) => each.name === name) ?? list.find((each) => each.id === name);
      if (!wanted) return `This game has no scene "${name.slice(0, 60)}".`;
      if (wanted === list[0]) return { level: null };
      return get(wanted.id).then((found) => (typeof found === 'string' ? found : { level: { name: wanted.name, scene: found.scene } }));
    },
    /** Load what the scripts of a scene name, so that the visitor does not wait for it. */
    prepare: (sources: readonly string[]) => {
      for (const { id, name } of list.slice(1)) {
        const written = [`"${name}"`, `'${name}'`, `\`${name}\``];
        if (sources.some((source) => written.some((text) => source.includes(text)))) void get(id);
      }
    },
  };
}
