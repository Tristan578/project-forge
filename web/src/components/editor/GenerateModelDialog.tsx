'use client';

import { useState, useCallback, useId } from 'react';
import { X, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { useUserStore } from '@/stores/userStore';
import { GenerationProgress } from '@/components/ui/GenerationProgress';
import { useDialogA11y } from '@/hooks/useDialogA11y';
import { useAIGeneration } from '@/hooks/useAIGeneration';
import { useGenerationGate } from '@/hooks/useGenerationGate';
import { makeJobId, trackJob } from '@/lib/chat/handlers/generationHandlers';
import { GenerationUnavailableNotice } from './GenerationUnavailableNotice';

interface GenerateModelDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

type ArtStyle = 'realistic' | 'cartoon' | 'low-poly' | 'pbr';
type Quality = 'standard' | 'high';
type PolyBudget = '10k' | '30k' | '50k' | '100k';

const POLY_BUDGET_LABELS: Record<PolyBudget, string> = {
  '10k': '10K (Mobile-friendly)',
  '30k': '30K (Standard)',
  '50k': '50K (High detail)',
  '100k': '100K (Maximum detail)',
};

export function GenerateModelDialog({ isOpen, onClose }: GenerateModelDialogProps) {
  // useId, not literal ids: the panel can mount more than once, and a
  // repeated id sends the second <label for> to the first panel's control.
  const baseId = useId();
  const fieldId = (key: string) => `${baseId}-${key}`;
  const [prompt, setPrompt] = useState('');
  const [artStyle, setArtStyle] = useState<ArtStyle>('realistic');
  const [quality, setQuality] = useState<Quality>('standard');
  const [polyBudget, setPolyBudget] = useState<PolyBudget>('30k');
  const [negativePrompt, setNegativePrompt] = useState('');
  const { execute, cancel, isLoading: isSubmitting } = useAIGeneration({
    onError: (msg) => toast.error(msg),
  });

  const tokenBalance = useUserStore((s) => s.tokenBalance);
  const dialogRef = useDialogA11y(onClose);

  const tokenCost = quality === 'standard' ? 100 : 200;
  // Capability gate (#9117): blocked only on a positive "unavailable" report.
  const gate = useGenerationGate('model-generation');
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
      const response = await fetch('/api/generate/model', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: prompt.trim(),
          mode: 'text-to-3d',
          quality,
          artStyle,
          negativePrompt: negativePrompt.trim() || undefined,
          polyBudget,
        }),
        signal,
      });

      if (!response.ok) {
        const err = await response.json();
        throw new Error(err.error ?? 'Generation failed');
      }

      // The model arrives later: without a job, nothing asks for it and nothing puts it in the scene.
      const data = await response.json();
      trackJob({
        jobId: makeJobId(),
        providerJobId: data.jobId,
        type: 'model',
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
      setNegativePrompt('');
    }
  }, [canSubmit, execute, prompt, quality, artStyle, negativePrompt, polyBudget, onClose]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="generate-model-dialog-title" aria-describedby={gate.blocked ? 'generate-model-unavailable' : undefined}
        className="w-full max-w-md rounded-lg bg-zinc-900 shadow-xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-zinc-700 px-4 py-3">
          <div className="flex items-center gap-2">
            <Sparkles size={16} className="text-purple-400" />
            <h2 id="generate-model-dialog-title" className="text-base font-semibold text-zinc-100">Generate 3D Model</h2>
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
          {gate.blocked && <GenerationUnavailableNotice id="generate-model-unavailable" reason={gate.reason} unprovisionable={gate.unprovisionable} byokConfigurable={gate.byokConfigurable} />}
          {/* Prompt */}
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-300">
              Prompt <span className="text-zinc-400">(3-500 chars)</span>
            </label>
            <textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              disabled={isSubmitting || gate.blocked}
              placeholder="A medieval wooden treasure chest with iron bands and ornate lock"
              className="h-20 w-full resize-none rounded border border-zinc-700 bg-zinc-800 px-3 py-2 text-sm text-zinc-200 outline-none focus:border-blue-500 disabled:opacity-50"
            />
            <div className="mt-1 text-right text-[10px] text-zinc-400">
              {prompt.length}/500
            </div>
          </div>

          {/* Art Style */}
          <div>
            <label htmlFor={fieldId('art-style')} className="mb-1 block text-xs font-medium text-zinc-300">Art Style</label>
            <select
              id={fieldId('art-style')}
              value={artStyle}
              onChange={(e) => setArtStyle(e.target.value as ArtStyle)}
              disabled={isSubmitting || gate.blocked}
              className="w-full rounded border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-sm text-zinc-200 outline-none focus:border-blue-500 disabled:opacity-50"
            >
              <option value="realistic">Realistic</option>
              <option value="cartoon">Cartoon</option>
              <option value="low-poly">Low Poly</option>
              <option value="pbr">PBR</option>
            </select>
          </div>

          {/* Quality */}
          <div>
            <label htmlFor={fieldId('quality')} className="mb-1 block text-xs font-medium text-zinc-300">Quality</label>
            <select
              id={fieldId('quality')}
              value={quality}
              onChange={(e) => setQuality(e.target.value as Quality)}
              disabled={isSubmitting || gate.blocked}
              className="w-full rounded border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-sm text-zinc-200 outline-none focus:border-blue-500 disabled:opacity-50"
            >
              <option value="standard">Standard (100 tokens)</option>
              <option value="high">High (200 tokens)</option>
            </select>
          </div>

          {/* Poly Budget */}
          <div>
            <label htmlFor={fieldId('poly-budget')} className="mb-1 block text-xs font-medium text-zinc-300">Poly Budget</label>
            <select
              id={fieldId('poly-budget')}
              value={polyBudget}
              onChange={(e) => setPolyBudget(e.target.value as PolyBudget)}
              disabled={isSubmitting || gate.blocked}
              className="w-full rounded border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-sm text-zinc-200 outline-none focus:border-blue-500 disabled:opacity-50"
            >
              {(Object.entries(POLY_BUDGET_LABELS) as [PolyBudget, string][]).map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </div>

          {/* Negative Prompt */}
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-300">
              Negative Prompt <span className="text-zinc-400">(optional)</span>
            </label>
            <input
              type="text"
              value={negativePrompt}
              onChange={(e) => setNegativePrompt(e.target.value)}
              disabled={isSubmitting || gate.blocked}
              placeholder="What to avoid"
              className="w-full rounded border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-sm text-zinc-200 outline-none focus:border-blue-500 disabled:opacity-50"
            />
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

        {/* Submission progress — shown while the API call is in flight */}
        {isSubmitting && (
          <div className="px-4 pb-3">
            <GenerationProgress operation="model" />
          </div>
        )}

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
            disabled={!canSubmit} aria-describedby={gate.blocked ? 'generate-model-unavailable' : undefined}
            className="flex-1 rounded bg-purple-600 px-4 py-2 text-sm font-medium text-white hover:bg-purple-500 disabled:opacity-50 disabled:hover:bg-purple-600"
          >
            {isSubmitting ? 'Starting...' : 'Generate'}
          </button>
        </div>
      </div>
    </div>
  );
}
