/**
 * Polls generation job status. Durable jobs use server callbacks as the
 * primary completion channel and only perform sparse safety/focus reads;
 * legacy jobs retain the 3-second loop.
 * Auto-stops when job completes or fails.
 * Maximum poll duration: 5 minutes.
 *
 * On completion:
 * - Downloads result from URL
 * - Converts to base64
 * - Dispatches appropriate import command
 * - Updates generation store
 *
 * On failure:
 * - Triggers token refund via /api/generate/refund
 * - Updates generation store with error
 */

'use client';

import { useEffect, useRef } from 'react';
import { useGenerationStore, type GenerationJob } from '@/stores/generationStore';
import { useEditorStore } from '@/stores/editorStore';
import { useUserStore } from '@/stores/userStore';
import { useMusicArrangementStore } from '@/lib/music/arrangementStore';
import { isJobOfProject } from '@/lib/generation/jobProject';
import { isGraphOfOpenScene } from '@/lib/scenes/deletedEntities';
import { getStatusEndpoint } from '@/lib/generation/statusEndpoints';
import { postProcess, inferSfxCategory } from '@/lib/generate/postProcess';
import { analyzeModelQuality } from '@/lib/generate/modelQuality';
import { detectGridDimensions, sliceSheet, buildSpriteSheetData } from '@/lib/sprites/sheetImporter';
import { retryWithBackoff } from '@/lib/utils/retryWithBackoff';
import { enqueueFailedRefund, processFailedRefunds } from '@/lib/utils/refundQueue';
import { showPersistentError, showSuccess } from '@/lib/toast';
import { withRetryGuidance } from '@/lib/generate/retryGuidance';
import { JOB_NOT_FOUND_MESSAGE } from '@/lib/generate/jobNotFound';
import { ESTIMATED_TIMES } from '@/lib/generation/estimatedTimes';
import { replaceDataUrlType, sniffImageMimeType } from '@/lib/engine/textureFormatGuard';
import { defaultTextureSlot } from '@/lib/engine/textureSlot';

const POLL_INTERVAL_MS = 3000;
const DURABLE_POLL_INTERVAL_MS = 30_000;
const MAX_POLL_DURATION_MS = 5 * 60 * 1000;
/**
 * Fallback source length for an async-generated music clip when neither the
 * status route nor the post-process metadata reports one. Matches the music
 * dialog's default request duration so a length-less job still yields a
 * sensibly sized clip rather than a zero-length one.
 */
const DEFAULT_MUSIC_CLIP_SECONDS = 30;

interface StatusResponse {
  jobId: string;
  status: 'pending' | 'processing' | 'completed' | 'failed';
  progress: number;
  resultUrl?: string | undefined;
  maps?: Record<string, string> | undefined;
  error?: string | undefined;
  durationSeconds?: number | undefined;
}

/** A machine code such as `TIER_REQUIRED` or `SERVICE_DEGRADED`: never user-facing text. */
const MACHINE_CODE = /^[A-Z0-9]+(?:_[A-Z0-9]+)*$/;

/**
 * The user-facing sentence in a non-OK status-route body, or `null` when the
 * body carries none. Status routes put two shapes on the wire: most write the
 * sentence in `error` (`{ error: 'Could not read … Please try again.' }`,
 * the 402 key errors, the 429 rate limit), while the tier gate and the auth
 * layer put a CODE in `error` and the sentence in `message`
 * (`{ error: 'TIER_REQUIRED', message: 'This feature requires … plan' }`,
 * `SERVICE_DEGRADED`, `ACCOUNT_BANNED`). So `message` wins when it is a
 * non-empty string, `error` is the fallback, and a bare code is never
 * returned. Without the last rule, polling that gives up would leave a
 * persistent toast reading "TIER_REQUIRED".
 */
function statusErrorText(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null;
  const { message, error } = body as { message?: unknown; error?: unknown };
  for (const candidate of [message, error]) {
    if (typeof candidate === 'string' && candidate.trim() !== '' && !MACHINE_CODE.test(candidate)) {
      return candidate;
    }
  }
  return null;
}

/** The subset of GET /api/jobs/[id] the durable-completion path reads. */
interface DurableJobRow {
  status: string;
  resultUrl: string | null;
  resultMeta: unknown;
  errorMessage: string | null;
}

/** A named project must have its own accepted load confirmed by the engine. */
function canUseProjectScene(job: GenerationJob): boolean {
  const state = useEditorStore.getState();
  if (!isJobOfProject(job, state.projectId)) return false;
  // Historical ownerless jobs retain their explicitly documented legacy behavior.
  if (job.projectId === undefined) return true;
  if (!state.isEngineAttached() || state.sceneLoadError || !isGraphOfOpenScene()) return false;
  return job.projectId === null || state.confirmedGenerationProjectRevision === state.projectRevision;
}

type DurableSettlement = 'settled' | 'active' | 'deferred';
// Both the live durable fast path and the hydration sync can reach the same
// row, even across actual React hook unmount/remount. Share its settlement.
const durableSettlements = new Map<string, Promise<DurableSettlement>>();
interface ClaimReceipt { status: 'failed' | 'cancelled'; refunded: boolean }

export function useGenerationPolling() {
  const jobs = useGenerationStore((s) => s.jobs);
  const projectId = useEditorStore((s) => s.projectId);
  const projectReadyRevision = useEditorStore((s) => s.confirmedGenerationProjectRevision);
  const sceneLoadCount = useEditorStore((s) => s.sceneLoadCount);
  const openedSceneCount = useEditorStore((s) => s.openedSceneCount);
  const sceneLoadError = useEditorStore((s) => s.sceneLoadError);
  const engineAttachRevision = useEditorStore((s) => s.generationEngineAttachRevision);
  const updateJob = useGenerationStore((s) => s.updateJob);
  const timersRef = useRef<Record<string, NodeJS.Timeout>>({});
  const startedAtRef = useRef<Record<string, number>>({});
  const durablePollsRef = useRef<Record<string, () => void>>({});
  const inFlightPollsRef = useRef<Record<string, true>>({});
  /**
   * Jobs whose hydrated-terminal sync (#8892) is in flight. `handleCompletion`
   * mutates `jobs` mid-flight, which re-runs the `[jobs]` effect that started
   * the sync; this is what stops it starting a second one for the same job.
   */
  const syncingRef = useRef<Set<string>>(new Set());
  // An uncertain saved failure is recoverable, but must not turn an active
  // DB row into another hot provider loop in the same open scene. Reopen or
  // remount establishes a new recovery opportunity.
  const deferredFailureRef = useRef<Map<string, string>>(new Map());
  const recoveryRevision = () => {
    const scene = useEditorStore.getState();
    return `${scene.projectRevision}:${scene.sceneLoadCount}:${scene.openedSceneCount}`;
  };
  /**
   * The most recent message a status route sent with a non-OK response.
   *
   * #9736 replaced eight status routes' 500 bodies with sentences written for
   * the user, and every one of them was dead copy: this poller threw on
   * `!response.ok` BEFORE reading the body and swallowed the throw in a
   * console.error, so a persistently failing status route showed a stalled
   * progress bar for five minutes and then the bare "Generation timed out".
   * Keeping the last message here is what actually puts the route's sentence in
   * front of the person. Polling still CONTINUES on a non-OK read — a single
   * 500 is usually transient — so this only surfaces once the job gives up.
   * The one exception is a 404, which is the status route's ownership refusal
   * (#10262) and is handled as terminal at the read site, never through here.
   * A 503 from a FAILED ownership lookup is not an exception: it is transient
   * like a 500 and keeps polling through here.
   */
  const lastStatusErrorRef = useRef<Record<string, string>>({});

  // On mount: drain any refunds that failed in a previous session
  useEffect(() => {
    processFailedRefunds()
      .then(() => useUserStore.getState().fetchBalance())
      .catch((err) => {
        console.error('processFailedRefunds error:', err);
      });
  }, []);


  // Separate effect for unmount-only cleanup so that timer teardown does not
  // run on every jobs state change (which would desync the polling loop).
  useEffect(() => {
    return () => {
      for (const timer of Object.values(timersRef.current)) {
        clearInterval(timer);
      }
      timersRef.current = {};
      startedAtRef.current = {};
      durablePollsRef.current = {};
      inFlightPollsRef.current = {};
    };
  }, []);

  // Durable callbacks update the persisted job server-side. Refresh the client
  // view when the user returns, without maintaining a hot 3-second loop.
  useEffect(() => {
    const recheckDurableJobs = () => {
      for (const poll of Object.values(durablePollsRef.current)) poll();
    };
    const recheckVisibleDurableJobs = () => {
      if (document.visibilityState === 'visible') recheckDurableJobs();
    };

    window.addEventListener('focus', recheckDurableJobs);
    document.addEventListener('visibilitychange', recheckVisibleDurableJobs);
    return () => {
      window.removeEventListener('focus', recheckDurableJobs);
      document.removeEventListener('visibilitychange', recheckVisibleDurableJobs);
    };
  }, []);

  // Every teardown path must drop the job from ALL four ref maps, not just the
  // timer. The bookkeeping sweep in the [jobs] effect below iterates
  // `Object.keys(timersRef.current)`, so an id already removed from timersRef is
  // unreachable there — anything a teardown site forgets stays for the life of
  // the session. `startedAtRef` was the one being missed, and it is not merely a
  // leak: startPolling reads `startedAtRef.current[id] ?? Date.now()`, so a
  // re-queued job reusing an id inherits the previous run's clock and can trip
  // the five-minute cap on its very first poll, failing and refunding a job that
  // just started (#9603).
  function stopPolling(id: string) {
    clearInterval(timersRef.current[id]);
    delete timersRef.current[id];
    delete startedAtRef.current[id];
    delete durablePollsRef.current[id];
    // Keep an actual in-flight poll locked until its finally, including across project switches.
  }

  function startPolling(id: string, jobId: string, type: string, durable: boolean) {
    const poll = async () => {
      // Focus/visibility and the safety interval can fire together. Serialize
      // reads per job so two completed responses cannot import the same asset.
      const livePollCurrent = () => {
        const current = useGenerationStore.getState().jobs[id];
        return !!current && current.needsCompletionSync !== true
          && current.status !== 'completed' && current.status !== 'failed'
          && canUseProjectScene(current);
      };
      if (!livePollCurrent() || inFlightPollsRef.current[id]) return;
      inFlightPollsRef.current[id] = true;
      try {
      // Synchronous providers (the DALL-E sprite path, #9734) return the
      // finished image in the POST response body, which the dialog stores as
      // the job's `resultUrl`. Import it directly and skip the status
      // round-trip entirely: a base64 `data:` URL (post background-removal, up
      // to several MB) must never be threaded through the `?jobId=` query
      // string, where `+` decodes to a space and the request-line size limit is
      // exceeded. A normal pollable job carries no `resultUrl` until it
      // completes, so its presence on a still-`pending` job is the marker for
      // an inline synchronous result.
      const inlineJob = useGenerationStore.getState().jobs[id];
      if (inlineJob && inlineJob.status === 'pending' && inlineJob.resultUrl) {
        updateJob(id, { status: 'downloading', progress: 100 });
        await handleCompletion(id, type, {
          jobId,
          status: 'completed',
          progress: 100,
          resultUrl: inlineJob.resultUrl,
        });
        stopPolling(id);
        return;
      }

      const startedAt = startedAtRef.current[id] ?? Date.now();
      startedAtRef.current[id] = startedAt;
      // Keep the existing five-minute overall cap independent of focus events
      // or the selected safety interval.
      if (Date.now() - startedAt >= MAX_POLL_DURATION_MS) {
        // Prefer whatever the status route last told us. "Generation timed
        // out" is accurate but useless when the real story is "the status
        // route has been returning 500 for five minutes".
        //
        // The FALLBACK carries `RETRY_GUIDANCE`, because this is the common
        // case, not an edge one: `lastStatusErrorRef` is deleted on every
        // successful poll, so an ordinary slow provider that never reaches a
        // terminal state lands here with nothing but the bare sentence. That is
        // the exact defect `retryGuidance.ts` was written for — a message that
        // names the condition and gives someone whose five-minute generation
        // just ended in an indefinite red toast nothing to do about it. A
        // status route's own message already carries its guidance, so it is
        // passed through unchanged.
        if (!(await settleProviderFailure(id, type, jobId, lastStatusErrorRef.current[id] ?? withRetryGuidance('Generation timed out'), livePollCurrent))) return;
        delete lastStatusErrorRef.current[id];
        stopPolling(id);
        return;
      }

      // DURABLE COMPLETION, DB FIRST (#8892). When the QStash callback path is
      // configured, the job's own row is finalized server-side with no tab
      // open, so it is the authoritative source and the provider status route
      // is only the fallback. A transient failure here never blocks: the poll
      // falls through to the provider read below exactly as before.
      if (durable && useGenerationStore.getState().durableCompletionEnabled) {
        const durableJob = useGenerationStore.getState().jobs[id];
        if (durableJob?.dbId) {
          try {
            const dbRes = await fetch(`/api/jobs/${encodeURIComponent(durableJob.dbId)}`);
            if (!livePollCurrent()) return;
            if (dbRes.ok) {
              const dbJob = (await dbRes.json()) as DurableJobRow;
              if (!livePollCurrent()) return;
              const settlement = await settleFromDurableRow(id, type, jobId, dbJob);
              if (settlement !== 'active') {
                stopPolling(id);
                return;
              }
            }
          } catch (err) {
            console.error('DB job status check error:', err);
          }
        }
      }

      if (!livePollCurrent()) return;
      try {
        const endpoint = getStatusEndpoint(type);
        // Encode the jobId: the status route reads it via
        // `searchParams.get('jobId')`, which decodes `application/x-www-form-
        // urlencoded`, so a raw `+`/`&`/`#`/space in a provider id would be
        // corrupted or truncated. Provider prediction ids are url-safe today,
        // but encoding is the correct contract and defends any id shape (#9734).
        const response = await fetch(`${endpoint}?jobId=${encodeURIComponent(jobId)}`);
        if (!livePollCurrent()) return;

        if (!response.ok) {
          // Read the body BEFORE throwing. The route's message is written for
          // the user and is the only place that says what actually went wrong.
          const body: unknown = await response.json().catch(() => null);
          if (!livePollCurrent()) return;
          const message = statusErrorText(body);

          // A 404 is TERMINAL, not transient (#10262). The only 404 a status
          // route sends is its ownership refusal after a lookup that
          // SUCCEEDED: the polled job id is not bound to this account, and
          // nothing about polling again changes that. Two legitimate owners
          // hit it too — a job in flight when the ownership table shipped (no
          // binding row) and a job whose bind write failed — and before this
          // branch both were indistinguishable from a 500, so the poller
          // retried every 3 s for five minutes before refunding. Stop now,
          // refund now, and show the route's sentence. The fallback, for a
          // body with no readable sentence, is the SAME constant the routes
          // send, so both paths read alike.
          //
          // A lookup that FAILED is deliberately not a 404: the route answers
          // 503, which falls through to the transient path below and keeps
          // polling, so a DB blip never refunds a job the provider is still
          // finishing.
          if (response.status === 404) {
            if (!(await settleProviderFailure(id, type, jobId, message ?? JOB_NOT_FOUND_MESSAGE, livePollCurrent))) return;
            delete lastStatusErrorRef.current[id];
            stopPolling(id);
            return;
          }

          if (message) lastStatusErrorRef.current[id] = message;
          throw new Error(`Status check failed: ${response.status}`);
        }

        delete lastStatusErrorRef.current[id];
        const data: StatusResponse = await response.json();
        if (!livePollCurrent()) return;

        if (data.status === 'completed') {
          updateJob(id, { status: 'downloading', progress: 100 });

          // Download and import result
          await handleCompletion(id, type, data);

          // Stop polling
          stopPolling(id);
        } else if (data.status === 'failed') {
          // Same rule as the timeout fallback above: the provider reported a
          // terminal failure with no message of its own, so the bare sentence
          // gets the next step appended.
          // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- a blank job error is unset; falls back to a generated retry message
          if (!(await settleProviderFailure(id, type, jobId, data.error || withRetryGuidance('Generation failed'), livePollCurrent))) return;

          // Stop polling
          stopPolling(id);
        } else {
          // Update progress
          updateJob(id, {
            status: data.status,
            progress: data.progress,
          });
        }
      } catch (err) {
        console.error('Poll error:', err);
        // Continue polling unless we've maxed out
      }
      } finally {
        delete inFlightPollsRef.current[id];
      }
    };

    // Start timer
    timersRef.current[id] = setInterval(
      poll,
      durable ? DURABLE_POLL_INTERVAL_MS : POLL_INTERVAL_MS,
    );
    if (durable) durablePollsRef.current[id] = () => { void poll(); };

    // Immediate first poll
    void poll();
  }

  /** Authoritative persisted completion comes before a stale provider failure,
   * including when QStash has since been disabled. A failed DB read cannot
   * establish that a paid durable artifact is missing. Leave it recoverable. */
  async function settleSavedRowBeforeFailure(id: string, type: string, jobId: string, isCurrent: () => boolean): Promise<'none' | 'handled' | 'retry'> {
    const job = useGenerationStore.getState().jobs[id];
    if (!isCurrent()) return 'handled';
    if (!job?.durable || !job.dbId) return 'none';
    try {
      const result = await fetch(`/api/jobs/${encodeURIComponent(job.dbId)}`);
      if (!isCurrent()) return 'handled';
      if (!result.ok) return 'retry';
      const row = await result.json() as DurableJobRow;
      if (!isCurrent()) return 'handled';
      if (row.status === 'completed' || row.status === 'failed') {
        await settleFromDurableRow(id, type, jobId, row);
        return 'handled';
      }
      return 'none';
    } catch (err) {
      console.error('Could not reconcile saved generation before provider failure:', err);
      return 'retry';
    }
  }

  async function settleProviderFailure(id: string, type: string, jobId: string, message: string, isCurrent: () => boolean, options?: { userFacing?: boolean }): Promise<boolean> {
    const saved = await settleSavedRowBeforeFailure(id, type, jobId, isCurrent);
    if (saved === 'retry') {
      deferUnconfirmedSavedResult(id, isCurrent);
      return true;
    }
    if (saved === 'handled') return true;
    if (!isCurrent()) return true;
    const job = useGenerationStore.getState().jobs[id];
    if (job?.durable === true && job.dbId) {
      const receipt = await claimSavedFailure(id, isCurrent);
      if (!isCurrent()) return true;
      if (!receipt) {
        // Includes conflicts, lost/invalid responses and failed transport. A
        // previous active GET is not proof that the claim won. Never PATCH
        // a terminal failure until authoritative settlement is known.
        const recovered = await settleSavedRowBeforeFailure(id, type, jobId, isCurrent);
        if (recovered !== 'handled') deferUnconfirmedSavedResult(id, isCurrent);
        return true;
      }
      // The server already finalized the exact row. Reflect it locally, not
      // via another unconditional terminal status PATCH.
      failJob(id, receipt.status === 'cancelled' ? 'Generation was cancelled.' : message,
        { ...options, refunded: receipt.refunded, localOnly: true });
      return true;
    }
    const refunded = await triggerRefund(id, isCurrent);
    if (isCurrent()) failJob(id, message, { ...options, refunded });
    return true;
  }

  function deferUnconfirmedSavedResult(id: string, isCurrent: () => boolean) {
    if (!isCurrent()) return;
    // Stop the provider loop at its existing deadline. Never PATCH a guessed
    // terminal status or refund an artifact we cannot currently verify.
    deferredFailureRef.current.set(id, recoveryRevision());
    useGenerationStore.setState((state) => {
      const job = state.jobs[id];
      if (!job) return state;
      return { jobs: { ...state.jobs, [id]: { ...job, status: 'pending', needsCompletionSync: true } } };
    });
    showPersistentError('Could not check the saved generation. Reopen its project to retry. A refund has not been confirmed.', { id: `generation-saved-unconfirmed:${id}` });
  }

  /**
   * Apply a DB row the durable callback finalized. Returns settled when the row was
   * terminal and has been reflected (imported or failed with applicable refund), active when
   * it is still in flight, or deferred when the owner was closed during import.
   * A deferred saved terminal result must be read from its DB row again, never
   * downgraded to a live provider poll.
   *
   * `refundTokens` is idempotent on usageId (the webhook's own
   * finalizeFailedAndRefund has usually run already), so the client-side refund
   * here cannot double-refund; what it adds is the balance refresh and the
   * toast, which only a live client can do.
   */
  async function settleFromDurableRow(
    id: string,
    type: string,
    jobId: string,
    dbJob: DurableJobRow,
  ): Promise<DurableSettlement> {
    const current = useGenerationStore.getState().jobs[id];
    if (!current) return 'deferred';
    if (dbJob.status !== 'completed' && dbJob.status !== 'failed') {
      if (current.needsCompletionSync === true) updateJob(id, { needsCompletionSync: false });
      return 'active';
    }
    const key = current.dbId ?? id;
    const existing = durableSettlements.get(key);
    if (existing) return existing;
    let valid = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stillOwned = () => valid;
    const work = Promise.resolve().then(async () => {
      const result = await applyDurableRow(id, type, jobId, dbJob, stillOwned);
      if (!stillOwned()) return 'deferred' as const;
      const latest = useGenerationStore.getState().jobs[id];
      if (result !== 'deferred' && latest?.needsCompletionSync === true) {
        updateJob(id, { needsCompletionSync: false });
        if (result === 'settled' && latest.dbId) {
          announceFinishedWhileAway(id);
          // Keep the independent reflected latch for terminal hydrated jobs,
          // but only the shared settlement owner is allowed to send it.
          fetch(`/api/jobs/${encodeURIComponent(latest.dbId)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ imported: true, ...(useGenerationStore.getState().jobs[id]?.status === 'failed' && { status: 'failed' }) }),
          }).catch((err) => console.error('Failed to mark job imported:', err));
        }
      }
      return result;
    });
    // A stalled network or decode must not hold a shared remount lock forever.
    // The old continuation is revoked before making saved-row recovery eligible
    // again. The five-minute bound matches the existing overall polling cap;
    // expiration is a deferral, NOT a provider failure or refund.
    const expiry = new Promise<DurableSettlement>((resolve) => {
      timer = setTimeout(() => {
        valid = false;
        const latest = useGenerationStore.getState().jobs[id];
        if (latest && latest.dbId === current.dbId && latest.jobId === current.jobId && latest.createdAt === current.createdAt
            && !((latest.status === 'completed' || latest.status === 'failed') && latest.needsCompletionSync !== true)) {
          useGenerationStore.setState((state) => {
            const job = state.jobs[id];
            if (!job) return state;
            return { jobs: { ...state.jobs, [id]: { ...job, needsCompletionSync: true,
              status: job.status === 'failed' ? 'failed' : 'downloading' } } };
          });
          if (canUseProjectScene(latest)) showPersistentError('The saved result did not finish importing. Reopen its project to retry.', { id: `generation-saved-unconfirmed:${id}` });
        }
        resolve('deferred');
      }, MAX_POLL_DURATION_MS);
    });
    const settlement = Promise.race([work, expiry]).finally(() => {
      clearTimeout(timer);
      if (durableSettlements.get(key) === settlement) durableSettlements.delete(key);
    });
    durableSettlements.set(key, settlement);
    return settlement;
  }

  async function applyDurableRow(id: string, type: string, jobId: string, dbJob: DurableJobRow, stillOwned: () => boolean): Promise<DurableSettlement> {
    const current = useGenerationStore.getState().jobs[id];
    if (!stillOwned() || !current || !canUseProjectScene(current)) return 'deferred';
    if ((current.status === 'completed' || current.status === 'failed')
        && current.needsCompletionSync !== true) return 'settled';
    if (dbJob.status === 'completed') {
      // A hydrated row is already 'downloading' (hydrateFromServer). Writing it
      // again would change nothing on screen and would PATCH the finalized row
      // back to a live status: if the tab closed mid-import, the next load
      // would hydrate a 'downloading' row that nothing ever settles.
      if (useGenerationStore.getState().jobs[id]?.status !== 'downloading') {
        updateJob(id, { status: 'downloading', progress: 100 });
      }
      // For a texture, resultMeta IS the { albedo: url, ... } maps object the
      // completion branch iterates (pollProviderStatus stores status.maps there).
      const maps =
        type === 'texture' && dbJob.resultMeta && typeof dbJob.resultMeta === 'object'
          ? (dbJob.resultMeta as Record<string, string>)
          : undefined;
      return handleCompletion(id, type, {
        jobId,
        status: 'completed',
        progress: 100,
        resultUrl: dbJob.resultUrl ?? undefined,
        maps,
      }, true, stillOwned);
    }
    if (dbJob.status === 'failed') {
      const stillCurrent = () => {
        const latest = useGenerationStore.getState().jobs[id];
        return stillOwned() && !!latest && canUseProjectScene(latest) && (latest.status !== 'completed' || latest.needsCompletionSync === true);
      };
      await triggerRefund(id, stillCurrent);
      if (!stillCurrent()) return 'deferred';
      // Same rule as the provider-failure branch: the message a server route
      // wrote is passed through; the bare fallback gets the next step appended.
      // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- a blank job error is unset; falls back to a generated retry message
      failJob(id, dbJob.errorMessage || withRetryGuidance('Generation failed'));
      return 'settled';
    }
    return 'active';
  }

  /**
   * The row read for a hydrated completed job failed, so its import has not
   * started. Put it back to the terminal status the server reported rather
   * than leave a 'downloading' spinner that nothing is working on. LOCAL ONLY:
   * `updateJob` would PATCH `completed` + `imported: true`, marking the row
   * reflected without importing it and dropping it from the next load's list.
   * `needsCompletionSync` stays set, so the next sync attempt retries.
   */
  function restoreHydratedTerminal(id: string) {
    const current = useGenerationStore.getState().jobs[id];
    if (current?.status !== 'downloading' || current.needsCompletionSync !== true) return;
    useGenerationStore.setState((state) => {
      const job = state.jobs[id];
      if (!job || job.status !== 'downloading' || job.needsCompletionSync !== true) return state;
      return { jobs: { ...state.jobs, [id]: { ...job, status: 'completed' } } };
    });
  }

  /**
   * One confirmation for a job the durable callback finished while no tab was
   * open (#8892). Without it the job's only trace is a spinner that appears on
   * load and quietly disappears. Called only from the completion-sync effect,
   * which runs once per hydrated job, so a job completed live in this session
   * never gets it; a failed row gets the failure toast `failJob` already shows.
   */
  function announceFinishedWhileAway(id: string) {
    const job = useGenerationStore.getState().jobs[id];
    if (job?.status !== 'completed') return;
    const label = ESTIMATED_TIMES[job.type]?.label ?? 'generation';
    // Say "added to your project" only when the import actually placed it:
    // with autoPlace off (or no target entity) the result is recorded, not used.
    const placed = job.metadata?.autoPlaced === true || job.type === 'skybox';
    showSuccess(
      placed
        ? `Your ${label} finished while you were away and was added to your project.`
        : `Your ${label} finished while you were away.`,
    );
  }

  async function handleCompletion(
    id: string,
    type: string,
    data: StatusResponse,
    fromDurableRow = false,
    stillOwned: () => boolean = () => true,
  ): Promise<'settled' | 'deferred'> {
    const job = useGenerationStore.getState().jobs[id];
    if (!job) return 'deferred';
    const canImport = () => {
      const current = useGenerationStore.getState().jobs[id];
      if (!stillOwned() || !current || !canUseProjectScene(current)) return false;
      const terminal = current.status === 'completed' || current.status === 'failed';
      // A hydrated terminal row is only a server verdict until local import or
      // failure/refund reconciliation clears its needs-sync marker.
      return (!terminal || (fromDurableRow && current.needsCompletionSync === true))
        && (fromDurableRow || current.needsCompletionSync !== true);
    };
    const requireItsProject = () => {
      if (!canImport()) throw new Error('Generation import was deferred or superseded');
    };
    const downloadBinary = async (url: string): Promise<Blob> => {
      const blob = await fetchBlob(url);
      requireItsProject();
      return blob;
    };

    try {
      requireItsProject();
      // Run post-processing pipeline
      const ppConfig = type === 'sfx' || type === 'voice'
        ? { sfxCategory: inferSfxCategory(job.prompt) }
        : undefined;
      const ppResult = postProcess(type as Parameters<typeof postProcess>[0], job.prompt, ppConfig);

      // Log warnings
      for (const warning of ppResult.warnings) {
        console.warn(`[PostProcess] ${type}:`, warning);
      }

      if (type === 'model') {
        // Download GLB and import
        if (!data.resultUrl) throw new Error('No result URL');

        const shouldPlace = job.autoPlace !== false;

        // Skip expensive download + analysis when autoPlace is disabled
        if (!shouldPlace) {
          updateJob(id, {
            status: 'completed',
            resultUrl: data.resultUrl,
            metadata: {
              ...job.metadata,
              ...ppResult.metadata,
              autoPlaced: false,
              targetEntityId: job.targetEntityId,
            },
          });
          return 'settled';
        }

        const blob = await downloadBinary(data.resultUrl);

        // Run model quality analysis on the raw GLB
        const qualityMetrics = await analyzeModelQuality(blob);
        requireItsProject();
        for (const warning of qualityMetrics.warnings) {
          console.warn(`[ModelQuality] ${warning}`);
        }

        if (!qualityMetrics.validFormat) {
          throw new Error('Downloaded file is not a valid GLB model');
        }

        const base64 = await blobToBase64(blob);
        requireItsProject();

        const assetName = (ppResult.metadata.assetName as string) ?? `Generated_${job.prompt.slice(0, 20)}`;

        // Pass the job's targetEntityId so a placeholder primitive (spawned by the
        // orchestrator before generation) is replaced in place rather than leaving
        // the model as a sibling root. Textures/audio already consume this id;
        // models were the only generated type that dropped it.
        const placement = shouldPlace
          ? placementOf(useEditorStore.getState().importGltf(base64, assetName, job.targetEntityId))
          : { autoPlaced: false };

        updateJob(id, {
          status: 'completed',
          resultUrl: data.resultUrl,
          metadata: {
            ...job.metadata,
            ...ppResult.metadata,
            ...placement,
            targetEntityId: job.targetEntityId,
            quality: {
              fileSize: qualityMetrics.fileSize,
              sizeCategory: qualityMetrics.sizeCategory,
              estimatedTriangles: qualityMetrics.estimatedTriangles,
              polyBudget: qualityMetrics.polyBudget,
              primitiveCount: qualityMetrics.primitiveCount,
              materialCount: qualityMetrics.materialCount,
            },
          },
        });
      } else if (type === 'texture') {
        // Download PBR maps and apply to entity. A truthy-but-empty `{}` is not a
        // usable result — `Object.entries({})` would iterate zero times and mark the
        // job `completed` with no textures applied and no error. Treat it as missing
        // so the catch below refunds, matching the status route's own empty-maps guard.
        if (!data.maps || Object.keys(data.maps).length === 0) throw new Error('No texture maps');

        // Use targetEntityId (from autoPlace) or fall back to legacy entityId
        const entityId = job.targetEntityId ?? job.entityId;
        if (!entityId || job.autoPlace === false) {
          updateJob(id, {
            status: 'completed',
            metadata: { ...job.metadata, ...ppResult.metadata },
          });
          return 'settled';
        }

        const slotMap: Record<string, string> = {
          albedo: 'base_color',
          normal: 'normal_map',
          metallic_roughness: 'metallic_roughness',
          emissive: 'emissive',
          ao: 'occlusion',
        };

        // If a specific materialSlot was requested, only apply that map
        const targetSlot = job.materialSlot;
        // A 2D sprite has one image and no material (#10399): the colour map
        // becomes the sprite's image, and the material-only maps (normal,
        // metallic-roughness, emissive, occlusion) have nowhere to go. They
        // are skipped and named in the record, instead of each one reaching
        // the engine and coming back as "the entity has no material".
        const spriteTarget = defaultTextureSlot(entityId, useEditorStore.getState().sprites) === 'sprite';
        const skippedMaps: string[] = [];
        let appliedMaps = 0;
        // One refused map means the material was not fully placed; every
        // refusal is kept, named by its map, so the record says which.
        const placementErrors: string[] = [];
        const preparedMaps: Array<{ mapType: string; base64: string; slot: string }> = [];
        for (const [mapType, url] of Object.entries(data.maps)) {
          const materialSlot = slotMap[mapType];
          if (!materialSlot) continue;
          // When materialSlot is specified, only apply the matching slot
          if (targetSlot && materialSlot !== targetSlot) continue;
          if (spriteTarget && materialSlot !== 'base_color') {
            skippedMaps.push(mapType);
            continue;
          }
          const slot = spriteTarget ? 'sprite' : materialSlot;
          appliedMaps += 1;

          const blob = await downloadBinary(url);
          const base64 = await blobToTextureDataUrl(blob);
          requireItsProject();
          preparedMaps.push({ mapType, base64, slot });
        }
        // All conversion awaits have completed; do not partially apply one project's maps.
        requireItsProject();
        for (const { mapType, base64, slot } of preparedMaps) {
          const placement = placementOf(
            useEditorStore.getState().loadTexture(base64, `${mapType}_${entityId}`, entityId, slot),
          );
          if (placement.placementError !== undefined) {
            placementErrors.push(`${mapType}: ${placement.placementError}`);
          }
        }
        // On a sprite, a job whose every map was material-only placed nothing.
        if (spriteTarget && appliedMaps === 0) {
          placementErrors.push(
            `a 2D sprite takes only the colour map, so ${skippedMaps.length > 0 ? skippedMaps.join(', ') : 'no map'} could not be applied`,
          );
        }

        updateJob(id, {
          status: 'completed',
          metadata: {
            ...job.metadata,
            ...ppResult.metadata,
            autoPlaced: placementErrors.length === 0,
            ...(placementErrors.length > 0 ? { placementError: placementErrors.join('; ') } : {}),
            ...(skippedMaps.length > 0 ? { skippedMaps } : {}),
            targetEntityId: entityId,
            materialSlot: targetSlot,
          },
        });
      } else if (type === 'skybox') {
        // Download equirectangular image and apply as scene skybox
        if (!data.resultUrl) throw new Error('No result URL');

        const blob = await downloadBinary(data.resultUrl);
        const base64 = await blobToBase64(blob);
        requireItsProject();

        useEditorStore.getState().setCustomSkybox(`generated_skybox_${id}`, base64);

        updateJob(id, {
          status: 'completed',
          resultUrl: data.resultUrl,
          metadata: { ...job.metadata, ...ppResult.metadata },
        });
      } else if (type === 'music') {
        // Download audio and import with looping enabled
        if (!data.resultUrl) throw new Error('No result URL');

        const blob = await downloadBinary(data.resultUrl);
        const base64 = await blobToBase64(blob);
        requireItsProject();

        const assetName = (ppResult.metadata.assetName as string) ?? `Music_${job.prompt.slice(0, 20)}`;
        const store = useEditorStore.getState();
        store.importAudio(base64, assetName);

        // Async/jobId path parity with the sync branch (#9854): a track that
        // arrives via job polling (the durable QStash path, or any non-instant
        // ElevenLabs response) must also land as an editable clip in the Music
        // Arrangement editor, not only attach to an entity. Duration comes from
        // the status route (`data.durationSeconds`) or the post-process
        // metadata; `Number.isFinite`, not `||`, so a 0 cannot mask a real
        // value — and a missing duration falls back to the arrangement default.
        const clipDurationSeconds =
          typeof data.durationSeconds === 'number' && Number.isFinite(data.durationSeconds) && data.durationSeconds > 0
            ? data.durationSeconds
            : typeof ppResult.metadata.durationSeconds === 'number' && Number.isFinite(ppResult.metadata.durationSeconds) && ppResult.metadata.durationSeconds > 0
              ? ppResult.metadata.durationSeconds
              : DEFAULT_MUSIC_CLIP_SECONDS;
        useMusicArrangementStore.getState().addGeneratedClip({
          sourceUrl: assetName,
          durationSeconds: clipDurationSeconds,
          name: assetName,
        });

        // Attach looping music audio to target entity
        // Use targetEntityId (from autoPlace) or fall back to legacy entityId
        const entityId = job.targetEntityId ?? job.entityId;
        if (entityId && job.autoPlace !== false) {
          store.setAudio(entityId, {
            assetId: assetName,
            volume: 0.7,
            pitch: 1.0,
            loopAudio: true,
            spatial: false,
            maxDistance: 100,
            refDistance: 1,
            rolloffFactor: 1,
            autoplay: true,
            bus: 'music',
          });
        }

        updateJob(id, {
          status: 'completed',
          resultUrl: data.resultUrl,
          metadata: {
            ...job.metadata,
            ...ppResult.metadata,
            autoPlaced: !!entityId && job.autoPlace !== false,
            targetEntityId: entityId,
          },
        });
      } else if (type === 'pixel-art') {
        // Download pixel art result image and store as asset
        if (!data.resultUrl) throw new Error('No result URL');

        const blob = await downloadBinary(data.resultUrl);
        const base64 = await blobToTextureDataUrl(blob);
        requireItsProject();

        const assetName = (ppResult.metadata.assetName as string) ?? `PixelArt_${job.prompt.slice(0, 20)}`;
        const entityId = job.targetEntityId ?? job.entityId;
        // With no slot named, a 2D sprite target gets its own slot (#10399).
        const slot = job.materialSlot ?? defaultTextureSlot(entityId, useEditorStore.getState().sprites);

        const placement = entityId && job.autoPlace !== false
          ? placementOf(useEditorStore.getState().loadTexture(base64, assetName, entityId, slot))
          : { autoPlaced: false };

        updateJob(id, {
          status: 'completed',
          resultUrl: data.resultUrl,
          metadata: {
            ...job.metadata,
            ...ppResult.metadata,
            ...placement,
            targetEntityId: entityId,
            materialSlot: slot,
          },
        });
      } else if (type === 'sprite_sheet') {
        // Download sprite sheet, slice into frames, and set sprite sheet data
        if (!data.resultUrl) throw new Error('No result URL');

        const blob = await downloadBinary(data.resultUrl);
        const base64 = await blobToTextureDataUrl(blob);
        requireItsProject();

        const assetName = (ppResult.metadata.assetName as string) ?? `SpriteSheet_${job.prompt.slice(0, 20)}`;
        const entityId = job.targetEntityId ?? job.entityId;
        const shouldPlace = !!entityId && job.autoPlace !== false;
        const imgDims = await getImageDimensions(blob);
        requireItsProject();

        // Prepare all sheet metadata before the first editor mutation. A
        // failed decode/slice or project switch must not leave half a sheet.
        const grid = detectGridDimensions(imgDims.width, imgDims.height);
        const frames = sliceSheet(imgDims.width, imgDims.height, grid.rows, grid.columns);
        const sheetData = buildSpriteSheetData(
          assetName,
          { width: imgDims.width, height: imgDims.height, grid, frames },
          assetName,
        );
        requireItsProject();

        // A sheet aimed at a 2D sprite goes to the sprite's own slot (#10399).
        // It is still not cut into frames: the sheet names its texture by
        // `assetName`, while the engine registers the texture under a fresh id
        // that the atlas builder never sees (#10408).
        const placement = shouldPlace
          ? placementOf(useEditorStore.getState().loadTexture(
              base64,
              assetName,
              entityId,
              defaultTextureSlot(entityId, useEditorStore.getState().sprites),
            ))
          : { autoPlaced: false };

        if (shouldPlace) {
          useEditorStore.getState().setSpriteSheet(entityId, sheetData);
        }

        updateJob(id, {
          status: 'completed',
          resultUrl: data.resultUrl,
          metadata: {
            ...job.metadata,
            ...ppResult.metadata,
            ...placement,
            targetEntityId: entityId,
            spriteSheet: {
              columns: grid.columns,
              rows: grid.rows,
              frameWidth: grid.frameWidth,
              frameHeight: grid.frameHeight,
              frameCount: frames.length,
            },
          },
        });
      } else if (type === 'sprite' || type === 'tileset') {
        // Download image and apply as texture to target entity (or store as asset)
        if (!data.resultUrl) throw new Error('No result URL');

        const blob = await downloadBinary(data.resultUrl);
        const base64 = await blobToTextureDataUrl(blob);
        requireItsProject();

        const assetName = (ppResult.metadata.assetName as string) ?? `Sprite_${job.prompt.slice(0, 20)}`;
        const entityId = job.targetEntityId ?? job.entityId;
        // With no slot named, a 2D sprite target gets its own slot (#10399).
        const slot = job.materialSlot ?? defaultTextureSlot(entityId, useEditorStore.getState().sprites);

        // Apply as texture on the target entity
        const placement = entityId && job.autoPlace !== false
          ? placementOf(useEditorStore.getState().loadTexture(base64, assetName, entityId, slot))
          : { autoPlaced: false };

        updateJob(id, {
          status: 'completed',
          resultUrl: data.resultUrl,
          metadata: {
            ...job.metadata,
            ...ppResult.metadata,
            ...placement,
            targetEntityId: entityId,
            materialSlot: slot,
          },
        });
      }
      return 'settled';
    } catch (err) {
      if (!stillOwned()) return 'deferred';
      if (!canImport()) {
        const current = useGenerationStore.getState().jobs[id];
        // A saved-row hydration, or another already-reflected import, has
        // superseded this provider response. Do not requeue or refund it.
        if (!current) return 'deferred';
        const terminal = current.status === 'completed' || current.status === 'failed';
        if ((terminal && current.needsCompletionSync !== true)
          || (!fromDurableRow && current.needsCompletionSync === true)) return 'deferred';
        // No failure: retry in the owner project. A saved terminal result
        // remains authoritative even if QStash is now disabled or the provider
        // no longer knows the original job. Preserve it locally without a
        // status/imported PATCH and re-read the DB row on return.
        if (fromDurableRow && job.dbId) {
          useGenerationStore.setState((state) => {
            const current = state.jobs[id];
            if (!current) return state;
            // Keep the local UI in its not-yet-imported state (as on hydration).
            return { jobs: { ...state.jobs, [id]: { ...current, status: 'downloading', needsCompletionSync: true } } };
          });
        } else {
          updateJob(id, { status: 'pending' });
        }
        return 'deferred';
      }
      console.error('Completion error:', err);
      // A job that reached `completed` but failed to download or import a usable
      // artifact must STILL refund — otherwise the user is charged for a result they
      // never received (the same charge-with-no-refund hole the status routes close
      // upstream, #8757). triggerRefund is idempotent server-side (refundTokens uses a
      // CTE ON CONFLICT keyed on usageId) and polling has already stopped by the time
      // this branch is reached, so it fires at most once per job.
      if (!fromDurableRow) {
        // A live provider artifact is not the authoritative saved artifact.
        // The durable callback may complete after the active-row read, so use
        // the same conditional failure arbitration as provider-status failure.
        await settleProviderFailure(id, type, job.jobId, err instanceof Error ? err.message : 'Download failed', canImport, { userFacing: false });
        const latest = useGenerationStore.getState().jobs[id];
        return latest && (latest.status === 'completed' || latest.status === 'failed') && latest.needsCompletionSync !== true
          ? 'settled' : 'deferred';
      }
      // A genuine failure to consume the already-authoritative saved artifact
      // keeps the existing refund path, not the active-row failure claim.
      const refunded = await triggerRefund(id, canImport);
      if (!canImport()) return 'deferred';
      failJob(id, err instanceof Error ? err.message : 'Download failed', {
        userFacing: false,
        refunded,
      });
      return 'settled';
    }
  }

  /**
   * Mark a job failed AND tell the user, with a message written FOR the user.
   *
   * Writing the message to the store is not showing it. `GenerationStatus`
   * returns null when no job is pending/processing/downloading, so marking the
   * only job failed unmounts the one component that renders the message at the
   * instant it is written; with another job still running, the dropdown that
   * would show it is closed by default. The status routes' messages were
   * carefully worded and reached nobody. A toast is the part that makes them
   * arrive (#9736).
   *
   * THREE THINGS THE FIRST VERSION OF THIS GOT WRONG, all found by review.
   *
   *  - It toasted `err.message` from the completion path, so 'No result URL',
   *    'No texture maps' and 'Downloaded file is not a valid GLB model' were
   *    promoted from a dropdown that is closed by default to the primary
   *    user-facing channel, untranslated. For the audience this product targets,
   *    'No texture maps' is indistinguishable from a crash. Internal diagnostics
   *    now go to `job.error` and to the console; the TOAST gets fixed, actionable
   *    text. A message that came from a server route is written for the user by
   *    definition and is passed through.
   *
   *    THAT PREMISE WAS HALF FALSE and a fifth board caught it: the eight
   *    status routes emitted 'Texture generation produced no maps', 'Model
   *    generation produced no file' and siblings — the same register as the
   *    strings this change removed, and with no next step for someone whose
   *    five-minute generation just ended in an indefinite red toast. Rather
   *    than filter them here (which would make the pass-through rule
   *    unpredictable), the ROUTES were fixed: each now names what happened and
   *    what to do about it. So "a server route wrote it for the user" is now
   *    true of every string that reaches this line, and the tests in each
   *    `status/route.test.ts` pin the wording.
   *  - It used `showError`, which inherits sonner's 4 s auto-dismiss. This is a
   *    TERMINAL failure on a job that may have run for five minutes in the
   *    background while the person was looking elsewhere, and once the toast
   *    expires there is no surface left that renders `job.error` at all — the
   *    message is unrecoverable. `showPersistentError` is what `lib/toast.ts`
   *    documents for exactly this class.
   *  - It passed no toast id, so N concurrent jobs hitting the same timeout
   *    emitted N identical stacked toasts.
   *
   *    THE FIRST FIX FOR THAT DID NOT WORK, and a sixth board caught it: the id
   *    was `generation-failed-${id}` where `id` is the JOB id, so N concurrent
   *    jobs had N DISTINCT keys and still produced N toasts. `toast.ts` states
   *    the actual mechanism — "an id turns N concurrent failures that produce
   *    the same MESSAGE into one toast" — so collapsing them requires a
   *    MESSAGE-derived key, which is what the id is now. Batch-generating assets
   *    that fail together leaves one dismissable toast rather than a stack of
   *    indefinite ones, and two jobs that failed for genuinely different reasons
   *    still get a toast each.
   *
   *  - AND THE REFUND PROMISE WAS NOT TRUE. The internal-failure branch said
   *    "Your tokens have been refunded" unconditionally, from a call site that
   *    runs after `triggerRefund` — which returns without refunding anything
   *    when the job has no `usageId` (BYOK and cache-hit jobs, where no tokens
   *    were deducted to begin with), and which on failure only queues the refund
   *    for a FUTURE session. In both cases the user was told, in an indefinite
   *    red toast, that money had already come back. `retryGuidance.ts` writes the
   *    rule this broke twenty lines away ("promising one that did not occur is a
   *    support ticket") and `emptyArtifactResponse` takes an explicit `refunded`
   *    boolean for the same reason. So does this now: `triggerRefund` REPORTS
   *    whether it refunded, and the sentence claims a refund only when one
   *    actually happened. When it did not, the toast says nothing about tokens
   *    rather than guessing.
   */
  function failJob(
    id: string,
    message: string,
    options?: { userFacing?: boolean; refunded?: boolean; localOnly?: boolean },
  ) {
    // The store keeps the real diagnostic — the dropdown and any bug report
    // still show what actually happened.
    if (options?.localOnly) {
      useGenerationStore.setState((state) => {
        const job = state.jobs[id];
        if (!job) return state;
        return { jobs: { ...state.jobs, [id]: { ...job, status: 'failed', error: message, needsCompletionSync: false } } };
      });
    } else updateJob(id, { status: 'failed', error: message });
    const text =
      options?.userFacing === false
        ? options.refunded === true
          ? 'That generation could not be finished. Your tokens have been refunded — try again, or pick a different style.'
          : 'That generation could not be finished. Try again, or pick a different style.'
        : message;
    // MESSAGE-derived, not job-derived: sonner dedupes by id, so this is what
    // collapses N concurrent failures with the same wording into one toast.
    showPersistentError(text, { id: `generation-failed:${text}` });
  }

  /**
   * Refund the tokens a failed job was charged, and REPORT whether it happened.
   *
   * The boolean is the point. `failJob` used to promise a refund from a call
   * site that could not know — this returns `false` for a job with no `usageId`
   * (BYOK and cache hits are never charged tokens, so there is nothing to
   * return) and `false` when the refund API fails after three attempts and the
   * work is queued for a future session.
   */
  async function claimSavedFailure(id: string, isCurrent: () => boolean): Promise<ClaimReceipt | null> {
    const job = useGenerationStore.getState().jobs[id];
    if (!job?.dbId || !isCurrent()) return null;
    const usageId = job.usageId ?? null;
    try {
      const receipt = await retryWithBackoff(async () => {
        if (!isCurrent()) throw Object.assign(new Error('Generation failure was superseded'), { status: 409 });
        // Older servers do not implement PUT. Never fall back to the legacy
        // POST, which cannot arbitrate an authoritative completion before import.
        const res = await fetch('/api/generate/refund', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ usageId, providerFailure: true, generationJobId: job.dbId }),
        });
        if (!res.ok) throw Object.assign(new Error(`Saved failure claim: ${res.status}`), { status: res.status });
        const data = await res.json() as Partial<ClaimReceipt> & { claimed?: boolean };
        if (data.claimed !== true || (data.status !== 'failed' && data.status !== 'cancelled') || typeof data.refunded !== 'boolean') {
          throw new Error('Saved failure claim receipt missing');
        }
        return { status: data.status, refunded: data.refunded };
      }, { maxAttempts: 3, baseDelayMs: 500,
        isRetryable: (err) => {
          const status = (err as Error & { status?: number }).status;
          return isCurrent() && (status === undefined || status >= 500);
        } });
      if (!isCurrent()) return null;
      if (usageId && usageId !== 'free') {
        // A replay may already have credited the tokens. Refresh the balance
        // either way, but only announce a credit this receipt actually reports.
        try { await useUserStore.getState().fetchBalance(); }
        catch (err) { console.error('Could not refresh balance after confirmed saved failure:', err); }
        if (!isCurrent()) return null;
        if (receipt.refunded) showSuccess('Tokens refunded for the failed generation.');
      }
      return receipt;
    } catch (err) {
      if (!isCurrent()) return null;
      if ((err as Error & { status?: number }).status !== 409 && usageId && usageId !== 'free') {
        // A queued paid claim must retain the exact row guard and method. A
        // no-charge claim needs no refund queue, only saved-row recovery.
        enqueueFailedRefund({ jobId: usageId, provider: job.type, amount: 0, timestamp: Date.now(),
          providerFailure: true, generationJobId: job.dbId });
      }
      return null;
    }
  }

  async function triggerRefund(id: string, isCurrent: () => boolean = () => true): Promise<boolean> {
    const job = useGenerationStore.getState().jobs[id];
    if (!job?.usageId || !isCurrent()) return false;

    try {
      await retryWithBackoff(
        () => {
          if (!isCurrent()) throw Object.assign(new Error('Generation failure was superseded'), { status: 409 });
          return fetch('/api/generate/refund', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ usageId: job.usageId }),
          }).then((res) => {
            if (!res.ok) {
              const err = new Error(`Refund API error: ${res.status}`);
              (err as Error & { status: number }).status = res.status;
              throw err;
            }
          });
        },
        {
          maxAttempts: 3,
          baseDelayMs: 500,
          isRetryable: (err) => {
            const status = (err as Error & { status?: number }).status;
            return isCurrent() && (status === undefined || status >= 500);
          },
        },
      );
      if (!isCurrent()) return false;
      await useUserStore.getState().fetchBalance();
      if (!isCurrent()) return false;
      showSuccess('Tokens refunded for the failed generation.');
      return true;
    } catch (err) {
      if (!isCurrent()) return false;
      console.error('Token refund failed after retries — queuing for next session:', err);
      enqueueFailedRefund({
        jobId: job.usageId,
        provider: job.type,
        amount: 0,
        timestamp: Date.now(),
      });
      return false;
    }
  }

  async function fetchBlob(url: string): Promise<Blob> {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Download failed: ${response.status}`);
    return response.blob();
  }

  /**
   * What handing a generated asset to the editor came to.
   *
   * A refusal - the engine, or the format gate in front of it, turning the
   * file away, reachable since #10396 - is recorded against the job as NOT
   * placed, with the reason, rather than reported as `autoPlaced: true`. The
   * generation itself succeeded, so the job still completes and nothing is
   * refunded; the slice has already shown the person the refusal.
   */
  function placementOf(
    outcome: { success: boolean; error?: string } | void,
  ): { autoPlaced: boolean; placementError?: string } {
    if (!outcome || outcome.success !== false) return { autoPlaced: true };
    return { autoPlaced: false, placementError: outcome.error ?? 'the engine rejected it' };
  }

  async function blobToBase64(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const result = reader.result as string;
        resolve(result);
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }

  /**
   * A generated image as the data URL `loadTexture` reads its format from.
   *
   * The FileReader writes the blob's type into the header, and the blob's
   * type is whatever Content-Type the result was served with. Storage that
   * serves an image with no type, as `application/octet-stream`, as
   * `binary/octet-stream`, or under any other wrong type yields a header the
   * format gate refuses or the engine decodes with the wrong decoder - so a
   * correctly generated image was recorded as not placed, or as placed and
   * never shown (#10396). The image's own first bytes decide: a PNG or JPEG
   * signature is declared on the header whatever the storage said, because
   * the engine picks its decoder from that header. A blob with neither
   * signature keeps the header it came with, and the gate judges it as
   * before (a WebP or a KTX2 is still refused by name).
   */
  async function blobToTextureDataUrl(blob: Blob): Promise<string> {
    const dataUrl = await blobToBase64(blob);
    const head = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
    const sniffed = sniffImageMimeType(head);
    return sniffed === null ? dataUrl : replaceDataUrlType(dataUrl, sniffed);
  }

  async function getImageDimensions(blob: Blob): Promise<{ width: number; height: number }> {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve({ width: img.naturalWidth, height: img.naturalHeight });
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('Failed to decode sprite sheet image for slicing'));
      };
      img.src = url;
    });
  }

  // Declared AFTER `startPolling` and its helpers, not before them.
  //
  // Function declarations hoist, so calling `startPolling` from above it ran
  // fine — but `react-hooks/immutability` refuses the shape, and it is right to:
  // the effect closes over whatever the identifier holds, and a hoisted binding
  // read before its declaration is one edit away (`function` -> `const`) from
  // being `undefined` at call time, with nothing at the call site to say so.
  // Moving the effect below the declarations is behaviour-identical: both of the
  // other effects have `[]` deps and register cleanup only, so the mount order
  // this changes is not observable.
  // Hydrated-terminal jobs (#8892): the durable callback finished them while no
  // tab was open, the list route returned them because imported = 0, and
  // hydrateFromServer marked them. They are NOT active, so the polling effect
  // below never sees them; this is the only path that runs their import or
  // refund. The row is re-fetched rather than trusted from hydration so both
  // this path and the poll fast path read one source, GET /api/jobs/[id].
  useEffect(() => {
    for (const job of Object.values(jobs)) {
      if (job.needsCompletionSync !== true || !job.dbId || !canUseProjectScene(job)) continue;
      // An explicit later hydration can bring a terminal saved verdict even
      // while this scene stays open. Only suppress retries of the unresolved
      // local pending/processing state, not that new terminal evidence.
      if (deferredFailureRef.current.get(job.id) === recoveryRevision()
          && (job.status === 'pending' || job.status === 'processing')) continue;
      deferredFailureRef.current.delete(job.id);
      if (syncingRef.current.has(job.id)) continue;
      syncingRef.current.add(job.id);
      const { id, dbId, type, jobId } = job;
      void (async () => {
        try {
          const res = await fetch(`/api/jobs/${encodeURIComponent(dbId)}`);
          if (!res.ok) {
            // Leave needsCompletionSync set so a later load retries.
            console.error(`Durable completion sync failed: ${res.status}`);
            restoreHydratedTerminal(id);
            return;
          }
          const dbJob = (await res.json()) as DurableJobRow;
          if (!canUseProjectScene(job)) return;
          await settleFromDurableRow(id, type, jobId, dbJob);
        } catch (err) {
          console.error('Durable completion sync error:', err);
          restoreHydratedTerminal(id);
        } finally {
          syncingRef.current.delete(id);
        }
      })();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobs, projectId, projectReadyRevision, sceneLoadCount, openedSceneCount, sceneLoadError, engineAttachRevision]);

  useEffect(() => {
    // The job of another project waits until that one is open: its result belongs there.
    const activeJobs = Object.values(jobs).filter(
      (j) => (j.status === 'pending' || j.status === 'processing') && j.needsCompletionSync !== true && canUseProjectScene(j)
    );

    for (const job of activeJobs) {
      // Skip if already polling
      if (timersRef.current[job.id]) continue;

      // Start polling for this job
      startPolling(job.id, job.jobId, job.type, job.durable === true);
    }

    // Cleanup timers for jobs that are no longer active
    const activeJobIds = new Set(activeJobs.map((j) => j.id));
    for (const id of Object.keys(timersRef.current)) {
      if (!activeJobIds.has(id)) {
        stopPolling(id);
      }
    }
    // NOTE: No cleanup return here — clearing all timers on deps change would stop
    // in-flight polls every time updateJob() causes a re-render (PF-699 desync bug).
    // Unmount cleanup is handled by the separate [] -deps effect above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobs, projectId, projectReadyRevision, sceneLoadCount, openedSceneCount, sceneLoadError, engineAttachRevision]);
}
