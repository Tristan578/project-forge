// @vitest-environment jsdom
/**
 * The sound step of a build (#10035): the real plan, runner, step and store. The engine, the
 * browser's decoder and the answers of the server are fakes. What the server does with the
 * reservation is in `api/generate/sfx/__tests__/buildStep.db.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useProjectAssets } from '@/lib/assets/projectAssets';
import { getTokenCost } from '@/lib/tokens/pricing';
import { BUILD_STEP_HEADER } from '@/lib/tokens/buildStep';
import { setCommandDispatcher, useEditorStore } from '@/stores/editorStore';
import { silentMp3 } from '@/test/utils/silentMp3';
import crateBrief from '../__fixtures__/idea-score3-v1-sandbox.json';
import { buildPlan } from '../planBuilder';
import type { AssetNeed, OrchestratorGDD, OrchestratorPlan } from '../types';

const RESERVATION = '11111111-2222-4333-8444-555555555555';
const audioBase64 = Buffer.from(silentMp3()).toString('base64');
const editor = () => useEditorStore.getState();
const engine = vi.fn((_command: string, _payload: unknown) => ({ success: true }));
const answer = vi.fn<() => Promise<Response>>();
const requests: { url: string; headers: Headers; body: Record<string, unknown> }[] = [];
const sent = (command: string) => engine.mock.calls.filter(([name]) => name === command).map(([, payload]) => payload);
const bodies = (url: string) => requests.filter((request) => request.url === url).map(({ body }) => body);

const sound = (over: Partial<AssetNeed> = {}): AssetNeed => ({
  type: 'sound', description: 'a crate breaking', entityRef: 'Crate', styleDirective: '', priority: 'required', fallback: 'builtin:hit', ...over,
});

/** Only the steps of the assets, with one step after them. The rest of a build has its own tests. */
function planFor(...assets: AssetNeed[]): OrchestratorPlan {
  const gdd = structuredClone(crateBrief) as unknown as OrchestratorGDD;
  gdd.scenes[0]!.entities = [{ name: 'Crate', role: 'decoration', systems: [], appearance: 'primitive:cube' }];
  gdd.assetManifest = assets;
  const plan = buildPlan(gdd, 'project', 'creator', 1000);
  const crate = plan.steps.find((step) => step.executor === 'entity_setup')!.input.entityId as string;
  const steps = plan.steps.filter((step) => step.executor === 'asset_generate').map((step) => ({ ...step, dependsOn: [] }));
  useEditorStore.setState({
    sceneGraph: { ...editor().sceneGraph, nodes: { [crate]: { entityId: crate, name: 'Crate', parentId: null, children: [], components: [], visible: true } } },
  });
  return { ...plan, approvalGates: [], steps: [...steps, { ...plan.steps[0]!, dependsOn: [] }] };
}

async function build(plan: OrchestratorPlan): Promise<OrchestratorPlan> {
  editor().setPlan(plan);
  await editor().runPipelineFromPlan();
  return plan;
}

beforeEach(() => {
  requests.length = 0;
  engine.mockClear();
  answer.mockReset().mockImplementation(async () => Response.json({ audioBase64, durationSeconds: 5, provider: 'elevenlabs' }));
  setCommandDispatcher(engine);
  useProjectAssets.setState({ failedUploads: {} });
  vi.stubGlobal('OfflineAudioContext', class { decodeAudioData = async () => ({ duration: 1 }); });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    requests.push({ url, headers: new Headers(init.headers), body: JSON.parse(init.body as string) as Record<string, unknown> });
    return url === '/api/generate/sfx' ? answer() : Response.json({ reservationId: RESERVATION });
  });
});
afterEach(() => {
  editor().resetOrchestrator();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const keptForDownload = () => Object.values(useProjectAssets.getState().failedUploads);

describe('a sound in the plan of a game', () => {
  it('is generated on the reservation, added to the project, and put on its object', async () => {
    const plan = await build(planFor(sound()));
    const [step] = plan.steps;
    expect(plan.status).toBe('completed');

    expect(requests.map(({ url }) => url)).toEqual(['/api/game/pipeline', '/api/generate/sfx', '/api/game/pipeline']);
    expect(requests[1]!.headers.get(BUILD_STEP_HEADER)).toBe(`${RESERVATION}/${step!.id}`);
    expect(requests[1]!.body).toMatchObject({ prompt: 'a crate breaking' });

    const [imported] = sent('import_audio') as { id: string; dataBase64: string }[];
    expect(imported!.dataBase64).toBe(audioBase64);
    expect(sent('set_audio')).toEqual([expect.objectContaining({ entityId: step!.input.entityId, assetId: imported!.id })]);
    expect(step!.output).toMatchObject({ assetId: imported!.id, entityId: step!.input.entityId });
  });

  it('is in the estimate at its price, and is not settled a second time', async () => {
    const without = planFor().tokenEstimate;
    const plan = planFor(sound());
    expect(plan.tokenEstimate.totalEstimated).toBe(without.totalEstimated + getTokenCost('sfx_generation'));
    expect(plan.tokenEstimate.totalVarianceHigh).toBeGreaterThanOrEqual(plan.tokenEstimate.totalEstimated);
    await build(plan);
    const [reserved, released] = bodies('/api/game/pipeline');
    expect(reserved).toEqual({ action: 'reserve', estimatedTotal: plan.tokenEstimate.totalVarianceHigh });
    expect(released).toEqual({ action: 'release', reservationId: RESERVATION, actualUsed: without.totalEstimated });
  });

  it('fails its step when the provider fails, and nothing is put on the object', async () => {
    answer.mockResolvedValue(Response.json({ error: 'Sound effect generation produced no audio.' }, { status: 503 }));
    const plan = await build(planFor(sound()));
    expect(plan.status).toBe('failed');
    expect(plan.steps[0]!.error!.userFacingMessage).toBe('The sound "a crate breaking" is missing: Sound effect generation produced no audio.');
    expect(plan.steps[0]!.output).toEqual({ assetType: 'sound', fallbackAssetId: 'builtin:hit' });
    expect(bodies('/api/generate/sfx')).toHaveLength(1);
    expect(engine).not.toHaveBeenCalled();
  });

  it('is named in the notes, and the build goes on, when the game can do without it', async () => {
    answer.mockRejectedValue(new TypeError('offline'));
    const plan = await build(planFor(sound({ priority: 'nice-to-have' })));
    expect(plan.status).toBe('completed');
    expect(editor().orchestratorWarnings.map(({ message }) => message)).toEqual([
      expect.stringContaining('The sound "a crate breaking" is missing: the server did not answer. Check your token balance'),
    ]);
  });

  it('is not put on the object when the browser cannot decode it, and can be downloaded', async () => {
    vi.stubGlobal('OfflineAudioContext', class { decodeAudioData = async () => { throw new Error('EncodingError'); }; });
    const plan = await build(planFor(sound()));
    expect(plan.status).toBe('failed');
    expect(engine).not.toHaveBeenCalled();
    expect(keptForDownload()).toEqual([expect.objectContaining({ reason: 'this browser cannot play it' })]);
  });

  it('is not asked for when its object is not in the scene', async () => {
    const plan = planFor(sound());
    useEditorStore.setState({ sceneGraph: { ...editor().sceneGraph, nodes: {} } });
    await build(plan);
    expect(plan.status).toBe('failed');
    expect(bodies('/api/generate/sfx')).toEqual([]);
  });

  it('does not take the place of another sound of the build on the same object', async () => {
    const plan = await build(planFor(sound(), sound({ description: 'a crate that slides' }), sound({ description: 'the wind', entityRef: undefined })));
    expect(plan.status).toBe('completed');
    expect(sent('import_audio')).toHaveLength(3);
    expect(sent('set_audio')).toHaveLength(1);
    expect(editor().orchestratorWarnings.map(({ message }) => message)).toEqual([
      '"Crate" already has a sound, so the sound "a crate that slides" is only in the Assets panel.',
      'It is for no object, so the sound "the wind" is only in the Assets panel.',
    ]);
  });

  describe('that the rate limit refuses', () => {
    const refusal = (retryAfter: string) => async () =>
      Response.json({ error: 'Too many requests.' }, { status: 429, headers: { 'Retry-After': retryAfter } });
    const asked = () => bodies('/api/generate/sfx').length;

    it('is asked for again when the server says, with the same step, and not earlier', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      answer.mockImplementationOnce(refusal('240')).mockImplementationOnce(refusal('600'));
      const plan = planFor(sound());
      const run = build(plan);
      await vi.waitFor(() => expect(asked()).toBe(1));
      await vi.advanceTimersByTimeAsync(239_000);
      expect(asked()).toBe(1);
      await vi.advanceTimersByTimeAsync(1_000 + 600_000);
      await run;
      expect(plan.status).toBe('completed');
      expect(asked()).toBe(3);
      expect(new Set(requests.slice(1, 4).map(({ headers }) => headers.get(BUILD_STEP_HEADER)))).toEqual(new Set([`${RESERVATION}/${plan.steps[0]!.id}`]));
      expect(sent('set_audio')).toHaveLength(1);
    });

    it.each([['always', '1', 4], ['for a day', '86400', 1], ['without a time', '', 1]])('fails its step when it is refused %s', async (_when, retryAfter, times) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      answer.mockImplementation(refusal(retryAfter));
      const plan = planFor(sound());
      const run = build(plan);
      await vi.waitFor(() => expect(asked()).toBe(1));
      await vi.advanceTimersByTimeAsync(10_000);
      await run;
      expect(plan.status).toBe('failed');
      expect(plan.steps[0]!.error!.userFacingMessage).toContain('Too many requests.');
      expect(asked()).toBe(times);
    });

    it('is not asked for again when the build is cancelled during the wait', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      answer.mockImplementation(refusal('240'));
      const plan = planFor(sound());
      const run = build(plan);
      await vi.waitFor(() => expect(asked() === 1 && vi.getTimerCount() > 0).toBe(true));
      editor().cancelPipeline();
      await run;
      expect(asked()).toBe(1);
      expect(plan.status).toBe('cancelled');
      expect(editor().orchestratorStatus).toBe('cancelled');
      expect(engine).not.toHaveBeenCalled();
    });
  });

  describe('that is being generated when the build is cancelled', () => {
    async function cancelDuring(meanwhile: () => void) {
      let deliver!: () => void;
      answer.mockImplementation(() => new Promise((resolve) => { deliver = () => resolve(Response.json({ audioBase64 })); }));
      const plan = planFor(sound());
      const run = build(plan);
      await vi.waitFor(() => expect(bodies('/api/generate/sfx')).toHaveLength(1));
      editor().cancelPipeline();
      meanwhile();
      deliver();
      await run;
      return plan;
    }

    it('is paid for, so it goes to its object, and no other step runs', async () => {
      const plan = await cancelDuring(() => {});
      expect(sent('set_audio')).toHaveLength(1);
      expect(plan.steps.map(({ status }) => status)).toEqual(['completed', 'skipped']);
      expect(editor().orchestratorStatus).toBe('cancelled');
      expect(bodies('/api/game/pipeline')[1]).toEqual({ action: 'release', reservationId: RESERVATION, actualUsed: 0 });
    });

    it('can be downloaded when another scene is open by then', async () => {
      await cancelDuring(() => useEditorStore.setState({ sceneGraph: { ...editor().sceneGraph, nodes: {} } }));
      expect(engine).not.toHaveBeenCalled();
      expect(keptForDownload()).toEqual([expect.objectContaining({ reason: 'its object is no longer in the scene' })]);
    });
  });
});
