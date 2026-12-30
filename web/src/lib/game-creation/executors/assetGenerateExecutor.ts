import { z } from 'zod';
import type { ExecutorDefinition, ExecutorContext, ExecutorResult } from '../types';
import { FALLBACK_SCHEMA } from '../types';
import { makeStepError, failResult, successResult } from './shared';

// Keep planned SFX durations compatible with the existing standalone route.
const SFX_MIN_SECONDS = 0.5;
const SFX_MAX_SECONDS = 22;

const inputSchema = z.object({
  type: z.enum(['3d-model', 'texture', 'sound', 'music', 'voice', 'sprite']),
  description: z.string().min(1).max(500),
  entityRef: z.string().optional(),
  /** The object that `entityRef` names, by the id it was planned with. */
  entityId: z.string().min(1).optional(),
  styleDirective: z.string().max(500),
  priority: z.enum(['required', 'nice-to-have']),
  fallback: z.string(),
  maxRetries: z.number().int().min(0).max(5).optional(),
  optional: z.boolean().optional(),
  durationSeconds: z.number().min(SFX_MIN_SECONDS).max(SFX_MAX_SECONDS).optional(),
});

/**
 * Makes the sounds of a plan (#10035). The other types remain unavailable until the pipeline
 * can put them on an object, and pay for them within its reservation (#9808).
 */
export const assetGenerateExecutor: ExecutorDefinition = {
  name: 'asset_generate',
  inputSchema,
  userFacingErrorMessage:
    'Asset generation is not available in game creation yet. Select Start Over to change your request. You can add assets manually in the editor.',

  async execute(
    input: Record<string, unknown>,
    ctx: ExecutorContext,
  ): Promise<ExecutorResult> {
    const parsed = inputSchema.safeParse(input);
    if (!parsed.success) {
      return failResult(
        makeStepError('INVALID_INPUT', parsed.error.message, this.userFacingErrorMessage),
      );
    }

    const { type, fallback, description, durationSeconds, entityId, entityRef } = parsed.data;
    const fallbackParsed = FALLBACK_SCHEMA.safeParse(fallback);
    if (!fallbackParsed.success) {
      return failResult(
        makeStepError(
          'INVALID_FALLBACK',
          `Fallback value is invalid: ${fallbackParsed.error.message}`,
          this.userFacingErrorMessage,
        ),
      );
    }

    if (ctx.signal.aborted) {
      return failResult(
        makeStepError('CANCELLED', 'Asset generation was cancelled.', 'Asset generation was cancelled.'),
      );
    }

    if (type === 'sound' && ctx.generateSound && ctx.stepId) {
      // An object holds one sound: a second one would take the place of the first, unheard.
      const hasSound = ctx.resolveStepOutputs(this.name).some((output) => output.entityId === entityId);
      const object = entityId && !hasSound ? entityId : undefined;
      try {
        const sound = await ctx.generateSound({ stepId: ctx.stepId, prompt: description, durationSeconds, entityId: object });
        if (object) return successResult({ ...sound, entityId: object });
        const why = !entityRef ? 'It is for no object'
          : entityId ? `"${entityRef}" already has a sound` : `No object is called "${entityRef}"`;
        return successResult({ ...sound, warning: `${why}, so the sound "${description}" is only in the Assets panel.` });
      } catch (error) {
        // Cancelled before anything was charged: the runner ends the build as cancelled, not failed.
        if (error instanceof Error && error.name === 'AbortError') throw error;
        const reason = error instanceof Error ? error.message : String(error);
        return {
          // Never retried: what the attempt cost is not known here, and a step pays once.
          ...failResult(makeStepError('SOUND_NOT_GENERATED', reason, `The sound "${description}" is missing: ${reason}`)),
          output: { assetType: type, fallbackAssetId: fallbackParsed.data },
        };
      }
    }

    // A fallback identifier is only a suggestion: nothing was generated or
    // attached. Failure stops required steps and skips optional ones without
    // counting this step as completed in reservation settlement.
    return {
      ...failResult(
        makeStepError(
          'ASSET_GENERATION_UNAVAILABLE',
          `The ${type} adapter requires artifact delivery and reservation-aware billing.`,
          this.userFacingErrorMessage,
        ),
      ),
      output: {
        unsupported: true,
        pending: true,
        assetType: type,
        fallbackAssetId: fallbackParsed.data,
      },
    };
  },
};
