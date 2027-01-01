/**
 * Linked prefab instances in the scene (#10049).
 *
 * The panel and the assistant both come here. `prefabStore.ts` keeps the definitions and the
 * links; this module makes the objects. The engine writes all objects of one call in one
 * frame and as one step of Undo (`core/prefab_objects.rs`).
 */
import { engineCaughtUp, isTabHidden } from '@/lib/engine/engineAnswers';
import { readObject, type ObjectState } from '@/lib/engine/objectState';
import type { CommandResponse } from '@/hooks/useEngine';
import type { EditorState } from '@/stores/editorStore';
import { hashSnapshot } from './assetVersion';
import {
  createInstance,
  isOverrideMapWithinSizeLimit,
  resolveInstance,
  MAX_FOLLOWED,
  MAX_OVERRIDE_MAP_BYTES,
  type PrefabInstance,
  type PrefabOverrideMap,
} from './prefabInstance';
import {
  getPrefab,
  loadPrefabInstances,
  savePrefabInstancesToStorage,
  type Prefab,
  type PrefabInstanceOpResult,
  type PrefabSnapshot,
} from './prefabStore';

/** What the assistant's tools have as their context, and the panel puts together. */
export interface PrefabEditor {
  store: Pick<EditorState, 'engineMode'>;
  dispatchCommand: (command: string, payload: unknown) => CommandResponse | void;
}

/** The type of an object never changes, so it is not a part. */
const PARTS = ['name', 'transform', 'material', 'light', 'physics', 'script', 'audio', 'particle'] as const;
type Part = (typeof PARTS)[number];

/** `sceneManager.ts` reads no more than this many out of a scene file. */
const MAX_LINKS = 5000;

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

/** What a prefab holds of an object. Physics and particles that are switched off are none. */
export function snapshotOf(object: ObjectState): PrefabSnapshot {
  return {
    entityType: object.entityType ?? '',
    name: object.name ?? '',
    transform: {
      position: object.transform?.position ?? [0, 0, 0],
      rotation: object.transform?.rotation ?? [0, 0, 0],
      scale: object.transform?.scale ?? [1, 1, 1],
    },
    material: object.material ?? undefined,
    light: object.light ?? undefined,
    physics: object.physicsEnabled ? object.physics ?? undefined : undefined,
    script: object.script ?? undefined,
    audio: object.audio ?? undefined,
    particle: object.particleEnabled ? object.particle ?? undefined : undefined,
  };
}

/** Where an object stands is its own, and a drag must not count as noise in its size. */
function fingerprint(snapshot: PrefabSnapshot, part: Part): string {
  const value = part === 'transform'
    ? { rotation: snapshot.transform.rotation, scale: snapshot.transform.scale }
    : snapshot[part] ?? null;
  return hashSnapshot(JSON.parse(JSON.stringify(value), (_, inner: unknown) =>
    typeof inner === 'number' ? Number(inner.toFixed(4)) : inner));
}

/** `{ metallic: 1 }` changes one value of the material that the prefab has. */
export function completeOverrides(overrides: PrefabOverrideMap | undefined, source: PrefabSnapshot): PrefabOverrideMap {
  const isObject = (value: unknown): value is object => typeof value === 'object' && value !== null && !Array.isArray(value);
  return Object.fromEntries(Object.entries(overrides ?? {}).map(([field, value]) => {
    const whole: unknown = Object.hasOwn(source, field) ? source[field as keyof PrefabSnapshot] : undefined;
    return [field, isObject(value) && isObject(whole) ? { ...whole, ...value } : value];
  }));
}

type Link = PrefabInstance & { entityId: string };

/** An object to make, with the link that it gets. */
interface Planned { link: Link; snapshot: PrefabSnapshot; parentId?: string | undefined }

/** An instance of `prefab` and, inside it, one of every prefab nested in it. */
function plan(prefab: Prefab, overrides: PrefabOverrideMap | undefined, place?: Pick<Planned, 'parentId'> & Pick<PrefabInstance, 'nestedIn'>): Planned[] {
  const link = {
    ...createInstance(prefab.id, completeOverrides(overrides, prefab.snapshot)),
    entityId: crypto.randomUUID(),
    ...(place?.nestedIn && { nestedIn: place.nestedIn }),
  };
  const planned: Planned[] = [{ link, snapshot: resolveInstance(link, prefab), parentId: place?.parentId }];
  for (const child of prefab.children ?? []) {
    const nested = getPrefab(child.prefabId);
    if (!nested) throw new Error(`"${prefab.name}" contains a prefab that is gone: ${child.prefabId}`);
    planned.push(...plan(nested, child.overrides, {
      parentId: link.entityId,
      nestedIn: { instanceId: link.instanceId, childId: child.instanceId },
    }));
    if (planned.length > MAX_LINKS) throw new Error(`"${prefab.name}" has more than ${MAX_LINKS} objects`);
  }
  return planned;
}

/** For the engine: what to make. A part that the prefab does not have is left as a new object has it. */
function toMake({ link, snapshot, parentId }: Planned) {
  return {
    entityId: link.entityId,
    entityType: snapshot.entityType,
    ...(parentId && { parentId }),
    parts: PARTS.filter((part) => snapshot[part] !== undefined).map((part) => ({ [part]: snapshot[part] })),
  };
}

/** Why the scene cannot be changed now. Nothing is sent, or it would happen later, unasked. */
async function whyNot({ store, dispatchCommand }: PrefabEditor): Promise<string | null> {
  if (store.engineMode !== 'edit') return 'A game is running. Stop it first.';
  if (await engineCaughtUp(dispatchCommand, 'stop')) return null;
  return isTabHidden()
    ? 'The editor tab is hidden, and the engine only works while it is visible.'
    : 'The engine did not answer. Try again when the editor has loaded.';
}

/**
 * Write objects and their links: all of them, or none.
 * @returns Why nothing was written, or null.
 */
function write({ dispatchCommand }: PrefabEditor, label: string, objects: object[], links: Link[]): string | null {
  const before = loadPrefabInstances();
  // The links first: when they cannot be kept, there must be no object without one.
  try {
    const all = new Map([...before, ...links].map((link) => [link.instanceId, link]));
    savePrefabInstancesToStorage([...all.values()]);
  } catch {
    return 'The browser has no room to keep the links. Nothing was changed.';
  }
  const answer = dispatchCommand('write_prefab_objects', { label, objects });
  if (answer?.success !== false) return null;
  savePrefabInstancesToStorage(before);
  return `The engine refused it: ${answer.error ?? 'no reason given'}`;
}

/**
 * Note what the objects have now as what they took from the prefab, except for overrides.
 * The engine fills defaults in and rounds, so this is not always what was sent.
 * @returns The links whose object was not made. They are dropped.
 */
async function settle(editor: PrefabEditor, links: Link[]): Promise<ReadonlySet<string>> {
  const objects = await Promise.all(links.map(({ entityId }) => readObject(editor.dispatchCommand, entityId)));
  const missing = new Set(links.filter((_, i) => objects[i]?.found === false).map(({ instanceId }) => instanceId));
  const settled = new Map(links.map((link, i) => {
    const object = objects[i];
    if (!object?.found) return [link.instanceId, link];
    const now = snapshotOf(object);
    const followed = { ...link.followed };
    for (const part of PARTS) {
      if (Object.hasOwn(link.overrides, part)) continue;
      const taken = fingerprint(now, part);
      followed[part] = [...(followed[part] ?? []).filter((old) => old !== taken), taken].slice(-MAX_FOLLOWED);
    }
    return [link.instanceId, { ...link, followed }];
  }));
  // Another scene may have been opened in the meantime, with links of its own.
  savePrefabInstancesToStorage(loadPrefabInstances()
    .filter(({ instanceId }) => !missing.has(instanceId))
    .map((link) => settled.get(link.instanceId) ?? link));
  return missing;
}

/**
 * Put a linked instance of a prefab into the scene, with every prefab nested in it.
 *
 * @param prefabId Id or name.
 * @param options.overrides Fields that this instance has of its own. An object changes the
 *   values it names of what the prefab has.
 * @returns The link of the outer object. On an error nothing was placed.
 */
export async function placePrefabInstance(
  editor: PrefabEditor,
  prefabId: string,
  options: { position?: [number, number, number] | undefined; overrides?: PrefabOverrideMap | undefined } = {},
): Promise<PrefabInstanceOpResult<Link>> {
  const prefab = getPrefab(prefabId);
  if (!prefab) return fail(`Prefab not found: ${prefabId}`);
  if (!isOverrideMapWithinSizeLimit(options.overrides)) {
    return fail(`Overrides exceed the ${MAX_OVERRIDE_MAP_BYTES}-byte size limit`);
  }
  const reason = await whyNot(editor);
  if (reason) return fail(reason);

  let planned: Planned[];
  try {
    planned = plan(prefab, options.overrides);
    if (loadPrefabInstances().length + planned.length > MAX_LINKS) return fail(`A scene has at most ${MAX_LINKS} linked objects`);
  } catch (error) {
    return fail(error instanceof Error ? error.message : 'The prefab cannot be placed');
  }
  const [root] = planned;
  if (options.position) root.snapshot.transform.position = options.position;

  const links = planned.map(({ link }) => link);
  const refusal = write(editor, `Place ${prefab.name}`, planned.map(toMake), links);
  if (refusal) return fail(refusal);
  if ((await settle(editor, links)).has(root.link.instanceId)) return fail(`The engine did not make "${prefab.name}"`);
  return { ok: true, value: root.link };
}
