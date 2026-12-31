'use client';

import { useState, useCallback, useId } from 'react';
import { X, Sparkles, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { useUserStore } from '@/stores/userStore';
import { useEditorStore } from '@/stores/editorStore';
import { useDialogA11y } from '@/hooks/useDialogA11y';
import { useAIGeneration } from '@/hooks/useAIGeneration';
import { useGenerationGate } from '@/hooks/useGenerationGate';
import { makeJobId, trackJob } from '@/lib/chat/handlers/generationHandlers';
import { TEXTURE_MAPS, toGenerateMaps } from '@/lib/generate/textureMaps';
import { GenerationUnavailableNotice } from './GenerationUnavailableNotice';

interface GenerateTextureDialogProps {
  isOpen: boolean;
  onClose: () => void;
  entityId: string;
}

type Resolution = '1024' | '2048';
type TextureStyle = 'realistic' | 'stylized' | 'cartoon';

export function GenerateTextureDialog({ isOpen, onClose, entityId }: GenerateTextureDialogProps) {
  // useId, not literal ids: the panel can mount more than once, and a
  // repeated id sends the second <label for> to the first panel's control.
  const baseId = useId();
  const fieldId = (key: string) => `${baseId}-${key}`;
  const [prompt, setPrompt] = useState('');
  const [resolution, setResolution] = useState<Resolution>('1024');
  const [style, setStyle] = useState<TextureStyle>('realistic');
  const [tiling, setTiling] = useState(true);
  const [maps, setMaps] = useState({
    albedo: true,
    normal: true,
    metallic_roughness: true,
    emissive: false,
    ao: true,
  });
  const chosenMaps = TEXTURE_MAPS.filter((map) => maps[map]);
  const { execute, cancel, isLoading: isSubmitting } = useAIGeneration({
    onError: (msg) => toast.error(msg),
  });

  const tokenBalance = useUserStore((s) => s.tokenBalance);
  const primaryName = useEditorStore((s) => s.primaryName);
  const dialogRef = useDialogA11y(onClose);

  const tokenCost = 30;
  // Capability gate (#9117): blocked only on a positive "unavailable" report.
  const gate = useGenerationGate('texture-generation');
  const canSubmit =
    // `blocked` is false until the first /api/capabilities body lands, so
    // without this a permanently-unavailable capability presented a live
    // Generate button with no notice beside it (#9725 p8).
    !gate.loading &&
    !gate.blocked &&
    prompt.trim().length >= 3 &&
    prompt.trim().length <= 500 &&
    chosenMaps.length > 0 &&
    !isSubmitting &&
    tokenBalance !== null &&
    tokenBalance.total >= tokenCost;

  const handleSubmit = useCallback(async () => {
    if (!canSubmit) return;

    const result = await execute(async (signal) => {
      const response = await fetch('/api/generate/texture', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: prompt.trim(),
          resolution,
          generateMaps: toGenerateMaps(chosenMaps),
          style,
          tiling,
          entityId,
        }),
        signal,
      });

      if (!response.ok) {
        const err = await response.json();
        throw new Error(err.error ?? 'Generation failed');
      }

      // The maps arrive later: without a job, nothing asks for them and nothing puts them on.
      const data = await response.json();
      trackJob({
        jobId: makeJobId(),
        providerJobId: data.jobId,
        type: 'texture',
        prompt: prompt.trim(),
        provider: data.provider,
        usageId: data.usageId,
        durable: data.durable === true,
        entityId,
        targetEntityId: entityId,
        autoPlace: true,
        metadata: { maps: chosenMaps },
      });
      return true;
    });

    if (result) {
      onClose();
      setPrompt('');
    }
  }, [canSubmit, execute, prompt, resolution, chosenMaps, style, tiling, entityId, onClose]);

  const handleClose = useCallback(() => {
    cancel();
    onClose();
  }, [cancel, onClose]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="generate-texture-dialog-title" aria-describedby={gate.blocked ? 'generate-texture-unavailable' : undefined}
        className="w-full max-w-md rounded-lg bg-zinc-900 shadow-xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-zinc-700 px-4 py-3">
          <div className="flex items-center gap-2">
            <Sparkles size={16} className="text-purple-400" />
            <h2 id="generate-texture-dialog-title" className="text-base font-semibold text-zinc-100">Generate Texture</h2>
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
          {gate.blocked && <GenerationUnavailableNotice id="generate-texture-unavailable" reason={gate.reason} unprovisionable={gate.unprovisionable} byokConfigurable={gate.byokConfigurable} />}
          {/* Prompt */}
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-300">
              Prompt <span className="text-zinc-400">(3-500 chars)</span>
            </label>
            <textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              disabled={isSubmitting || gate.blocked}
              placeholder="Weathered red brick wall with moss"
              className="h-20 w-full resize-none rounded border border-zinc-700 bg-zinc-800 px-3 py-2 text-sm text-zinc-200 outline-none focus:border-blue-500 disabled:opacity-50"
            />
            <div className="mt-1 text-right text-[10px] text-zinc-400">
              {prompt.length}/500
            </div>
          </div>

          {/* Resolution */}
          <div>
            <label htmlFor={fieldId('resolution')} className="mb-1 block text-xs font-medium text-zinc-300">Resolution</label>
            <select
              id={fieldId('resolution')}
              value={resolution}
              onChange={(e) => setResolution(e.target.value as Resolution)}
              disabled={isSubmitting || gate.blocked}
              className="w-full rounded border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-sm text-zinc-200 outline-none focus:border-blue-500 disabled:opacity-50"
            >
              <option value="1024">1024x1024</option>
              <option value="2048">2048x2048</option>
            </select>
          </div>

          {/* Style */}
          <div>
            <label htmlFor={fieldId('style')} className="mb-1 block text-xs font-medium text-zinc-300">Style</label>
            <select
              id={fieldId('style')}
              value={style}
              onChange={(e) => setStyle(e.target.value as TextureStyle)}
              disabled={isSubmitting || gate.blocked}
              className="w-full rounded border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-sm text-zinc-200 outline-none focus:border-blue-500 disabled:opacity-50"
            >
              <option value="realistic">Realistic</option>
              <option value="stylized">Stylized</option>
              <option value="cartoon">Cartoon</option>
            </select>
          </div>

          {/* Tiling */}
          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id="tiling"
              checked={tiling}
              onChange={(e) => setTiling(e.target.checked)}
              disabled={isSubmitting || gate.blocked}
              className="h-3.5 w-3.5 rounded border-zinc-600 bg-zinc-800 text-blue-500 focus:ring-1 focus:ring-blue-500 focus:ring-offset-0"
            />
            <label htmlFor="tiling" className="text-xs text-zinc-300">
              Seamless tiling
            </label>
          </div>

          {/* Maps to generate */}
          <div>
            <label className="mb-2 block text-xs font-medium text-zinc-300">Maps to generate</label>
            <div className="space-y-2">
              {[
                { key: 'albedo' as const, label: 'Albedo' },
                { key: 'normal' as const, label: 'Normal' },
                { key: 'metallic_roughness' as const, label: 'Metallic/Roughness' },
                { key: 'emissive' as const, label: 'Emissive' },
                { key: 'ao' as const, label: 'AO' },
              ].map(({ key, label }) => (
                <div key={key} className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    id={key}
                    checked={maps[key]}
                    onChange={(e) => setMaps({ ...maps, [key]: e.target.checked })}
                    disabled={isSubmitting || gate.blocked}
                    className="h-3.5 w-3.5 rounded border-zinc-600 bg-zinc-800 text-blue-500 focus:ring-1 focus:ring-blue-500 focus:ring-offset-0"
                  />
                  <label htmlFor={key} className="text-xs text-zinc-300">
                    {label}
                  </label>
                </div>
              ))}
            </div>
          </div>

          {/* Target entity */}
          <div className="rounded border border-zinc-800 bg-zinc-850 p-2 text-xs text-zinc-400">
            {/* eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- a blank primary entity name is unset; falls back to a display placeholder */}
            Apply to: <span className="font-medium text-zinc-300">{primaryName || 'Selected entity'}</span>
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
            disabled={!canSubmit} aria-describedby={gate.blocked ? 'generate-texture-unavailable' : undefined}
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
