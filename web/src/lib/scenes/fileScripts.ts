/**
 * Scripts in a scene that comes from outside the project: a picked file, or JSON handed
 * to the assistant or a connected agent (SEC-2 in CLAUDE.md).
 *
 * Play runs a scene's scripts as the signed-in person, where they can spend tokens
 * through `forge.ai`. So they arrive turned off, in the JSON itself, before the engine or
 * the store sees them. People open their own backups the same way, so the person is told
 * and can turn them back on at once. The person's own copies (cloud projects, recovery
 * copies, checkpoints, scene switches) do not pass through here.
 */
import { nestsDeeperThan } from '@/lib/utils/nesting';
import { MAX_FILE_DEPTH } from './projectSet';
import { quarantineRemixedScripts } from '@/lib/security/remixSanitizer';
import { dismissToast, showInfo, showPersistentWarning } from '@/lib/toast';
import { useEditorStore } from '@/stores/editorStore';

interface FileScript {
  entityId: string;
  /** The object's name, from the file. */
  name: string;
  source: string;
  template?: string;
}

type Entity = { entityId?: unknown; name?: unknown; scriptData?: { source: string; template?: unknown } };

const entitiesOf = (scene: unknown): (Entity | null)[] => {
  const entities = (scene as { entities?: unknown } | null)?.entities;
  return Array.isArray(entities) ? entities as (Entity | null)[] : [];
};

/**
 * @param json Scene JSON from outside. Text that is not JSON is returned as it is, for
 * `loadScene` to refuse.
 * @returns The JSON to load, and the scripts of objects that were turned off in it. The
 * same text when no script was on.
 * @throws When the scene cannot be written back without its scripts. It must not be loaded.
 */
export function turnOffFileScripts(json: string): { json: string; turnedOff: FileScript[] } {
  let scene: unknown;
  try {
    scene = JSON.parse(json);
  } catch {
    return { json, turnedOff: [] };
  }
  // What can be read of it would be loaded as a scene, in place of the one that is open.
  if (nestsDeeperThan(scene, MAX_FILE_DEPTH)) throw new Error('The scene is nested too deeply.');
  // It returns its input when it changed nothing. Its count leaves some scripts out.
  const { sceneData } = quarantineRemixedScripts(scene);
  if (sceneData === scene) return { json, turnedOff: [] };

  // The sanitizer returns what it did not change by reference, and can leave objects out,
  // so what it changed is what was not there before.
  const before = new Set(entitiesOf(scene).map((entity) => entity?.scriptData));
  // Engine builds from before #10573 also read a script from a list, `[source, enabled]`. One that
  // was off there stays off.
  const offInList = new Set(entitiesOf(scene)
    .filter((entity) => Array.isArray(entity?.scriptData) && entity.scriptData[1] !== true)
    .map((entity) => entity?.entityId));
  const turnedOff = entitiesOf(sceneData).flatMap((entity): FileScript[] => {
    const { entityId, name, scriptData } = entity ?? {};
    if (!scriptData || before.has(scriptData) || offInList.has(entityId) || typeof entityId !== 'string') return [];
    const { source, template } = scriptData;
    return [{ entityId, name: typeof name === 'string' ? name : '', source, ...(typeof template === 'string' ? { template } : {}) }];
  });
  try {
    // `null` when the whole file is a list, which `loadScene` refuses.
    return { json: JSON.stringify(sceneData), turnedOff };
  } catch {
    // Too deep to write. The engine could still read the original, with its scripts on.
    throw new Error('The scene is nested too deeply.');
  }
}

const scripts = (count: number) => `${count} ${count === 1 ? 'script' : 'scripts'}`;

let notices = 0;

const NAMED = 3;
const NAME_LENGTH = 40;

/** ` (on "Coin" and "Door")`, when there are few enough to read. The names come from the file, so they are cut. */
function objectNames(turnedOff: readonly FileScript[]): string {
  if (turnedOff.length > NAMED || turnedOff.some(({ name }) => !name.trim())) return '';
  const names = turnedOff.map(({ name }) => `"${name.length > NAME_LENGTH ? `${name.slice(0, NAME_LENGTH)}...` : name}"`);
  return ` (on ${new Intl.ListFormat('en').format(names)})`;
}

const LATER = 'You can read them and turn them on one at a time in the Scripts panel.';

/** Run `then` when no game runs any more, unless another scene opens first. */
function onceStopped(scene: number, then: () => void): void {
  const unsubscribe = useEditorStore.subscribe(({ engineMode, openedSceneCount }) => {
    if (openedSceneCount !== scene) unsubscribe();
    else if (engineMode === 'edit') {
      unsubscribe();
      // The engine reports this from inside its own frame, and takes no command there.
      queueMicrotask(() => { if (useEditorStore.getState().openedSceneCount === scene) then(); });
    }
  });
}

/**
 * Tell the person which scripts were turned off, and offer to turn them back on.
 * Call it once the engine has accepted the scene. The notice goes away when another scene
 * opens, because it would no longer be about what is on screen.
 * @param turnedOff From {@link turnOffFileScripts}. Shows nothing when it is empty.
 * @param offer Whether to offer the action. Not for a scene that the person did not pick.
 */
export function noticeFileScripts(turnedOff: readonly FileScript[], { offer }: { offer: boolean }): void {
  if (turnedOff.length === 0) return;
  const one = turnedOff.length === 1;
  const scene = useEditorStore.getState().openedSceneCount;
  notices += 1;
  // A new id each time: sonner closes a toast a frame later, which would close a new one with the same id.
  const id = `file-scripts-${notices}`;

  const unsubscribe = useEditorStore.subscribe((state) => {
    if (state.openedSceneCount === scene) return;
    unsubscribe();
    dismissToast(id);
  });

  // As they were loaded. A conversation of the file that got a new id has it in the scripts, too (#10602).
  const { allScripts: opened } = useEditorStore.getState();
  const loaded = turnedOff.map((script) => ({
    ...script, source: Object.hasOwn(opened, script.entityId) ? opened[script.entityId].source : script.source,
  }));

  const turnOn = () => {
    for (const { entityId, source, template } of loaded) {
      const { allScripts, setScript } = useEditorStore.getState();
      // Not one that was edited or removed since: that is no longer the file's script.
      if (!Object.hasOwn(allScripts, entityId) || allScripts[entityId].source !== source) continue;
      setScript(entityId, source, true, template);
    }
  };

  const found = `${scripts(turnedOff.length)} in this ${offer ? 'file' : 'scene'}${objectNames(turnedOff)} ${one ? 'was' : 'were'} turned off. `
    + `Scripts run as you and can use your tokens, so turn ${one ? 'it' : 'them'} on only if you made this ${offer ? 'file' : 'scene'} `
    + `or trust who did. ${one ? 'You can read it and turn it on in the Scripts panel.' : LATER}`;
  if (!offer) {
    showPersistentWarning(found, { id });
    return;
  }
  showPersistentWarning(found, {
    id,
    action: {
      label: `Turn on ${scripts(turnedOff.length)}`,
      onClick: () => {
        unsubscribe();
        const { openedSceneCount, engineMode } = useEditorStore.getState();
        if (openedSceneCount !== scene) return;
        if (engineMode === 'edit') {
          turnOn();
          return;
        }
        // Stop puts back the scripts from before Play, so turning them on now would not last.
        showInfo(`${one ? 'The script turns' : 'The scripts turn'} on when the game stops.`);
        onceStopped(scene, turnOn);
      },
    },
  });
}
