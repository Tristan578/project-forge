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
  type PrefabChildRef,
  type PrefabInstance,
  type PrefabOverrideMap,
} from './prefabInstance';
import {
  getBuiltInPrefabs,
  getPrefab,
  getPrefabInstances,
  loadPrefabInstances,
  loadPrefabs,
  savePrefabInstancesToStorage,
  savePrefabsToStorage,
  updatePrefab,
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

/** The place of a nested prefab's object. */
const inside = (link: Link, child: PrefabChildRef) => ({
  parentId: link.entityId,
  nestedIn: { instanceId: link.instanceId, childId: child.instanceId },
});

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
    planned.push(...plan(nested, child.overrides, inside(link, child)));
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

/** A linked object that is in the scene. */
export interface PlacedInstance {
  link: Link;
  now: PrefabSnapshot;
  /** What was changed on it, or given to it when it was placed. It does not follow the prefab. */
  overridden: Part[];
}

/** @returns The linked objects of a prefab that are in the scene, or null without an answer. */
export async function placedInstances(editor: Pick<PrefabEditor, 'dispatchCommand'>, prefabId: string): Promise<PlacedInstance[] | null> {
  const links = getPrefabInstances(prefabId).filter((link): link is Link => link.entityId !== undefined);
  const objects = await Promise.all(links.map(({ entityId }) => readObject(editor.dispatchCommand, entityId)));
  if (objects.includes(null)) return null;
  return links.flatMap((link, i) => {
    const object = objects[i];
    if (!object?.found) return [];
    const now = snapshotOf(object);
    return [{ link, now, overridden: PARTS.filter((part) => !link.followed?.[part]?.includes(fingerprint(now, part))) }];
  });
}

/** The prefab, changed to be like an object. Its own name and place stay. */
async function sourceFrom(editor: PrefabEditor, prefab: Prefab, entityId: string): Promise<PrefabInstanceOpResult<PrefabSnapshot>> {
  if (getBuiltInPrefabs().includes(prefab)) {
    return fail(`"${prefab.name}" is built in and cannot be changed. Save the object as a prefab of your own.`);
  }
  const object = await readObject(editor.dispatchCommand, entityId);
  if (!object?.found) return fail(`There is no object with id ${entityId}`);
  const now = snapshotOf(object);
  const { entityType, name, transform } = prefab.snapshot;
  if (now.entityType !== entityType) {
    return fail(`"${prefab.name}" is a ${entityType}, and the object is a ${now.entityType || 'different thing'}. Save it as a prefab of its own.`);
  }
  return { ok: true, value: { ...now, name, transform: { ...now.transform, position: transform.position } } };
}

/** What `applyPrefab` did. */
export interface PrefabApplied {
  /** Linked objects in the scene, and how many of them changed. */
  instances: number;
  updated: number;
  /** Objects made for prefabs that were nested since. */
  added: number;
  /** What was left alone. */
  kept: Array<{ entityId: string; fields: Part[] }>;
}

/**
 * Make every linked object in the scene follow its prefab again. What was changed on an
 * object stays, and so does where it stands.
 *
 * @param fromEntityId First make the prefab like this object.
 * @returns What changed. On an error neither the scene nor the prefab has.
 */
export async function applyPrefab(editor: PrefabEditor, prefabId: string, fromEntityId?: string): Promise<PrefabInstanceOpResult<PrefabApplied>> {
  const prefab = getPrefab(prefabId);
  if (!prefab) return fail(`Prefab not found: ${prefabId}`);
  const reason = await whyNot(editor);
  if (reason) return fail(reason);
  const from = fromEntityId === undefined ? null : await sourceFrom(editor, prefab, fromEntityId);
  if (from?.ok === false) return from;
  const source = from?.value ?? prefab.snapshot;
  const placed = await placedInstances(editor, prefab.id);
  if (!placed) return fail('The engine did not answer. Try again when the editor has loaded.');

  const all = loadPrefabInstances();
  const links: Link[] = [];
  const added: Planned[] = [];
  const changes: object[] = [];
  const kept: PrefabApplied['kept'] = [];
  try {
    for (const { link, now, overridden } of placed) {
      // The prefab is like this object now, so nothing on it is different but its name.
      const own = link.entityId === fromEntityId ? overridden.filter((part) => part === 'name') : overridden;
      if (own.length > 0) kept.push({ entityId: link.entityId, fields: own });
      const overrides = Object.fromEntries(own.map((part) => [part, now[part] ?? null]));
      // Too big to keep: then only that it is an override. The value is on the object.
      links.push({ ...link, overrides: isOverrideMapWithinSizeLimit(overrides) ? overrides : Object.fromEntries(own.map((part) => [part, null])) });
      const parts = PARTS.filter((part) => !own.includes(part) && fingerprint(source, part) !== fingerprint(now, part))
        // A shape always has a material, and a lamp its light.
        .filter((part) => source[part] !== undefined || (part !== 'material' && part !== 'light'))
        .map((part) => ({ [part]: part === 'transform' ? { ...source.transform, position: now.transform.position } : source[part] ?? null }));
      if (parts.length > 0) changes.push({ entityId: link.entityId, parts });
      for (const child of prefab.children ?? []) {
        // One that was deleted from this object has a link too, and stays away.
        if (all.some(({ nestedIn }) => nestedIn?.instanceId === link.instanceId && nestedIn.childId === child.instanceId)) continue;
        const nested = getPrefab(child.prefabId);
        if (nested) added.push(...plan(nested, child.overrides, inside(link, child)));
      }
      if (all.length + added.length > MAX_LINKS) return fail(`A scene has at most ${MAX_LINKS} linked objects`);
    }
  } catch (error) {
    return fail(error instanceof Error ? error.message : 'The prefab cannot be applied');
  }

  const touched = [...links, ...added.map(({ link }) => link)];
  const library = loadPrefabs();
  try {
    if (from) updatePrefab(prefab.id, source);
  } catch {
    return fail('The browser has no room to keep the prefab. Nothing was changed.');
  }
  const refusal = write(editor, `Update ${prefab.name}`, [...changes, ...added.map(toMake)], touched);
  if (refusal) {
    if (from) savePrefabsToStorage(library);
    return fail(refusal);
  }
  await settle(editor, touched);
  return { ok: true, value: { instances: placed.length, updated: changes.length, added: added.length, kept } };
}
