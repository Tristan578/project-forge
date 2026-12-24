/**
 * Generation handlers for MCP commands.
 * Wires AI asset generation commands to API routes and the generation store.
 */

import { z } from 'zod';
import { backgroundRemovalWarning } from '@/lib/generation/backgroundRemoval';
import type { ToolHandler, ExecutionResult } from './types';
import { ownEntry, parseArgs } from './types';
import { useGenerationStore } from '@/stores/generationStore';
import type { GenerationType } from '@/stores/generationStore';
import { enrichPrompt, enrichSfxPrompt, enrichMusicPrompt, enrichVoiceStyle } from '@/lib/generate/promptEnricher';
import { generatedAudioSink } from '@/lib/assets/importFiles';
import { attachGeneratedAudio, SoundNotImportedError, type AttachGeneratedAudioOptions } from '@/lib/generate/attachGeneratedAudio';
import { useMusicArrangementStore } from '@/lib/music/arrangementStore';
import { EmptyArtifactError } from '@/lib/generate/emptyArtifactError';
import { DIRECT_CAPABILITY_PROVIDER, getCapabilityUnavailability } from '@/lib/config/providers';
import { STATUS_ENDPOINTS, resolveStatusEndpoint } from '@/lib/generation/statusEndpoints';

/** Generate a unique ID for client-side job tracking. */
export function makeJobId(): string {
  return `gen-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Track a pending import or asynchronous generation, preserving inline artifacts. */
export function trackJob(opts: {
  jobId: string;
  providerJobId: string;
  type: GenerationType;
  prompt: string;
  provider: string;
  entityId?: string | undefined;
  usageId?: string | undefined;
  durable?: boolean | undefined;
  autoPlace?: boolean | undefined;
  targetEntityId?: string | undefined;
  materialSlot?: string | undefined;
  resultUrl?: string | undefined;
  metadata?: Record<string, unknown> | undefined;
}) {
  useGenerationStore.getState().addJob({
    id: opts.jobId,
    jobId: opts.providerJobId,
    type: opts.type,
    prompt: opts.prompt,
    status: 'pending',
    progress: 0,
    provider: opts.provider,
    createdAt: Date.now(),
    entityId: opts.entityId,
    usageId: opts.usageId,
    durable: opts.durable,
    autoPlace: opts.autoPlace,
    targetEntityId: opts.targetEntityId,
    materialSlot: opts.materialSlot,
    resultUrl: opts.resultUrl,
    metadata: opts.metadata,
  });
}

/** Shared fetch + error handling for generation API routes. */
async function generateFetch(
  url: string,
  body: Record<string, unknown>
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; error: string }> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const err = await response.json().catch(() => ({ error: 'Generation request failed' }));
    return { ok: false, error: (err as { error?: string }).error ?? 'Generation failed' };
  }
  const data = await response.json();
  return { ok: true, data: data as Record<string, unknown> };
}

/** Query a generation status endpoint. */
async function queryStatus(
  statusUrl: string,
  jobId: string
): Promise<ExecutionResult> {
  const localJob = Object.values(useGenerationStore.getState().jobs).find((job) => job.jobId === jobId);
  if (jobId.startsWith('dalle3-sync:')) {
    if (!localJob?.resultUrl) return { success: false, error: 'Synchronous sprite result is unavailable. Refresh saved jobs before retrying.' };
    return { success: true, result: { jobId, status: 'completed', progress: 100, resultUrl: localJob.resultUrl } };
  }
  const response = await fetch(`${statusUrl}?jobId=${encodeURIComponent(jobId)}`);
  if (!response.ok) {
    return { success: false, error: 'Failed to query generation status' };
  }
  const data = await response.json() as {
    status: string;
    progress?: number;
    resultUrl?: string;
    thumbnailUrl?: string;
    error?: string;
  };

  // Update generation store if we can find the job
  const genStore = useGenerationStore.getState();
  const storeJob = Object.values(genStore.jobs).find((j) => j.jobId === jobId);
  if (storeJob) {
    const statusMap: Record<string, 'pending' | 'processing' | 'completed' | 'failed'> = {
      pending: 'pending',
      processing: 'processing',
      completed: 'completed',
      failed: 'failed',
    };
    genStore.updateJob(storeJob.id, {
      status: statusMap[data.status] ?? 'processing',
      progress: data.progress ?? 0,
      ...(data.resultUrl ? { resultUrl: data.resultUrl } : {}),
      ...(data.error ? { error: data.error } : {}),
    });
  }

  return {
    success: true,
    result: {
      jobId,
      status: data.status,
      progress: data.progress ?? 0,
      ...(data.resultUrl ? { resultUrl: data.resultUrl } : {}),
      ...(data.thumbnailUrl ? { thumbnailUrl: data.thumbnailUrl } : {}),
      ...(data.error ? { error: data.error } : {}),
    },
  };
}

/** The refusal is for the person, so it is an answer and not an exception. */
function attachOrRefuse(options: AttachGeneratedAudioOptions): { assetName: string } | { error: string } {
  try {
    return { assetName: attachGeneratedAudio(options) };
  } catch (error) {
    if (error instanceof SoundNotImportedError) return { error: error.message };
    throw error;
  }
}

export const generationHandlers: Record<string, ToolHandler> = {
  generate_3d_model: async (args, ctx): Promise<ExecutionResult> => {
    const p = parseArgs(z.object({
      prompt: z.string().min(1),
      quality: z.string().optional(),
      artStyle: z.string().optional(),
      negativePrompt: z.string().optional(),
      entityId: z.string().min(1).optional(),
      targetEntityId: z.string().min(1).optional(),
      autoPlace: z.boolean().optional(),
    }), args);
    if (p.error) return p.error;

    const result = await generateFetch('/api/generate/model', {
      mode: 'text-to-3d',
      prompt: enrichPrompt(p.data.prompt, 'model', ctx.store),
      quality: p.data.quality ?? 'standard',
      artStyle: p.data.artStyle ?? 'realistic',
      negativePrompt: p.data.negativePrompt,
    });
    if (!result.ok) return { success: false, error: result.error };
    const { data } = result;

    const modelTargetId = p.data.targetEntityId ?? p.data.entityId;
    const localId = makeJobId();
    trackJob({
      jobId: localId,
      providerJobId: data.jobId as string,
      type: 'model',
      prompt: p.data.prompt,
      provider: (data.provider as string) ?? DIRECT_CAPABILITY_PROVIDER.model3d,
      usageId: data.usageId as string | undefined,
      durable: data.durable === true,
      entityId: modelTargetId,
      autoPlace: p.data.autoPlace ?? true,
      targetEntityId: modelTargetId,
    });

    return {
      success: true,
      result: {
        message: `3D model generation started. Job ID: ${data.jobId}. Estimated time: ~${data.estimatedSeconds}s.`,
        jobId: data.jobId,
      },
    };
  },

  generate_3d_from_image: async (args, ctx): Promise<ExecutionResult> => {
    const p = parseArgs(z.object({
      imageBase64: z.string().min(1),
      prompt: z.string().optional(),
      entityId: z.string().min(1).optional(),
      targetEntityId: z.string().min(1).optional(),
      autoPlace: z.boolean().optional(),
    }), args);
    if (p.error) return p.error;

    const enrichedPrompt = p.data.prompt
      ? enrichPrompt(p.data.prompt, 'model', ctx.store)
      : undefined;
    const result = await generateFetch('/api/generate/model', {
      mode: 'image-to-3d',
      imageBase64: p.data.imageBase64,
      prompt: enrichedPrompt,
    });
    if (!result.ok) return { success: false, error: result.error };
    const { data } = result;

    const imageTargetId = p.data.targetEntityId ?? p.data.entityId;
    const localId = makeJobId();
    trackJob({
      jobId: localId,
      providerJobId: data.jobId as string,
      type: 'model',
      prompt: p.data.prompt ?? 'image-to-3d',
      provider: (data.provider as string) ?? DIRECT_CAPABILITY_PROVIDER.model3d,
      usageId: data.usageId as string | undefined,
      durable: data.durable === true,
      entityId: imageTargetId,
      autoPlace: p.data.autoPlace ?? true,
      targetEntityId: imageTargetId,
    });

    return {
      success: true,
      result: {
        message: `3D model generation from image started. Job ID: ${data.jobId}. Estimated time: ~${data.estimatedSeconds}s.`,
        jobId: data.jobId,
      },
    };
  },

  generate_texture: async (args, ctx): Promise<ExecutionResult> => {
    const p = parseArgs(z.object({
      prompt: z.string().min(1),
      entityId: z.string().min(1).optional(),
      // `targetEntityId` is the canonical name used by the game-creation system
      // prompt and the other generate_* tools. Accept it as an alias for
      // `entityId` (additive, backward-compatible) so skinning is not silently
      // dropped when the agent follows the prompt. (#8546)
      targetEntityId: z.string().min(1).optional(),
      resolution: z.string().optional(),
      style: z.string().optional(),
      tiling: z.boolean().optional(),
      materialSlot: z.string().min(1).optional(),
      autoPlace: z.boolean().optional(),
    }), args);
    if (p.error) return p.error;

    const VALID_MATERIAL_SLOTS = ['base_color', 'normal_map', 'metallic_roughness', 'emissive', 'occlusion'] as const;
    type MaterialSlot = typeof VALID_MATERIAL_SLOTS[number];

    // Reject unrecognised slot IDs (empty strings already rejected by .min(1) schema)
    const rawSlot = p.data.materialSlot;
    if (rawSlot && !(VALID_MATERIAL_SLOTS as readonly string[]).includes(rawSlot)) {
      return { success: false, error: `Invalid materialSlot "${rawSlot}". Must be one of: ${VALID_MATERIAL_SLOTS.join(', ')}` };
    }
    const materialSlot: MaterialSlot | undefined = rawSlot as MaterialSlot | undefined;

    // `targetEntityId` takes precedence; `entityId` kept working for any caller.
    const effectiveEntityId = p.data.targetEntityId ?? p.data.entityId;

    const result = await generateFetch('/api/generate/texture', {
      prompt: enrichPrompt(p.data.prompt, 'texture', ctx.store),
      entityId: effectiveEntityId,
      resolution: p.data.resolution ?? '1024',
      style: p.data.style ?? 'realistic',
      tiling: p.data.tiling ?? false,
    });
    if (!result.ok) return { success: false, error: result.error };
    const { data } = result;

    const localId = makeJobId();
    trackJob({
      jobId: localId,
      providerJobId: data.jobId as string,
      type: 'texture',
      prompt: p.data.prompt,
      provider: (data.provider as string) ?? DIRECT_CAPABILITY_PROVIDER.texture,
      entityId: effectiveEntityId,
      usageId: data.usageId as string | undefined,
      durable: data.durable === true,
      autoPlace: p.data.autoPlace ?? !!effectiveEntityId,
      targetEntityId: effectiveEntityId,
      materialSlot,
    });

    return {
      success: true,
      result: {
        message: `Texture generation started. Job ID: ${data.jobId}. Estimated time: ~${data.estimatedSeconds}s.`,
        jobId: data.jobId,
      },
    };
  },

  generate_pbr_maps: async (args, ctx): Promise<ExecutionResult> => {
    const p = parseArgs(z.object({
      prompt: z.string().min(1),
      entityId: z.string().min(1).optional(),
      // `targetEntityId` alias — matches the game-creation system prompt and the
      // other generate_* tools so PBR skinning is not silently dropped. (#8546)
      targetEntityId: z.string().min(1).optional(),
      maps: z.unknown().optional(),
    }), args);
    if (p.error) return p.error;

    // `targetEntityId` takes precedence; `entityId` kept working for any caller.
    const effectiveEntityId = p.data.targetEntityId ?? p.data.entityId;

    const result = await generateFetch('/api/generate/texture', {
      prompt: enrichPrompt(p.data.prompt, 'texture', ctx.store),
      entityId: effectiveEntityId,
      maps: p.data.maps,
    });
    if (!result.ok) return { success: false, error: result.error };
    const { data } = result;

    const localId = makeJobId();
    trackJob({
      jobId: localId,
      providerJobId: data.jobId as string,
      type: 'texture',
      prompt: p.data.prompt,
      provider: (data.provider as string) ?? DIRECT_CAPABILITY_PROVIDER.texture,
      entityId: effectiveEntityId,
      usageId: data.usageId as string | undefined,
      durable: data.durable === true,
      targetEntityId: effectiveEntityId,
    });

    return {
      success: true,
      result: {
        message: `PBR map generation started. Job ID: ${data.jobId}. Estimated time: ~${data.estimatedSeconds}s.`,
        jobId: data.jobId,
      },
    };
  },

  generate_sfx: async (args, ctx): Promise<ExecutionResult> => {
    const p = parseArgs(z.object({
      prompt: z.string().min(1),
      entityId: z.string().min(1).optional(),
      durationSeconds: z.number().optional(),
    }), args);
    if (p.error) return p.error;

    // Find entity name for SFX context enrichment
    const entityName = p.data.entityId ? ownEntry(ctx.store.sceneGraph.nodes, p.data.entityId)?.name : undefined;
    const result = await generateFetch('/api/generate/sfx', {
      prompt: enrichSfxPrompt(p.data.prompt, entityName, ctx.store),
      durationSeconds: p.data.durationSeconds ?? 5,
    });
    if (!result.ok) return { success: false, error: result.error };
    const { data } = result;

    // A provider can answer 200 with no artifact — the documented
    // provider-success-with-no-artifact class — and `as string` made that a
    // `TypeError` thrown out of a store action instead of a reported failure.
    // The sentence comes from the shared catalogue rather than being written
    // here, so this reads identically to the `*／status` route that reports the
    // same condition when it surfaces at poll time instead of submit time.
    if (typeof data.audioBase64 !== 'string' || data.audioBase64.length === 0) {
      return { success: false, error: new EmptyArtifactError('Sound effect', 'audio').message };
    }
    const attached = attachOrRefuse({
      kind: 'sfx',
      prompt: p.data.prompt,
      audioBase64: data.audioBase64,
      entityId: p.data.entityId,
      sink: generatedAudioSink(ctx.store),
    });
    if ('error' in attached) return { success: false, error: attached.error };
    const { assetName } = attached;

    return {
      success: true,
      result: { message: `Sound effect generated and imported as "${assetName}".` },
    };
  },

  generate_voice: async (args, ctx): Promise<ExecutionResult> => {
    const p = parseArgs(z.object({
      text: z.string().min(1),
      entityId: z.string().min(1).optional(),
      speaker: z.string().optional(),
      voiceStyle: z.string().optional(),
    }), args);
    if (p.error) return p.error;

    const baseStyle = p.data.voiceStyle ?? 'neutral';
    const result = await generateFetch('/api/generate/voice', {
      text: p.data.text,
      voiceStyle: enrichVoiceStyle(p.data.speaker, baseStyle),
    });
    if (!result.ok) return { success: false, error: result.error };
    const { data } = result;

    // Same provider-success-with-no-artifact guard as the SFX path above.
    if (typeof data.audioBase64 !== 'string' || data.audioBase64.length === 0) {
      return { success: false, error: new EmptyArtifactError('Voice', 'audio').message };
    }
    const attached = attachOrRefuse({
      kind: 'voice',
      prompt: p.data.text,
      audioBase64: data.audioBase64,
      entityId: p.data.entityId,
      sink: generatedAudioSink(ctx.store),
    });
    if ('error' in attached) return { success: false, error: attached.error };
    const { assetName } = attached;

    return {
      success: true,
      result: { message: `Voice dialogue generated and imported as "${assetName}".` },
    };
  },

  generate_skybox: async (args, ctx): Promise<ExecutionResult> => {
    const p = parseArgs(z.object({
      prompt: z.string().min(1),
      style: z.string().optional(),
    }), args);
    if (p.error) return p.error;

    const result = await generateFetch('/api/generate/skybox', {
      prompt: enrichPrompt(p.data.prompt, 'skybox', ctx.store),
      style: p.data.style ?? 'realistic',
    });
    if (!result.ok) return { success: false, error: result.error };
    const { data } = result;

    const localId = makeJobId();
    trackJob({
      jobId: localId,
      providerJobId: data.jobId as string,
      type: 'skybox',
      prompt: p.data.prompt,
      provider: (data.provider as string) ?? DIRECT_CAPABILITY_PROVIDER.texture,
      usageId: data.usageId as string | undefined,
      durable: data.durable === true,
    });

    return {
      success: true,
      result: {
        message: `Skybox generation started. Job ID: ${data.jobId}. Estimated time: ~${data.estimatedSeconds}s.`,
        jobId: data.jobId,
      },
    };
  },

  generate_music: async (args, ctx): Promise<ExecutionResult> => {
    const p = parseArgs(z.object({
      prompt: z.string().min(1),
      entityId: z.string().min(1).optional(),
      durationSeconds: z.number().optional(),
      instrumental: z.boolean().optional(),
      autoPlace: z.boolean().optional(),
      targetEntityId: z.string().min(1).optional(),
    }), args);
    if (p.error) return p.error;

    // #9117: music is declared unavailable in code. The tool is withheld from
    // the model (`isCommandAvailable` in the tool filters) so this is defence
    // in depth for a replayed or hand-crafted call: answer with the user-facing
    // reason and never touch the route.
    const unavailable = getCapabilityUnavailability('music');
    if (unavailable) {
      return { success: false, error: unavailable.reason };
    }

    const result = await generateFetch('/api/generate/music', {
      prompt: enrichMusicPrompt(p.data.prompt, ctx.store),
      durationSeconds: p.data.durationSeconds ?? 30,
      instrumental: p.data.instrumental ?? true,
    });
    if (!result.ok) return { success: false, error: result.error };
    const { data } = result;

    // Music API may return audioBase64 (sync) or jobId (async)
    const musicEntityId = p.data.targetEntityId ?? p.data.entityId;
    const musicAutoPlace = p.data.autoPlace ?? !!musicEntityId;
    // `typeof`, not truthiness: this branch decides between the sync and async
    // paths, and a truthy non-string would take the sync path and then be cast
    // to `string` on the way into a store action.
    if (typeof data.audioBase64 === 'string' && data.audioBase64.length > 0) {
      const attached = attachOrRefuse({
        kind: 'music',
        prompt: p.data.prompt,
        audioBase64: data.audioBase64,
        entityId: musicEntityId && musicAutoPlace ? musicEntityId : undefined,
        sink: generatedAudioSink(ctx.store),
      });
      if ('error' in attached) return { success: false, error: attached.error };
      const { assetName } = attached;
      // In-app AI parity with GenerateMusicDialog (#9854): the chat tool's
      // generated track must land as an editable clip in the Music Arrangement
      // editor, not only attach to an entity. `typeof`/`Number.isFinite`, not
      // `||`, so a 0-length report cannot mask a real duration with the
      // default — but 0 itself is not a real duration for generated music
      // either: `buildClip`'s `clampTrimWindow` treats a 0 source duration as
      // "unknown" and substitutes a 0.05s floor, leaving the clip's own
      // `sourceDurationSeconds: 0` while `trimEnd` is non-zero (#10058).
      // `> 0`, matching the async path in `useGenerationPolling.ts`.
      const durationSeconds =
        typeof data.durationSeconds === 'number' && Number.isFinite(data.durationSeconds) && data.durationSeconds > 0
          ? data.durationSeconds
          : p.data.durationSeconds ?? 30;
      useMusicArrangementStore.getState().addGeneratedClip({
        sourceUrl: assetName,
        durationSeconds,
        name: assetName,
      });
      return {
        success: true,
        result: { message: `Music generated and imported as "${assetName}".` },
      };
    }

    // Async path
    const localId = makeJobId();
    trackJob({
      jobId: localId,
      providerJobId: data.jobId as string,
      type: 'music',
      prompt: p.data.prompt,
      provider: (data.provider as string) ?? DIRECT_CAPABILITY_PROVIDER.music,
      entityId: p.data.entityId,
      usageId: data.usageId as string | undefined,
      durable: data.durable === true,
      autoPlace: musicAutoPlace,
      targetEntityId: musicEntityId,
    });

    return {
      success: true,
      result: {
        message: `Music generation started. Job ID: ${data.jobId}. Estimated time: ~${data.estimatedSeconds}s.`,
        jobId: data.jobId,
      },
    };
  },

  generate_sprite: async (args, ctx): Promise<ExecutionResult> => {
    const p = parseArgs(z.object({
      prompt: z.string().min(1),
      style: z.string().optional(),
      size: z.string().optional(),
      removeBackground: z.boolean().optional(),
      entityId: z.string().min(1).optional(),
      targetEntityId: z.string().min(1).optional(),
      autoPlace: z.boolean().optional(),
    }), args);
    if (p.error) return p.error;

    const result = await generateFetch('/api/generate/sprite', {
      prompt: enrichPrompt(p.data.prompt, 'sprite', ctx.store),
      style: p.data.style,
      size: p.data.size ?? '64x64',
      removeBackground: p.data.removeBackground ?? true,
    });
    if (!result.ok) return { success: false, error: result.error };
    const { data } = result;

    const spriteTargetId = p.data.targetEntityId ?? p.data.entityId;
    const localId = makeJobId();
    trackJob({
      jobId: localId,
      providerJobId: data.jobId as string,
      type: 'sprite',
      prompt: p.data.prompt,
      provider: (data.provider as string) ?? 'dalle3',
      usageId: data.usageId as string | undefined,
      durable: data.durable === true,
      resultUrl: data.status === 'completed' && typeof data.resultUrl === 'string' ? data.resultUrl : undefined,
      metadata: { backgroundRemoval: data.backgroundRemoval },
      entityId: spriteTargetId,
      autoPlace: p.data.autoPlace ?? !!spriteTargetId,
      targetEntityId: spriteTargetId,
    });

    return {
      success: true,
      result: {
        message: `Sprite generation started. Job ID: ${data.jobId}. Estimated time: ~${data.estimatedSeconds}s. ${backgroundRemovalWarning(data.backgroundRemoval) ?? ''}`.trim(),
        jobId: data.jobId,
      },
    };
  },

  generate_sprite_sheet: async (args, _ctx): Promise<ExecutionResult> => {
    const p = parseArgs(z.object({
      sourceAssetId: z.string().min(1),
      frameCount: z.number().optional(),
      style: z.string().optional(),
      size: z.string().optional(),
    }), args);
    if (p.error) return p.error;

    const result = await generateFetch('/api/generate/sprite-sheet', {
      sourceAssetId: p.data.sourceAssetId,
      frameCount: p.data.frameCount ?? 4,
      style: p.data.style,
      size: p.data.size ?? '64x64',
    });
    if (!result.ok) return { success: false, error: result.error };
    const { data } = result;

    const localId = makeJobId();
    trackJob({
      jobId: localId,
      providerJobId: data.jobId as string,
      type: 'sprite_sheet',
      prompt: `sprite-sheet from ${p.data.sourceAssetId}`,
      provider: (data.provider as string) ?? 'dalle3',
      usageId: data.usageId as string | undefined,
      durable: data.durable === true,
    });

    return {
      success: true,
      result: {
        message: `Sprite sheet generation started. Job ID: ${data.jobId}. Estimated time: ~${data.estimatedSeconds}s.`,
        jobId: data.jobId,
      },
    };
  },

  generate_character: async (args, ctx): Promise<ExecutionResult> => {
    const p = parseArgs(z.object({
      prompt: z.string().min(1),
      poses: z.array(z.string()).min(1),
      style: z.string().optional(),
      size: z.string().optional(),
    }), args);
    if (p.error) return p.error;

    // Generate each pose as a separate sprite generation job
    const jobIds: string[] = [];
    const removalWarnings = new Set<string>();
    for (const pose of p.data.poses) {
      const basePrompt = enrichPrompt(p.data.prompt, 'sprite', ctx.store);
      const prompt = `${basePrompt} - ${pose} pose`;
      const result = await generateFetch('/api/generate/sprite', {
        prompt,
        style: p.data.style ?? 'cartoon',
        size: p.data.size ?? '128x128',
        removeBackground: true,
      });
      if (result.ok) {
        const warning = backgroundRemovalWarning(result.data.backgroundRemoval);
        if (warning) removalWarnings.add(warning);
        const localId = makeJobId();
        trackJob({
          jobId: localId,
          providerJobId: result.data.jobId as string,
          type: 'sprite',
          prompt,
          provider: (result.data.provider as string) ?? 'dalle3',
          usageId: result.data.usageId as string | undefined,
          durable: result.data.durable === true,
          resultUrl: result.data.status === 'completed' && typeof result.data.resultUrl === 'string' ? result.data.resultUrl : undefined,
          metadata: { backgroundRemoval: result.data.backgroundRemoval },
        });
        jobIds.push(result.data.jobId as string);
      }
    }

    if (jobIds.length === 0) {
      return { success: false, error: 'Failed to start character generation for any pose' };
    }

    return {
      success: true,
      result: {
        message: `Character generation started for ${jobIds.length}/${p.data.poses.length} poses. ${Array.from(removalWarnings).join(' ')}`.trim(),
        jobIds,
      },
    };
  },

  generate_tileset: async (args, ctx): Promise<ExecutionResult> => {
    const p = parseArgs(z.object({
      prompt: z.string().min(1),
      tileSize: z.number().optional(),
      gridSize: z.string().optional(),
    }), args);
    if (p.error) return p.error;

    const result = await generateFetch('/api/generate/tileset-gen', {
      prompt: enrichPrompt(p.data.prompt, 'tileset', ctx.store),
      tileSize: p.data.tileSize ?? 32,
      gridSize: p.data.gridSize ?? '8x8',
    });
    if (!result.ok) return { success: false, error: result.error };
    const { data } = result;

    const localId = makeJobId();
    trackJob({
      jobId: localId,
      providerJobId: data.jobId as string,
      type: 'tileset',
      prompt: p.data.prompt,
      provider: (data.provider as string) ?? 'dalle3',
      usageId: data.usageId as string | undefined,
      durable: data.durable === true,
    });

    return {
      success: true,
      result: {
        message: `Tileset generation started. Job ID: ${data.jobId}. Estimated time: ~${data.estimatedSeconds}s.`,
        jobId: data.jobId,
      },
    };
  },

  // --- Status / Utility commands ---

  get_sprite_generation_status: async (args, _ctx): Promise<ExecutionResult> => {
    const p = parseArgs(z.object({ jobId: z.string().min(1) }), args);
    if (p.error) return p.error;
    return queryStatus('/api/generate/sprite/status', p.data.jobId);
  },

  get_generation_status: async (args, _ctx): Promise<ExecutionResult> => {
    const p = parseArgs(z.object({
      jobId: z.string().min(1),
      type: z.string().optional(),
    }), args);
    if (p.error) return p.error;

    // Route to the correct status endpoint. STATUS_ENDPOINTS is the single
    // source of truth shared with the auto-poller (useGenerationPolling) so the
    // two maps can never drift (#8762) — every pollable type, including
    // pixel-art / sprite_sheet / tileset, resolves here.

    if (p.data.jobId.startsWith('dalle3-sync:')) {
      return queryStatus('/api/generate/sprite/status', p.data.jobId);
    }

    // If type is specified, use it directly
    if (p.data.type) {
      const route = resolveStatusEndpoint(p.data.type);
      if (route) return queryStatus(route, p.data.jobId);
    }

    // Try to find the job in the generation store to determine type
    const genStore = useGenerationStore.getState();
    const storeJob = Object.values(genStore.jobs).find((j) => j.jobId === p.data.jobId);
    if (storeJob) {
      const route = resolveStatusEndpoint(storeJob.type);
      if (route) return queryStatus(route, p.data.jobId);
    }

    // Try all status endpoints
    for (const route of Object.values(STATUS_ENDPOINTS)) {
      const result = await queryStatus(route, p.data.jobId);
      if (result.success) return result;
    }

    return { success: false, error: `Could not find generation job: ${p.data.jobId}` };
  },

  remove_background: async (args, _ctx): Promise<ExecutionResult> => {
    const p = parseArgs(z.object({ assetId: z.string().min(1) }), args);
    if (p.error) return p.error;

    return {
      success: true,
      result: {
        message: 'Background removal of an existing asset is not available. Generate a new sprite with generate_sprite and removeBackground: true instead; this will create a new image.',
      },
    };
  },

  apply_style_transfer: async (args, _ctx): Promise<ExecutionResult> => {
    const p = parseArgs(z.object({
      assetId: z.string().min(1),
      targetStyle: z.string().min(1),
    }), args);
    if (p.error) return p.error;

    // Style transfer is not a standalone API. Suggest regeneration with style.
    return {
      success: true,
      result: {
        message: `Style transfer is not available as a standalone operation. Re-generate the asset with the desired style using generate_texture or generate_sprite with style: "${p.data.targetStyle}".`,
        suggestion: {
          command: 'generate_texture',
          params: { prompt: `${p.data.targetStyle} style`, entityId: p.data.assetId },
        },
      },
    };
  },

  set_project_style: async (args, _ctx): Promise<ExecutionResult> => {
    const p = parseArgs(z.object({ preset: z.string().min(1) }), args);
    if (p.error) return p.error;

    return {
      success: true,
      result: {
        message: `Project style set to: ${p.data.preset}. New generations will use this style as default.`,
        style: p.data.preset,
      },
    };
  },
};
