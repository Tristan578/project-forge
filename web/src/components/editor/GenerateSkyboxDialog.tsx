'use client';

import { useState, useCallback, useId } from 'react';
import { X, Sparkles, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { useUserStore } from '@/stores/userStore';
import { useDialogA11y } from '@/hooks/useDialogA11y';
import { useAIGeneration } from '@/hooks/useAIGeneration';
import { useGenerationGate } from '@/hooks/useGenerationGate';
import { makeJobId, trackJob } from '@/lib/chat/handlers/generationHandlers';
import { GenerationUnavailableNotice } from './GenerationUnavailableNotice';

interface GenerateSkyboxDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

type SkyboxStyle = 'realistic' | 'fantasy' | 'sci-fi' | 'cartoon';

export function GenerateSkyboxDialog({ isOpen, onClose }: GenerateSkyboxDialogProps) {
  // useId, not literal ids: the panel can mount more than once, and a
  // repeated id sends the second <label for> to the first panel's control.
  const baseId = useId();
  const fieldId = (key: string) => `${baseId}-${key}`;
  const [prompt, setPrompt] = useState('');
  const [style, setStyle] = useState<SkyboxStyle>('realistic');
  const { execute, cancel, isLoading: isSubmitting } = useAIGeneration({
    onError: (msg) => toast.error(msg),
  });

  const tokenBalance = useUserStore((s) => s.tokenBalance);
  const dialogRef = useDialogA11y(onClose);

  const tokenCost = 50;
  // Capability gate (#9117): skybox is served by the Meshy texture pipeline.
  const gate = useGenerationGate('texture-generation');
  const canSubmit =
    // `blocked` is false until the first /api/capabilities body lands, so
    // without this a permanently-unavailable capability presented a live
    // Generate button with no notice beside it (#9725 p8).
    !gate.loading &&
    !gate.blocked &&
    prompt.trim().length >= 3 &&
    prompt.trim().length <= 500 &&
    !isSubmitting &&
    tokenBalance !== null &&
    tokenBalance.total >= tokenCost;

  const handleClose = useCallback(() => {
    cancel();
    onClose();
  }, [cancel, onClose]);

  const handleSubmit = useCallback(async () => {
    if (!canSubmit) return;

    const result = await execute(async (signal) => {
      const response = await fetch('/api/generate/skybox', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: prompt.trim(),
          style,
        }),
        signal,
      });

      if (!response.ok) {
        const err = await response.json();
        throw new Error(err.error ?? 'Generation failed');
      }

      // The skybox arrives later: without a job, nothing asks for it and nothing puts it in the scene.
      const data = await response.json();
      trackJob({
        jobId: makeJobId(),
        providerJobId: data.jobId,
        type: 'skybox',
        prompt: prompt.trim(),
        provider: data.provider,
        usageId: data.usageId,
        durable: data.durable === true,
        autoPlace: true,
      });
      return true;
    });

    if (result) {
      onClose();
      setPrompt('');
    }
  }, [canSubmit, execute, prompt, style, onClose]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="generate-skybox-dialog-title" aria-describedby={gate.blocked ? 'generate-skybox-unavailable' : undefined}
        className="w-full max-w-md rounded-lg bg-zinc-900 shadow-xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-zinc-700 px-4 py-3">
          <div className="flex items-center gap-2">
            <Sparkles size={16} className="text-purple-400" />
            <h2 id="generate-skybox-dialog-title" className="text-base font-semibold text-zinc-100">Generate Skybox</h2>
          </div>
          <button
            onClick={handleClose}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <div className="space-y-4 p-4">
          {gate.blocked && <GenerationUnavailableNotice id="generate-skybox-unavailable" reason={gate.reason} unprovisionable={gate.unprovisionable} byokConfigurable={gate.byokConfigurable} />}
          {/* Prompt */}
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-300">
              Prompt <span className="text-zinc-400">(3-500 chars)</span>
            </label>
            <textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              disabled={isSubmitting || gate.blocked}
              placeholder="Alien planet with twin suns and purple sky"
              className="h-20 w-full resize-none rounded border border-zinc-700 bg-zinc-800 px-3 py-2 text-sm text-zinc-200 outline-none focus:border-blue-500 disabled:opacity-50"
            />
            <div className="mt-1 text-right text-[10px] text-zinc-400">
              {prompt.length}/500
            </div>
          </div>

          {/* Style */}
          <div>
            <label htmlFor={fieldId('style')} className="mb-1 block text-xs font-medium text-zinc-300">Style</label>
            <select
              id={fieldId('style')}
              value={style}
              onChange={(e) => setStyle(e.target.value as SkyboxStyle)}
              disabled={isSubmitting || gate.blocked}
              className="w-full rounded border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-sm text-zinc-200 outline-none focus:border-blue-500 disabled:opacity-50"
            >
              <option value="realistic">Realistic</option>
              <option value="fantasy">Fantasy</option>
              <option value="sci-fi">Sci-Fi</option>
              <option value="cartoon">Cartoon</option>
            </select>
          </div>

          {/* Token cost display */}
          <div className="flex items-center justify-between border-t border-zinc-800 pt-3 text-xs">
            <span className="text-zinc-400">Token cost:</span>
            <span className="font-semibold text-zinc-200">{tokenCost}</span>
          </div>
          <div className="flex items-center justify-between text-xs">
            <span className="text-zinc-400">Your balance:</span>
            <span className="font-semibold text-zinc-200">
              {tokenBalance?.total ?? 0}
            </span>
          </div>
        </div>

        {/* Footer */}
        <div className="flex gap-2 border-t border-zinc-700 px-4 py-3">
          <button
            onClick={handleClose}
            className="flex-1 rounded bg-zinc-800 px-4 py-2 text-sm font-medium text-zinc-300 hover:bg-zinc-700"
          >
            Cancel
          </button>
          <button
            onClick={handleSubmit}
            disabled={!canSubmit} aria-describedby={gate.blocked ? 'generate-skybox-unavailable' : undefined}
            aria-busy={isSubmitting}
            className="flex flex-1 items-center justify-center gap-2 rounded bg-purple-600 px-4 py-2 text-sm font-medium text-white hover:bg-purple-500 disabled:opacity-50 disabled:hover:bg-purple-600"
          >
            {isSubmitting ? (
              <>
                <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                Submitting...
              </>
            ) : (
              'Generate'
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
