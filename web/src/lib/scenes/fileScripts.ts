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
import { quarantineRemixedScripts } from '@/lib/security/remixSanitizer';
import { dismissToast, showPersistentWarning } from '@/lib/toast';
import { useEditorStore } from '@/stores/editorStore';

interface FileScript {
  entityId: string;
  source: string;
  template?: string;
}

type Entity = { entityId?: unknown; scriptData?: { source: string; template?: unknown } };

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
  // It returns its input when it changed nothing. Its count leaves some scripts out.
  const { sceneData } = quarantineRemixedScripts(scene);
  if (sceneData === scene) return { json, turnedOff: [] };

  // The sanitizer returns what it did not change by reference, and can leave objects out,
  // so what it changed is what was not there before.
  const before = new Set(entitiesOf(scene).map((entity) => entity?.scriptData));
  // The engine also reads a script from a list, `[source, enabled]`. One that was off there stays off.
  const offInList = new Set(entitiesOf(scene)
    .filter((entity) => Array.isArray(entity?.scriptData) && entity.scriptData[1] !== true)
    .map((entity) => entity?.entityId));
  const turnedOff = entitiesOf(sceneData).flatMap((entity): FileScript[] => {
    const { entityId, scriptData } = entity ?? {};
    if (!scriptData || before.has(scriptData) || offInList.has(entityId) || typeof entityId !== 'string') return [];
    const { source, template } = scriptData;
    return [{ entityId, source, ...(typeof template === 'string' ? { template } : {}) }];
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

/**
 * Tell the person which scripts were turned off, with one action that turns them back on.
 * Call it once the engine has accepted the scene. The notice goes away when another scene
 * opens, because the action would no longer be about what is on screen.
 * @param turnedOff From {@link turnOffFileScripts}. Shows nothing when it is empty.
 */
export function offerFileScripts(turnedOff: readonly FileScript[]): void {
  if (turnedOff.length === 0) return;
  const one = turnedOff.length === 1;
  const revision = useEditorStore.getState().sceneOperationRevision;
  notices += 1;
  // A new id each time: sonner closes a toast a frame later, which would close a new one with the same id.
  const id = `file-scripts-${notices}`;

  const unsubscribe = useEditorStore.subscribe((state) => {
    if (state.sceneOperationRevision === revision) return;
    unsubscribe();
    dismissToast(id);
  });

  showPersistentWarning(
    `${scripts(turnedOff.length)} in this file ${one ? 'was' : 'were'} turned off. Scripts run as you and can use your `
      + `tokens, so turn ${one ? 'it' : 'them'} on only if you made this file or trust who did.`,
    {
      id,
      action: {
        label: `Turn on ${scripts(turnedOff.length)}`,
        onClick: () => {
          unsubscribe();
          const { sceneOperationRevision, setScript } = useEditorStore.getState();
          if (sceneOperationRevision !== revision) return;
          for (const { entityId, source, template } of turnedOff) {
            const { allScripts } = useEditorStore.getState();
            // Not one that was edited or removed since: that is no longer the file's script.
            if (!Object.hasOwn(allScripts, entityId) || allScripts[entityId].source !== source) continue;
            setScript(entityId, source, true, template);
          }
        },
      },
    },
  );
}
