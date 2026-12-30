/**
 * The game brief for the assistant (idea.FR-1.OP-01, #10182): the same store actions as the
 * Game Brief panel. The values are not checked here but by the store, so that a wrong one gives
 * the same issue in both. A part that the creator locked is refused there as well (#10183).
 */
import { z } from 'zod';
import { emptyBrief, type BriefFields, type BriefList } from '@/lib/game-creation/briefOps';
import { useBriefStore, type BriefEditResult } from '@/lib/game-creation/briefStore';
import { estimateBrief } from '@/lib/game-creation/estimateBrief';
import { validateCompletionMode } from '@/lib/playMode/completionMode';
import { useUserStore } from '@/stores/userStore';
import type { ExecutionResult, ToolHandler } from './types';
import { parseArgs } from './types';

/** For the store to check. */
const zValue = z.unknown().optional();
const zId = z.string().min(1);

const store = () => useBriefStore.getState();

function answer({ ok, issues }: BriefEditResult, done: object = {}): ExecutionResult {
  if (ok) return { success: true, result: { ...done, issues } };
  const error = issues.map(({ path, message, code }) => `${path.join('.') || 'brief'}: ${message} (${code})`).join('; ');
  return { success: false, result: { issues }, error };
}

/** Changes the item `id`, or adds one: `blank` with what was given. */
function upsert(list: BriefList, id: string | undefined, item: object, blank: object): ExecutionResult {
  if (id !== undefined) return answer(store().ai.updateItem(list, id, item), { id });
  const result = store().ai.addItem(list, { ...blank, ...item });
  const { brief } = store();
  const items = typeof list === 'string' ? brief?.[list] : brief?.scenes.find((scene) => scene.id === list.sceneId)?.entities;
  return answer(result, { id: items?.at(-1)?.id });
}

const remove = (list: BriefList, id: string) => answer(store().ai.removeItem(list, id));

export const briefHandlers: Record<string, ToolHandler> = {
  brief_get: async (args) => {
    const p = parseArgs(z.object({ part: z.enum(['systems', 'scenes', 'assetManifest']).optional(), sceneId: zId.optional() }), args);
    if (p.error) return p.error;
    const { part, sceneId } = p.data;
    store().recheck();
    const { brief, issues, unreadable } = store();
    if (unreadable !== null) return { success: false, error: 'The stored game brief could not be read. The creator decides about it in the Game Brief panel.' };
    if (!brief) return { success: true, result: { brief, message: 'This project has no game brief. brief_create starts one.' } };
    if (sceneId !== undefined) {
      const scene = brief.scenes.find(({ id }) => id === sceneId);
      return scene ? { success: true, result: { scene } } : { success: false, error: `Scene not found in the game brief: ${sceneId}` };
    }
    if (part === 'scenes') return { success: true, result: { scenes: brief.scenes.map((scene) => ({ ...scene, entities: scene.entities.length })) } };
    // The issues come first: the assistant gets only the start of a long answer (`MAX_TOOL_RESULT_CHARS`).
    return { success: true, result: part ? { [part]: brief[part] } : { issues, brief } };
  },

  brief_estimate: async () => {
    const { brief } = store();
    if (!brief) return { success: false, error: 'This project has no game brief to estimate.' };
    const { tier, tokenBalance } = useUserStore.getState();
    return { success: true, result: estimateBrief(brief, tier, tokenBalance?.total ?? 0) };
  },

  brief_create: async (args) => {
    const p = parseArgs(z.object({ title: zValue, description: zValue, projectType: zValue }), args);
    if (p.error) return p.error;
    if (store().brief) return { success: false, error: 'This project has a game brief already. Read it with brief_get and change its parts.' };
    const result = store().ai.createBrief({ ...(emptyBrief() as object), ...p.data });
    return answer(result, { brief: store().brief });
  },

  brief_delete: async () => {
    if (!store().brief) return { success: false, error: 'This project has no game brief.' };
    return answer(store().ai.deleteBrief(), { message: 'Deleted the game brief. Undo in the Game Brief panel brings it back.' });
  },

  brief_set_fields: async (args) => {
    const p = parseArgs(z.object({
      title: zValue, description: zValue, projectType: zValue, styleDirective: zValue, completionMode: zValue,
      feelDirective: z.object({ mood: zValue, pacing: zValue, weight: zValue, oneLiner: zValue, referenceGames: zValue }).optional(),
    }), args);
    if (p.error) return p.error;
    const { feelDirective, ...fields } = p.data;
    if ('completionMode' in fields) {
      const mode = validateCompletionMode(fields.completionMode);
      if (!mode.ok) return { success: false, error: mode.error };
    }
    const feel = feelDirective && { feelDirective: { ...store().brief?.feelDirective, ...feelDirective } };
    return answer(store().ai.setFields({ ...fields, ...feel } as BriefFields));
  },

  brief_upsert_system: async (args) => {
    const p = parseArgs(z.object({ id: zId.optional(), category: zValue, type: zValue, config: zValue, priority: zValue, dependsOn: zValue }), args);
    if (p.error) return p.error;
    const { id, ...item } = p.data;
    return upsert('systems', id, item, { config: {}, priority: 'core' });
  },

  brief_remove_system: async (args) => {
    const p = parseArgs(z.object({ id: zId }), args);
    return p.error ?? remove('systems', p.data.id);
  },

  brief_upsert_scene: async (args) => {
    const p = parseArgs(z.object({
      id: zId.optional(), name: zValue, purpose: zValue, systems: zValue,
      transitions: z.array(z.object({ to: zValue, trigger: zValue })).optional(),
    }), args);
    if (p.error) return p.error;
    const { id, ...item } = p.data;
    return upsert('scenes', id, item, { purpose: '', systems: [], entities: [], transitions: [] });
  },

  brief_remove_scene: async (args) => {
    const p = parseArgs(z.object({ id: zId }), args);
    return p.error ?? remove('scenes', p.data.id);
  },

  brief_upsert_entity: async (args) => {
    const p = parseArgs(z.object({ sceneId: zId, id: zId.optional(), name: zValue, role: zValue, systems: zValue, appearance: zValue, behavior: zValue }), args);
    if (p.error) return p.error;
    const { sceneId, id, ...item } = p.data;
    if (item.behavior === null) item.behavior = undefined;
    return upsert({ sceneId }, id, item, { systems: [], appearance: '' });
  },

  brief_remove_entity: async (args) => {
    const p = parseArgs(z.object({ sceneId: zId, id: zId }), args);
    return p.error ?? remove({ sceneId: p.data.sceneId }, p.data.id);
  },

  brief_upsert_asset: async (args) => {
    const p = parseArgs(z.object({
      id: zId.optional(), type: zValue, description: zValue, entityRef: zValue, styleDirective: zValue, priority: zValue, fallback: zValue,
    }), args);
    if (p.error) return p.error;
    const { id, ...item } = p.data;
    if (item.entityRef === null) item.entityRef = undefined;
    return upsert('assetManifest', id, item, { styleDirective: '', priority: 'nice-to-have' });
  },

  brief_remove_asset: async (args) => {
    const p = parseArgs(z.object({ id: zId }), args);
    return p.error ?? remove('assetManifest', p.data.id);
  },

  brief_set_constraints: async (args) => {
    const p = parseArgs(z.object({ index: z.number().int().min(0), expected: z.string().optional(), text: z.string().optional() }), args);
    if (p.error) return p.error;
    return answer(store().ai.setConstraint(p.data.index, p.data.expected, p.data.text));
  },

  brief_set_budgets: async (args) => {
    const p = parseArgs(z.object({ tokenCeiling: zValue, maxSystems: zValue, maxScenes: zValue, maxEntities: zValue, maxAssets: zValue }), args);
    if (p.error) return p.error;
    // null takes a limit away.
    return answer(store().ai.setBudgets(Object.fromEntries(Object.entries(p.data).map(([limit, value]) => [limit, value ?? undefined]))));
  },

  brief_resolve_decision: async (args) => {
    const p = parseArgs(z.object({ id: zId, option: z.string().optional() }), args);
    if (p.error) return p.error;
    const { id, option } = p.data;
    return answer(option === undefined ? store().ai.dismissDecision(id) : store().ai.resolveDecision(id, option));
  },
};
