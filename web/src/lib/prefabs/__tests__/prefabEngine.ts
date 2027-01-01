/** An engine for prefab tests: `core/prefab_objects.rs` and `core/object_state.rs`, on a map. */
import { vi } from 'vitest';
import { offerEngineAnswer } from '@/lib/engine/engineAnswers';
import type { ObjectState } from '@/lib/engine/objectState';
import type { PrefabEditor } from '../prefabScene';

type Json = Record<string, unknown>;
export type FakeObject = Partial<ObjectState> & { parentId?: string | undefined };
interface Write { entityId: string; entityType?: string; parentId?: string; parts: Json[] }

/** Numbers are 32 bits wide in the engine. */
const f32 = <T>(value: T): T => JSON.parse(JSON.stringify(value ?? null), (_, inner: unknown) =>
  typeof inner === 'number' ? Math.fround(inner) : inner) as T;

/** Fields that the engine has a value for, and an old prefab may not name. */
const defaults: Json = { material: { metallic: 0.5, uvRotation: 0 } };

export function prefabEngine() {
  let objects = new Map<string, FakeObject>();
  const undone: Array<typeof objects> = [];
  const done: Array<typeof objects> = [];
  const refusal: { reason?: string | undefined } = {};
  const step = (change: () => void) => {
    done.push(structuredClone(objects));
    undone.length = 0;
    change();
  };
  const write = (id: string, parts: Json[]) => {
    const object = { ...objects.get(id) } as Json;
    for (const part of parts) {
      const [[name, value]] = Object.entries(part);
      object[name] = f32(value && typeof value === 'object' ? { ...(defaults[name] as Json | undefined), ...value } : value);
      if (name === 'physics' || name === 'particle') object[`${name}Enabled`] = value !== null;
    }
    objects.set(id, object);
  };
  const dispatchCommand = vi.fn((command: string, payload: unknown) => {
    if (command === 'get_post_processing') offerEngineAnswer('QUERY_POST_PROCESSING', {});
    if (command === 'get_object_state') {
      const { entityId, requestId } = payload as { entityId: string; requestId: string };
      const found = objects.get(entityId);
      queueMicrotask(() => { offerEngineAnswer('OBJECT_STATE', { ...structuredClone(found), entityId, requestId, found: !!found }); });
    }
    if (command === 'write_prefab_objects') {
      if (refusal.reason) return { success: false, error: refusal.reason };
      step(() => {
        for (const { entityId, entityType, parentId, parts } of (payload as { objects: Write[] }).objects) {
          if (entityType) objects.set(entityId, { entityType: entityType as ObjectState['entityType'] & string, parentId, material: f32(defaults.material) as ObjectState['material'] });
          if (objects.has(entityId)) write(entityId, parts);
        }
      });
    }
    return { success: true };
  });
  return {
    editor: { store: { engineMode: 'edit' }, dispatchCommand } satisfies PrefabEditor as PrefabEditor,
    dispatchCommand,
    refusal,
    all: () => [...objects.values()],
    get: (id: string) => objects.get(id),
    writes: () => dispatchCommand.mock.calls.filter(([command]) => command === 'write_prefab_objects').map(([, payload]) => payload as { label: string; objects: Write[] }),
    /** What a person changes in the inspector or the scene. */
    edit: (id: string, part: Json) => { step(() => { write(id, [part]); }); },
    remove: (id: string) => { step(() => { objects.delete(id); }); },
    undo: () => { undone.push(objects); objects = done.pop()!; },
    redo: () => { done.push(objects); objects = undone.pop()!; },
  };
}
