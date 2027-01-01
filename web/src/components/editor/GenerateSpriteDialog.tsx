'use client';

import { useState, useCallback, useId } from 'react';
import { X, Sparkles, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { backgroundRemovalWarning } from '@/lib/generation/backgroundRemoval';
import { useUserStore } from '@/stores/userStore';
import { useEditorStore } from '@/stores/editorStore';
import { useGenerationStore } from '@/stores/generationStore';
import { useDialogA11y } from '@/hooks/useDialogA11y';
import { useAIGeneration } from '@/hooks/useAIGeneration';
import { resolveSpriteProvider, SPRITE_PROVIDER_KEY, spriteTokenCost } from '@/lib/config/providers';
import { useGenerationGate } from '@/hooks/useGenerationGate';
import { GenerationUnavailableNotice } from './GenerationUnavailableNotice';
import { TOKEN_COSTS } from '@/lib/tokens/pricing';

interface GenerateSpriteDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

import type { SpriteStyle } from '@/lib/config/providers';
type SpriteSize = '32x32' | '64x64' | '128x128' | '256x256' | '512x512' | '1024x1024';
type TabType = 'single' | 'sheet' | 'tileset';

export function GenerateSpriteDialog({ isOpen, onClose }: GenerateSpriteDialogProps) {
  // useId, not literal ids: the panel can mount more than once, and a
  // repeated id sends the second <label for> to the first panel's control.
  const baseId = useId();
  const fieldId = (key: string) => `${baseId}-${key}`;
  const [activeTab, setActiveTab] = useState<TabType>('single');
  const [prompt, setPrompt] = useState('');
  const [style, setStyle] = useState<SpriteStyle>('pixel-art');
  const [size, setSize] = useState<SpriteSize>('64x64');
  const [frameCount, setFrameCount] = useState(4);
  const [tileSize, setTileSize] = useState<16 | 32 | 48 | 64>(32);
  const [gridSize, setGridSize] = useState<'4x4' | '8x8' | '16x16'>('8x8');
  const { execute, cancel, isLoading: isSubmitting } = useAIGeneration({
    onError: (msg) => toast.error(msg),
  });

  const tokenBalance = useUserStore((s) => s.tokenBalance);
  const addJob = useGenerationStore((s) => s.addJob);
  const dialogRef = useDialogA11y(onClose);

  // Single-sprite price follows the provider the request will resolve to, via
  // the same helper the route charges from (#9741). It was a flat 15, which is
  // neither provider's price: a 10-14 balance was refused on a pixel-art
  // request the server charges 10 for, and a 15-19 balance submitted a DALL-E
  // request the server then rejected for 20. Sheet and tileset already match
  // TOKEN_COSTS (15/frame, 50) and are unchanged.
  const tokenCost =
    activeTab === 'single'
      ? spriteTokenCost(style)
      : activeTab === 'sheet'
        ? frameCount * TOKEN_COSTS.sprite_sheet_cost_per_frame
        : TOKEN_COSTS.tileset_generation;
  // Capability gate (#9117): blocked only on a positive "unavailable" report.
  const gate = useGenerationGate('sprite-generation', activeTab === 'single' ? SPRITE_PROVIDER_KEY[resolveSpriteProvider(style)] : 'replicate');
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

    const projectId = useEditorStore.getState().projectId ?? null;
    const result = await execute(async (signal) => {
      let endpoint = '';
      let body: Record<string, unknown> = {};

      if (activeTab === 'single') {
        endpoint = '/api/generate/sprite';
        body = {
          prompt: prompt.trim(),
          style,
          size,
          removeBackground: true,
        };
      } else if (activeTab === 'sheet') {
        endpoint = '/api/generate/sprite-sheet';
        body = {
          prompt: prompt.trim(),
          frameCount,
          style,
          size: size.split('x')[0] + 'x' + size.split('x')[0], // Force square
        };
      } else {
        endpoint = '/api/generate/tileset-gen';
        body = {
          prompt: prompt.trim(),
          tileSize,
          gridSize,
        };
      }

      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      });

      if (!response.ok) {
        const err = await response.json();
        throw new Error(err.error ?? 'Generation failed');
      }

      const data = await response.json();

      // A synchronously completed generation (the DALL-E sprite path) returns
      // the finished image in the response body as `resultUrl` and a short,
      // non-pollable jobId (#9734). Carry that `resultUrl` onto the job so the
      // poller imports it directly instead of round-tripping a (possibly
      // multi-MB base64) data URL through the status-poll query string. The job
      // is still queued as `pending` so `useGenerationPolling` picks it up on
      // the next render; its immediate poll short-circuits on the inline result.
      const inlineResultUrl =
        data.status === 'completed' && typeof data.resultUrl === 'string'
          ? data.resultUrl
          : undefined;

      // Add job to generation store
      addJob({
        projectId,
        id: crypto.randomUUID(),
        jobId: data.jobId,
        type: activeTab === 'single' ? 'sprite' : activeTab === 'sheet' ? 'sprite_sheet' : 'tileset',
        prompt: prompt.trim(),
        status: 'pending',
        progress: 0,
        provider: data.provider,
        createdAt: Date.now(),
        usageId: data.usageId,
        durable: data.durable === true,
        resultUrl: inlineResultUrl,
        metadata: activeTab === 'single'
          ? { backgroundRemoval: data.backgroundRemoval }
          : activeTab === 'sheet'
          ? { frameCount, frameSize: size.split('x')[0] }
          : undefined,
      });

      const warning = backgroundRemovalWarning(data.backgroundRemoval);
      if (warning) toast.warning(warning);
      return true;
    });

    if (result) {
      onClose();
      setPrompt('');
    }
  }, [canSubmit, execute, activeTab, prompt, style, size, frameCount, tileSize, gridSize, addJob, onClose]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="generate-sprite-dialog-title" aria-describedby={gate.blocked ? 'generate-sprite-unavailable' : undefined}
        className="w-full max-w-md rounded-lg bg-zinc-900 shadow-xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-zinc-700 px-4 py-3">
          <div className="flex items-center gap-2">
            <Sparkles size={16} className="text-purple-400" />
            <h2 id="generate-sprite-dialog-title" className="text-base font-semibold text-zinc-100">Generate Sprite</h2>
          </div>
          <button
            onClick={handleClose}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <X size={18} />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex border-b border-zinc-800">
          <button
            onClick={() => setActiveTab('single')}
            className={`flex-1 px-4 py-2 text-sm font-medium transition-colors ${
              activeTab === 'single'
                ? 'border-b-2 border-purple-500 text-purple-400'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Single Sprite
          </button>
          <button
            onClick={() => setActiveTab('sheet')}
            className={`flex-1 px-4 py-2 text-sm font-medium transition-colors ${
              activeTab === 'sheet'
                ? 'border-b-2 border-purple-500 text-purple-400'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Sprite Sheet
          </button>
          <button
            onClick={() => setActiveTab('tileset')}
            className={`flex-1 px-4 py-2 text-sm font-medium transition-colors ${
              activeTab === 'tileset'
                ? 'border-b-2 border-purple-500 text-purple-400'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            Tileset
          </button>
        </div>

        {/* Body */}
        <div className="space-y-4 p-4">
          {gate.blocked && <GenerationUnavailableNotice id="generate-sprite-unavailable" reason={gate.reason} unprovisionable={gate.unprovisionable} byokConfigurable={gate.byokConfigurable} />}
          {/* Prompt (all tabs) */}
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-300">
              Prompt <span className="text-zinc-400">(3-500 chars)</span>
            </label>
            <textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              disabled={isSubmitting || gate.blocked}
              placeholder={
                activeTab === 'single'
                  ? 'Pixel art wizard character, 64x64'
                  : activeTab === 'sheet'
                    ? 'Walk cycle animation'
                    : 'Grass terrain tileset'
              }
              className="h-20 w-full resize-none rounded border border-zinc-700 bg-zinc-800 px-3 py-2 text-sm text-zinc-200 outline-none focus:border-blue-500 disabled:opacity-50"
            />
            <div className="mt-1 text-right text-[10px] text-zinc-400">
              {prompt.length}/500
            </div>
          </div>

          {/* Style (single and sheet) */}
          {(activeTab === 'single' || activeTab === 'sheet') && (
            <div>
              {/* `htmlFor`/`id`: the label was not associated with the select, so
                  a screen reader announced an unlabelled combobox and
                  `getByLabelText` could not find it either (#9741, while
                  correcting the style-dependent price below). */}
              <label htmlFor={fieldId('generate-sprite-style')} className="mb-1 block text-xs font-medium text-zinc-300">Style</label>
              <select
                id={fieldId('generate-sprite-style')}
                value={style}
                onChange={(e) => setStyle(e.target.value as SpriteStyle)}
                disabled={isSubmitting}
                className="w-full rounded border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-sm text-zinc-200 outline-none focus:border-blue-500 disabled:opacity-50"
              >
                <option value="pixel-art">Pixel Art</option>
                <option value="hand-drawn">Hand-Drawn</option>
                <option value="vector">Vector</option>
                <option value="realistic">Realistic</option>
              </select>
            </div>
          )}

          {/* Size (single and sheet) */}
          {(activeTab === 'single' || activeTab === 'sheet') && (
            <div>
              <label htmlFor={fieldId('size')} className="mb-1 block text-xs font-medium text-zinc-300">Size</label>
              <select
                id={fieldId('size')}
                value={size}
                onChange={(e) => setSize(e.target.value as SpriteSize)}
                disabled={isSubmitting || gate.blocked}
                className="w-full rounded border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-sm text-zinc-200 outline-none focus:border-blue-500 disabled:opacity-50"
              >
                <option value="32x32">32x32</option>
                <option value="64x64">64x64</option>
                <option value="128x128">128x128</option>
                <option value="256x256">256x256</option>
                {activeTab === 'single' && <option value="512x512">512x512</option>}
                {activeTab === 'single' && <option value="1024x1024">1024x1024</option>}
              </select>
            </div>
          )}

          {/* Frame count (sheet only) */}
          {activeTab === 'sheet' && (
            <div>
              <label htmlFor={fieldId('frame-count')} className="mb-1 block text-xs font-medium text-zinc-300">
                Frame Count: {frameCount}
              </label>
              <input
                id={fieldId('frame-count')}
                type="range"
                min="2"
                max="8"
                value={frameCount}
                onChange={(e) => setFrameCount(Number(e.target.value))}
                disabled={isSubmitting || gate.blocked}
                className="w-full"
              />
            </div>
          )}

          {/* Tile size (tileset only) */}
          {activeTab === 'tileset' && (
            <div>
              <label htmlFor={fieldId('tile-size')} className="mb-1 block text-xs font-medium text-zinc-300">Tile Size</label>
              <select
                id={fieldId('tile-size')}
                value={tileSize}
                onChange={(e) => setTileSize(Number(e.target.value) as 16 | 32 | 48 | 64)}
                disabled={isSubmitting || gate.blocked}
                className="w-full rounded border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-sm text-zinc-200 outline-none focus:border-blue-500 disabled:opacity-50"
              >
                <option value="16">16x16</option>
                <option value="32">32x32</option>
                <option value="48">48x48</option>
                <option value="64">64x64</option>
              </select>
            </div>
          )}

          {/* Grid size (tileset only) */}
          {activeTab === 'tileset' && (
            <div>
              <label htmlFor={fieldId('grid-size')} className="mb-1 block text-xs font-medium text-zinc-300">Grid Size</label>
              <select
                id={fieldId('grid-size')}
                value={gridSize}
                onChange={(e) => setGridSize(e.target.value as '4x4' | '8x8' | '16x16')}
                disabled={isSubmitting || gate.blocked}
                className="w-full rounded border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-sm text-zinc-200 outline-none focus:border-blue-500 disabled:opacity-50"
              >
                <option value="4x4">4x4 (16 tiles)</option>
                <option value="8x8">8x8 (64 tiles)</option>
                <option value="16x16">16x16 (256 tiles)</option>
              </select>
            </div>
          )}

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
            disabled={!canSubmit} aria-describedby={gate.blocked ? 'generate-sprite-unavailable' : undefined}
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
