import { askEngine, isTabHidden } from './engineAnswers';
import { newRequestId } from './requestId';
import { getPerformanceContextEpoch } from './performanceContextEpoch';
import type { EditorState } from '@/stores/editorStore';

type Context = Pick<EditorState, 'projectId' | 'projectRevision' | 'sceneOperationRevision' | 'sceneLoadCount' | 'activeSceneId'>;

export function performanceContextKey(state: Context): string {
  return JSON.stringify([state.projectId, state.projectRevision, state.sceneOperationRevision, state.sceneLoadCount, state.activeSceneId, getPerformanceContextEpoch()]);
}

export interface EnginePerformanceSnapshot {
  fps: number;
  frameTimeMs: number;
  entityCount: number;
  triangleCount: number;
  drawCallEstimate: number;
  wasmHeapBytes: number;
  meshMemoryBytes: number;
}

export type PerformanceAnswer = { ok: true; snapshot: EnginePerformanceSnapshot } | { ok: false; error: string };
type Dispatch = (command: string, payload: unknown) => { success?: boolean } | void;

const FAILURE = 'The engine did not send its numbers. The tab must be visible and the engine running.';
const METRICS_FIELDS = ['fps', 'frameTimeMs', 'entityCount', 'triangleCount', 'drawCallEstimate', 'wasmHeapBytes', 'meshMemoryBytes'] as const;

/** Request an exact, correlated response; unsolicited or late events cannot satisfy it. */
export async function requestPerformanceStats(dispatch: Dispatch, currentContext: () => Context): Promise<PerformanceAnswer> {
  if (isTabHidden()) return { ok: false, error: FAILURE };
  const context = performanceContextKey(currentContext());
  const requestId = newRequestId();
  const answer = await askEngine<PerformanceAnswer>(
    () => dispatch('get_performance_stats', { requestId })?.success !== false,
    (type, value) => {
      if (type !== 'PERFORMANCE_STATS' || typeof value !== 'object' || value === null) return undefined;
      const data = value as Record<string, unknown>;
      if (data.requestId !== requestId) return undefined;
      if (data.metricsAvailable !== true) return { ok: false, error: 'Performance counts are unavailable; wait until the engine has measured the scene.' };
      if (!METRICS_FIELDS.every((field) => typeof data[field] === 'number' && Number.isFinite(data[field]) && Number(data[field]) >= 0)) {
        return { ok: false, error: 'The engine sent an invalid performance measurement.' };
      }
      const snapshot = Object.fromEntries(METRICS_FIELDS.map((field) => [field, data[field]])) as unknown as EnginePerformanceSnapshot;
      return { ok: true, snapshot };
    },
    'stop',
  );
  if (performanceContextKey(currentContext()) !== context) {
    return { ok: false, error: 'The scene or project changed before the performance answer arrived.' };
  }
  return answer ?? { ok: false, error: FAILURE };
}
