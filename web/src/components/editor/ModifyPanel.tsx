'use client';

import { useState, useCallback, useId } from 'react';
import { Wand2, ChevronDown, ChevronUp, AlertCircle, CheckCircle, Loader2 } from 'lucide-react';
import { useEditorStore, getCommandDispatcher } from '@/stores/editorStore';
import { readObject } from '@/lib/engine/objectState';
import { buildSceneContext, type SceneContextStore } from '@/lib/ai/sceneContext';
import {
  deletedBy,
  describeStep,
  idsInScope,
  isKnownStep,
  nameInPlan,
  planModification,
  executeModificationPlan,
  stepsBeyond,
  type ModificationPlan,
  type ModificationStep,
  type ModificationScope,
  type StepExecutionResult,
} from '@/lib/ai/gameModifier';

/** How many objects the engine is asked about for one plan. */
const MAX_OBJECTS_READ = 300;

const inScene = (id: string) => Object.hasOwn(useEditorStore.getState().sceneGraph.nodes, id);

type PanelState = 'idle' | 'planning' | 'planned' | 'executing' | 'done' | 'error';

export function ModifyPanel() {
  const descriptionId = useId();
  const [description, setDescription] = useState('');
  const [scope, setScope] = useState<ModificationScope>('scene');
  const [plan, setPlan] = useState<ModificationPlan | null>(null);
  const [panelState, setPanelState] = useState<PanelState>('idle');
  const [error, setError] = useState<string | null>(null);
  // The objects that the plan may change; undefined for the whole scene.
  const [planIds, setPlanIds] = useState<readonly string[] | undefined>(undefined);
  const [results, setResults] = useState<StepExecutionResult[]>([]);
  const [showSteps, setShowSteps] = useState(false);

  // Select primitive values from the store, not functions
  const sceneGraph = useEditorStore((s) => s.sceneGraph);
  const selectedIds = useEditorStore((s) => s.selectedIds);
  const ambientLight = useEditorStore((s) => s.ambientLight);
  const environment = useEditorStore((s) => s.environment);
  const engineMode = useEditorStore((s) => s.engineMode);

  const handlePlan = useCallback(async () => {
    if (!description.trim()) return;

    setPanelState('planning');
    setError(null);
    setPlan(null);
    setResults([]);

    try {
      const storeSnapshot: SceneContextStore = {
        sceneGraph,
        selectedIds,
        ambientLight,
        environment,
        engineMode,
      };
      const sceneContext = buildSceneContext(storeSnapshot);
      const request = { description: description.trim(), scope };
      const onlyIds = idsInScope(request, sceneContext);
      const asked = (onlyIds ?? sceneContext.entities.map(({ id }) => id)).slice(0, MAX_OBJECTS_READ);
      const dispatch = getCommandDispatcher();
      // Without an answer, as in a hidden tab, the model gets the list without values.
      const answers = dispatch ? await Promise.all(asked.map((id) => readObject(dispatch, id))) : [];
      const objects = new Map(answers.flatMap((answer) => (answer ? [[answer.entityId, answer] as const] : [])));
      const newPlan = await planModification(request, sceneContext, { objects, components: useEditorStore.getState().allGameComponents });
      setPlan(newPlan);
      setPlanIds(onlyIds);
      setPanelState('planned');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The changes could not be planned. Try again.');
      setPanelState('error');
    }
  }, [description, scope, sceneGraph, selectedIds, ambientLight, environment, engineMode]);

  const handleApply = useCallback(async () => {
    if (!plan) return;

    const dispatch = getCommandDispatcher();
    if (!dispatch) {
      setError('The editor is still starting. Try again in a moment.');
      setPanelState('error');
      return;
    }

    setPanelState('executing');
    try {
      const { executeToolCall } = await import('@/lib/chat/executor');
      setResults(await executeModificationPlan(plan, (tool, args) => executeToolCall(tool, args, useEditorStore.getState()), inScene, planIds));
      setPanelState('done');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The changes could not be made. Try again.');
      setPanelState('error');
    }
  }, [plan, planIds]);

  // Keeps what was typed: after a failed request it is still what the person wants.
  const handleRetry = useCallback(() => {
    setPlan(null);
    setPanelState('idle');
    setError(null);
    setResults([]);
  }, []);

  const handleReset = useCallback(() => {
    setDescription('');
    setPlan(null);
    setPanelState('idle');
    setError(null);
    setResults([]);
    setShowSteps(false);
  }, []);

  const successCount = results.filter((r) => r.success).length;
  const failCount = results.filter((r) => !r.success).length;
  const nameOf = (id: string) => (Object.hasOwn(sceneGraph.nodes, id) ? sceneGraph.nodes[id].name : undefined);
  const describe = (step: ModificationStep) => describeStep(step, nameOf, plan ?? undefined);
  const beyond = plan ? stepsBeyond(plan, planIds, inScene) : [];
  const deleting = plan?.steps.filter((step) => !beyond.includes(step)) ?? [];
  const deleted = deleting.flatMap(deletedBy);
  const deletedNames = deleting.flatMap((step) => deletedBy(step).map((id) => nameInPlan(id, step, nameOf, plan ?? undefined)));
  const deletesMore = deleted.some((id) => Object.hasOwn(sceneGraph.nodes, id) && sceneGraph.nodes[id].children.length > 0);
  const taken = plan?.steps.filter((step) => step.command === 'remove_game_component' && !beyond.includes(step)) ?? [];
  const unknown = plan?.steps.filter((step) => !isKnownStep(step)) ?? [];

  return (
    <div className="flex flex-col gap-3 p-3">
      <h3 className="text-xs font-semibold uppercase text-zinc-400">
        <Wand2 size={12} className="mr-1 inline-block" />
        Modify Game
      </h3>

      {/* Description input */}
      <div>
        <label htmlFor={descriptionId} className="mb-1 block text-xs text-zinc-400">
          What would you like to change?
        </label>
        <textarea
          id={descriptionId}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="e.g. make the enemies faster, change the background to a sunset, add more lights..."
          className="w-full resize-none rounded border border-zinc-700 bg-zinc-800 px-2 py-1.5 text-xs text-zinc-200 placeholder-zinc-600 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          rows={3}
          // The server takes 4,000 characters in one message.
          maxLength={3000}
          disabled={panelState === 'planning' || panelState === 'executing'}
        />
      </div>

      {/* Scope toggle */}
      <div className="flex items-center gap-2">
        <span className="text-xs text-zinc-400">Scope:</span>
        <div className="flex rounded border border-zinc-700">
          <button
            onClick={() => setScope('selected')}
            className={`px-2 py-0.5 text-xs transition-colors ${
              scope === 'selected'
                ? 'bg-zinc-700 text-white'
                : 'text-zinc-400 hover:text-zinc-300'
            }`}
            title="Change only the selected objects"
            aria-pressed={scope === 'selected'}
          >
            Selected
          </button>
          <button
            onClick={() => setScope('scene')}
            className={`px-2 py-0.5 text-xs transition-colors ${
              scope === 'scene'
                ? 'bg-zinc-700 text-white'
                : 'text-zinc-400 hover:text-zinc-300'
            }`}
            title="Change any object in the scene"
            aria-pressed={scope === 'scene'}
          >
            Entire Scene
          </button>
        </div>
      </div>

      {/* Plan button */}
      {(panelState === 'idle' || panelState === 'error') && (
        <button
          onClick={handlePlan}
          disabled={!description.trim()}
          className="rounded bg-blue-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
        >
          Plan Changes
        </button>
      )}

      {/* Loading state */}
      {panelState === 'planning' && (
        <div className="flex items-center gap-2 text-xs text-zinc-400">
          <Loader2 size={14} className="animate-spin" />
          Planning the changes...
        </div>
      )}

      {/* Error state */}
      {error && (
        <div className="flex items-start gap-2 rounded border border-red-800/50 bg-red-900/20 p-2 text-xs text-red-300">
          <AlertCircle size={14} className="mt-0.5 shrink-0" />
          <div>
            <p>{error}</p>
            <button
              onClick={handleRetry}
              className="mt-1 text-red-400 underline hover:text-red-300"
            >
              Try again
            </button>
          </div>
        </div>
      )}

      {/* Plan preview */}
      {plan && (panelState === 'planned' || panelState === 'executing' || panelState === 'done') && (
        <div className="rounded border border-zinc-700 bg-zinc-800/50 p-2">
          <div className="mb-2 text-xs text-zinc-300">{plan.summary}</div>
          <div className="mb-2 flex items-center gap-3 text-xs text-zinc-400">
            <span>{plan.steps.length} step{plan.steps.length !== 1 ? 's' : ''}</span>
            <span>{plan.affectedEntities.length} object{plan.affectedEntities.length !== 1 ? 's' : ''}</span>
            <span>The AI is {Math.round(plan.confidence * 100)}% sure</span>
          </div>

          {/* Expandable steps */}
          <button
            onClick={() => setShowSteps(!showSteps)}
            className="flex items-center gap-1 text-xs text-zinc-400 hover:text-zinc-300"
            aria-expanded={showSteps}
          >
            {showSteps ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            {showSteps ? 'Hide' : 'Show'} steps
          </button>

          {showSteps && (
            <div className="mt-2 space-y-1">
              {plan.steps.map((step, i) => {
                const result = results[i];
                return (
                  <div
                    key={`step-${step.command}-${step.entityId ?? 'global'}-${i}`}
                    className="flex items-start gap-2 rounded bg-zinc-900/50 p-1.5 text-xs"
                  >
                    {result ? (
                      result.success ? (
                        <CheckCircle size={12} className="mt-0.5 shrink-0 text-green-500" />
                      ) : (
                        <AlertCircle size={12} className="mt-0.5 shrink-0 text-red-500" />
                      )
                    ) : (
                      <span className="mt-0.5 inline-block h-3 w-3 shrink-0 rounded-full border border-zinc-600" />
                    )}
                    <div className="min-w-0 flex-1">
                      <span className="text-zinc-300">{describe(step)}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Before Apply, also with the steps closed: what cannot be seen in the summary. */}
          {panelState === 'planned' && deleted.length > 0 && (
            <p className="mt-2 text-xs text-amber-300">
              Deletes {deletedNames.join(', ')}{deletesMore ? ', and everything inside' : ''}.
            </p>
          )}
          {panelState === 'planned' && taken.length > 0 && (
            <p className="mt-2 text-xs text-amber-300">{taken.map(describe).join('. ')}.</p>
          )}
          {panelState === 'planned' && unknown.length > 0 && (
            <p className="mt-2 text-xs text-amber-300">
              {unknown.length === 1 ? 'One change cannot' : `${unknown.length} changes cannot`} be made here: {unknown.map((step) => step.component).join(', ')}.
            </p>
          )}

          {panelState === 'planned' && beyond.length > 0 && (
            <p className="mt-2 text-xs text-amber-300">
              Will not be made, because {beyond.length === 1 ? 'it goes' : 'they go'} beyond the selected objects: {beyond.map(describe).join(', ')}.
            </p>
          )}

          {/* Apply / Done buttons */}
          {panelState === 'planned' && (
            <div className="mt-2 flex gap-2">
              <button
                onClick={handleApply}
                className="rounded bg-green-600 px-3 py-1 text-xs font-medium text-white transition-colors hover:bg-green-500"
              >
                Apply Changes
              </button>
              <button
                onClick={handleReset}
                className="rounded border border-zinc-700 px-3 py-1 text-xs text-zinc-400 transition-colors hover:text-zinc-200"
              >
                Cancel
              </button>
            </div>
          )}

          {panelState === 'executing' && (
            <div className="mt-2 flex items-center gap-2 text-xs text-zinc-400">
              <Loader2 size={14} className="animate-spin" />
              Making the changes...
            </div>
          )}

          {panelState === 'done' && (
            <div className="mt-2">
              <div className="mb-1 text-xs text-zinc-400">
                {successCount > 0 && (
                  <span className="text-green-400">{successCount} succeeded</span>
                )}
                {failCount > 0 && (
                  <span className="ml-2 text-red-400">{failCount} failed</span>
                )}
              </div>
              {results.some((r) => r.error ?? r.note) && (
                <ul role="alert" className="mb-2 space-y-1 text-xs">
                  {results.map((r, i) => (r.error ?? r.note) && (
                    <li key={i} className={r.success ? 'text-amber-300' : 'text-red-400'}>
                      {describe(r.step)}: {r.error ?? r.note}
                    </li>
                  ))}
                </ul>
              )}
              {successCount > 1 && (
                <p className="mb-2 text-xs text-zinc-400">Undo takes back one change at a time.</p>
              )}
              <button
                onClick={handleReset}
                className="rounded border border-zinc-700 px-3 py-1 text-xs text-zinc-400 transition-colors hover:text-zinc-200"
              >
                Change something else
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
