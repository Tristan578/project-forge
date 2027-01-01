/**
 * Generation job tracking store.
 *
 * Manages AI asset generation jobs across all providers.
 * Jobs are persisted to the database via /api/jobs and
 * hydrated on page load so in-flight jobs survive refresh.
 */

import { create } from 'zustand';
import { toast } from 'sonner';
import { useEditorStore } from './editorStore';
import { isJobOfProject } from '@/lib/generation/jobProject';
import { useGenerationHistoryStore } from './generationHistoryStore';
import { trackEvent, AnalyticsEvent } from '@/lib/analytics/posthog';
import { trackAIAssetGenerated } from '@/lib/analytics/events';
import { captureException } from '@/lib/monitoring/sentry-client';
import { omitUndefinedValues } from '@/lib/utils/omitUndefined';

export type GenerationType = 'model' | 'texture' | 'sfx' | 'voice' | 'skybox' | 'music' | 'sprite' | 'sprite_sheet' | 'tileset' | 'pixel-art';
export type GenerationStatus = 'pending' | 'processing' | 'downloading' | 'completed' | 'failed';

export interface GenerationJob {
  id: string;               // UUID assigned client-side or from DB
  jobId: string;            // Provider job ID (from API route response)
  type: GenerationType;
  prompt: string;
  status: GenerationStatus;
  progress: number;          // 0-100
  provider: string;
  createdAt: number;         // Date.now() — stored once, not used in render
  resultUrl?: string | undefined;
  error?: string | undefined;
  entityId?: string | undefined;         // Target entity (for texture/audio attachment)
  usageId?: string | undefined;          // Token usage ID for refund on failure
  durable?: boolean | undefined;         // Server callback is the primary completion channel
  /**
   * Hydrated from the server already terminal (the durable callback finished
   * it while no tab was open) and the client-side import/refund side effects
   * have not run yet. useGenerationPolling's completion-sync effect consumes
   * this and clears it (#8892).
   */
  needsCompletionSync?: boolean;
  metadata?: Record<string, unknown> | undefined;  // Type-specific data
  dbId?: string | undefined;             // Database record ID (for syncing)
  projectId?: string | null | undefined;        // The project that was open when the job was started
  autoPlace?: boolean | undefined;       // Auto-import and attach to entity on completion
  targetEntityId?: string | undefined;   // Entity to attach result to (e.g. place model as child, assign texture)
  materialSlot?: string | undefined;     // Material texture slot for texture generation (e.g. 'base_color', 'normal_map')
}

interface GenerationState {
  jobs: Record<string, GenerationJob>;
  hydrated: boolean;
  /**
   * Whether the server's QStash callback path is configured, as reported by
   * GET /api/jobs. When true, durable jobs read their own DB row before the
   * provider status route (#8892). Never a secret — a boolean only.
   */
  durableCompletionEnabled: boolean;

  // Computed
  get activeJobCount(): number;

  // Actions
  addJob: (job: GenerationJob) => void;
  updateJob: (id: string, updates: Partial<GenerationJob>) => void;
  removeJob: (id: string) => void;
  clearCompleted: () => void;
  hydrateFromServer: () => Promise<void>;
  setDurableCompletionEnabled: (enabled: boolean) => void;
}

export const useGenerationStore = create<GenerationState>((set, get) => ({
  jobs: {},
  hydrated: false,
  durableCompletionEnabled: false,

  setDurableCompletionEnabled: (enabled) => set({ durableCompletionEnabled: enabled }),

  get activeJobCount() {
    const jobs = get().jobs;
    return Object.values(jobs).filter(
      (j) => j.status === 'pending' || j.status === 'processing' || j.status === 'downloading'
    ).length;
  },

  addJob: (job) => {
    const projectId = job.projectId === undefined ? useEditorStore.getState().projectId ?? null : job.projectId;
    set((state) => ({
      jobs: { ...state.jobs, [job.id]: { ...job, projectId } },
    }));
    trackEvent(AnalyticsEvent.AI_GENERATION_STARTED, { type: job.type, provider: job.provider });
    trackAIAssetGenerated(job.type, job.provider);

    // Persist to database (fire-and-forget).
    // autoPlace/targetEntityId/materialSlot/projectId are stored in the parameters JSONB
    // column so they survive page refresh and are restored in hydrateFromServer.
    const parameters: Record<string, unknown> = {};
    // The authenticated row may be visible in the list before this POST's
    // acknowledgement arrives. Carry its initiating local identity with it.
    parameters['clientSubmissionId'] = job.id;
    if (job.autoPlace !== undefined) parameters['autoPlace'] = job.autoPlace;
    if (job.targetEntityId !== undefined) parameters['targetEntityId'] = job.targetEntityId;
    if (job.materialSlot !== undefined) parameters['materialSlot'] = job.materialSlot;
    if (projectId !== undefined) parameters['projectId'] = projectId;
    if (job.durable !== undefined) parameters['durable'] = job.durable;
    if (job.metadata !== undefined) parameters['metadata'] = job.metadata;

    fetch('/api/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        providerJobId: job.jobId,
        provider: job.provider,
        type: job.type,
        prompt: job.prompt,
        tokenCost: 0,
        tokenUsageId: job.usageId,
        entityId: job.entityId,
        resultUrl: job.resultUrl,
        parameters,
      }),
    })
      .then((res) => {
        if (!res.ok) {
          throw new Error(`POST /api/jobs failed: ${res.status} ${res.statusText}`);
        }
        return res.json();
      })
      .then((data: { job?: { id?: string } }) => {
        if (data.job?.id) {
          // Store the DB id for future syncs
          set((state) => {
            const existing = state.jobs[job.id];
            if (!existing) return state;
            return {
              jobs: { ...state.jobs, [job.id]: { ...existing, dbId: data.job!.id } },
            };
          });
          // Inline import can finish before the POST establishes the DB id.
          // Replay the latest state so the persisted job cannot remain pending.
          const latest = get().jobs[job.id];
          if (latest && latest.needsCompletionSync !== true && (latest.status !== job.status || latest.progress !== job.progress || latest.resultUrl !== job.resultUrl || latest.error !== job.error)) get().updateJob(job.id, {
            status: latest.status, progress: latest.progress,
            resultUrl: latest.resultUrl, error: latest.error,
          });
        }
      })
      .catch((err: unknown) => {
        captureException(err, { context: 'generationStore.addJob', jobId: job.id });
      });
  },

  updateJob: (id, updates) =>
    set((state) => {
      const existing = state.jobs[id];
      if (!existing) return state;
      // The optional fields of GenerationJob admit `undefined` (#10230: the
      // job-construction sites forward maybe-undefined provider data), so a
      // patch can carry an explicit `undefined` key. Strip those keys before
      // the spread: on a bare `{ ...existing, ...updates }` the key would
      // erase a real value (`dbId`, `usageId`, `resultUrl`), and no caller
      // clears a job field this way. The completion replay in `addJob`
      // re-sends the job's own current `resultUrl` / `error`, so dropping an
      // undefined one there leaves the stored value exactly as it was. The
      // PATCH below still reads `updates`; JSON drops undefined values anyway.
      const updated = { ...existing, ...omitUndefinedValues(updates) };

      // Track completion
      if (updated.status === 'completed' && existing.status !== 'completed') {
        trackEvent(AnalyticsEvent.AI_GENERATION_COMPLETED, { type: updated.type, provider: updated.provider });
      }

      // Auto-save completed jobs with results to generation history
      if (updated.status === 'completed' && updated.resultUrl) {
        useGenerationHistoryStore.getState().addEntry({
          id: updated.id,
          type: updated.type,
          prompt: updated.prompt,
          provider: updated.provider,
          resultUrl: updated.resultUrl,
          createdAt: updated.createdAt,
          metadata: updated.metadata,
        });
      }

      // Sync status to database (fire-and-forget)
      const dbId = updated.dbId;
      if (dbId && (updates.status || updates.progress !== undefined)) {
        fetch(`/api/jobs/${dbId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            status: updates.status,
            progress: updates.progress,
            resultUrl: updates.resultUrl,
            errorMessage: updates.error,
            // Only ever latch `imported` on; never send `false`. This PATCH is
            // unawaited and races other writers for the same row (the durable
            // completion sync's { imported: true }), so a `false` from an
            // intermediate 'downloading' or a 'failed' update could land last
            // and resurface a settled job on every reload (#8892). The route
            // also ignores `false`; omitting it here keeps the intent explicit.
            ...(updates.status === 'completed' && { imported: true }),
          }),
        })
          .then((res) => {
            if (!res.ok) {
              throw new Error(`PATCH /api/jobs/${dbId} failed: ${res.status} ${res.statusText}`);
            }
          })
          .catch((err: unknown) => {
            captureException(err, { context: 'generationStore.updateJob', dbId });
          });
      }

      return {
        jobs: { ...state.jobs, [id]: updated },
      };
    }),

  removeJob: (id) =>
    set((state) => {
      const newJobs = { ...state.jobs };
      delete newJobs[id];
      return { jobs: newJobs };
    }),

  clearCompleted: () =>
    set((state) => {
      const newJobs: Record<string, GenerationJob> = {};
      for (const [id, job] of Object.entries(state.jobs)) {
        if (!isJobOfProject(job, useEditorStore.getState().projectId) || job.needsCompletionSync === true || (job.status !== 'completed' && job.status !== 'failed')) {
          newJobs[id] = job;
        }
      }
      return { jobs: newJobs };
    }),

  hydrateFromServer: async () => {
    try {
      const res = await fetch('/api/jobs?status=active');
      if (!res.ok) return;
      const data = await res.json();
      const serverJobs = data.jobs ?? [];

      if (serverJobs.length === 0) {
        set({ hydrated: true, durableCompletionEnabled: data.durableCompletionEnabled === true });
        return;
      }

      const hydratedJobs: Record<string, GenerationJob> = {};
      const submissionIds = new Map<string, string>();
      let artifactRecoveryFailed = false;
      for (const sj of serverJobs) {
        const localId = `hydrated_${sj.id}`;
        // Restore persisted placement fields from the parameters JSONB column
        const params =
          sj.parameters && typeof sj.parameters === 'object'
            ? (sj.parameters as Record<string, unknown>)
            : {};
        if (typeof params['clientSubmissionId'] === 'string') submissionIds.set(localId, params['clientSubmissionId']);
        let resultUrl = typeof sj.resultUrl === 'string' ? sj.resultUrl : undefined;
        if (sj.hasInlineResult === true) {
          try {
            const artifactResponse = await fetch(`/api/jobs/${encodeURIComponent(sj.id)}`);
            if (!artifactResponse.ok) throw new Error('Failed to restore saved sprite result');
            const artifact = await artifactResponse.json();
            if (typeof artifact.resultUrl !== 'string') throw new Error('Saved sprite result is missing');
            resultUrl = artifact.resultUrl;
          } catch (error) {
            // Keep this row in the database for recovery on the next reload.
            // Its opaque id cannot be polled; unrelated jobs must still resume.
            captureException(error, { context: 'generationStore.restoreArtifact', dbId: sj.id });
            artifactRecoveryFailed = true;
            continue;
          }
        }
        // A terminal row in the ACTIVE list is one the durable callback
        // finished while no tab was open (the route only returns terminal
        // rows with imported = 0). Its import/refund still has to run here.
        const needsCompletionSync = sj.status === 'completed' || sj.status === 'failed';
        hydratedJobs[localId] = {
          id: localId,
          jobId: sj.providerJobId,
          type: sj.type,
          prompt: sj.prompt,
          // A reload interrupts import. Requeue synchronous active artifacts.
          // A completed-but-unimported durable row is hydrated as 'downloading'
          // — the state its completion sync is about to put it in — so the
          // status indicator shows it finishing from the first render instead
          // of flipping completed -> downloading moments after load (#8892).
          // Only the completion-sync effect settles it: the polling effect
          // picks up pending/processing only, so it never reaches the provider
          // status route. A failed row stays 'failed' — no spinner at all.
          status: sj.providerJobId.startsWith('dalle3-sync:') && resultUrl
            ? 'pending'
            : needsCompletionSync && sj.status === 'completed'
              ? 'downloading'
              : sj.status,
          progress: sj.progress,
          provider: sj.provider,
          createdAt: new Date(sj.createdAt).getTime(),
          entityId: sj.entityId ?? undefined,
          resultUrl,
          metadata: params['metadata'] && typeof params['metadata'] === 'object'
            ? params['metadata'] as Record<string, unknown> : undefined,
          usageId: sj.tokenUsageId ?? undefined,
          dbId: sj.id,
          autoPlace: typeof params['autoPlace'] === 'boolean' ? params['autoPlace'] : undefined,
          targetEntityId:
            typeof params['targetEntityId'] === 'string' ? params['targetEntityId'] : undefined,
          materialSlot:
            typeof params['materialSlot'] === 'string' ? params['materialSlot'] : undefined,
          projectId: typeof params['projectId'] === 'string' || params['projectId'] === null ? params['projectId'] : undefined,
          durable: params['durable'] === true,
          ...(needsCompletionSync && { needsCompletionSync: true }),
        };
      }

      if (artifactRecoveryFailed) toast.warning('Some saved sprites could not be restored. Refresh to retry; other generation jobs have resumed.');
      set((state) => {
        const jobs = { ...state.jobs };
        const newlyHydrated: Record<string, GenerationJob> = {};
        // EditorLayout can remount with jobs still tracked in memory. A DB
        // row is one logical job, even when its local id isn't hydrated_<id>.
        // Preserve the initiating local owner when legacy row metadata is
        // absent; never create a second, unowned poller for that same row.
        const localByDbId = new Map<string, string>();
        for (const [id, job] of Object.entries(jobs)) {
          if (job.dbId) localByDbId.set(job.dbId, id);
        }
        for (const hydrated of Object.values(hydratedJobs)) {
          let existingId = hydrated.dbId ? localByDbId.get(hydrated.dbId) : undefined;
          if (existingId === undefined) {
            const submissionId = submissionIds.get(hydrated.id);
            const local = submissionId !== undefined && Object.hasOwn(jobs, submissionId) ? jobs[submissionId] : undefined;
            // Adopt only the initiating local submission before its DB ID is
            // established; never conflate two distinct known database rows or
            // guess identity from providerJobId alone.
            if (local && local.dbId === undefined && local.jobId === hydrated.jobId && local.provider === hydrated.provider
                && local.type === hydrated.type && local.projectId === hydrated.projectId) existingId = submissionId;
          }
          if (existingId === undefined) {
            newlyHydrated[hydrated.id] = hydrated;
            if (hydrated.dbId) localByDbId.set(hydrated.dbId, hydrated.id);
            continue;
          }
          const existing = jobs[existingId];
          // Duplicate entries in one list are already represented by the
          // first hydrated record, without pretending they are distinct.
          if (!existing) continue;
          const alreadyReflected = (existing.status === 'completed' || existing.status === 'failed')
            && existing.needsCompletionSync !== true;
          // Keep local identity and its known owner. If the DB already has a
          // terminal result and this record has not reflected it, hand it to
          // the existing record's completion sync instead of a provider poll.
          jobs[existingId] = {
            ...existing,
            dbId: existing.dbId ?? hydrated.dbId,
            projectId: existing.projectId === undefined ? hydrated.projectId : existing.projectId,
            ...(!alreadyReflected && hydrated.needsCompletionSync === true && {
              status: hydrated.status === 'failed' ? 'failed' : 'downloading',
              progress: hydrated.progress,
              needsCompletionSync: true,
            }),
          };
          if (hydrated.dbId) localByDbId.set(hydrated.dbId, existingId);
        }
        // Preserve the old ordering: hydrated history first, existing live jobs last.
        return { jobs: { ...newlyHydrated, ...jobs }, hydrated: true, durableCompletionEnabled: data.durableCompletionEnabled === true };
      });
    } catch (err) {
      // Network-level TypeError ("Failed to fetch") is expected in dev when
      // the API isn't reachable (missing DATABASE_URL, no Clerk keys, etc.).
      // Only report genuine server-side errors to Sentry.
      const isNetworkError =
        err instanceof TypeError && /failed to fetch/i.test(err.message);
      if (!isNetworkError) {
        captureException(err, { context: 'generationStore.hydrateFromServer' });
      }
      set({ hydrated: true });
    }
  },
}));
