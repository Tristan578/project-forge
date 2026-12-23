'use client';

import { useState, useCallback, useId } from 'react';
import { X, Sparkles, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { useUserStore } from '@/stores/userStore';
import { useEditorStore } from '@/stores/editorStore';
import { useDialogA11y } from '@/hooks/useDialogA11y';
import { useAIGeneration } from '@/hooks/useAIGeneration';
import { useGenerationGate } from '@/hooks/useGenerationGate';
import { GenerationUnavailableNotice } from './GenerationUnavailableNotice';
import { generatedAudioSink } from '@/lib/assets/importFiles';
import { attachGeneratedAudio } from '@/lib/generate/attachGeneratedAudio';
import { EmptyArtifactError } from '@/lib/generate/emptyArtifactError';
import { StorageNote } from './StorageNote';

interface GenerateSoundDialogProps {
  isOpen: boolean;
  onClose: () => void;
  entityId?: string | undefined;
}

type SoundType = 'sfx' | 'voice';
type VoiceStyle = 'neutral' | 'friendly' | 'sinister' | 'excited' | 'calm';

export function GenerateSoundDialog({ isOpen, onClose, entityId }: GenerateSoundDialogProps) {
  // useId, not literal ids: the panel can mount more than once, and a
  // repeated id sends the second <label for> to the first panel's control.
  const baseId = useId();
  const fieldId = (key: string) => `${baseId}-${key}`;
  const [soundType, setSoundType] = useState<SoundType>('sfx');
  const [sfxPrompt, setSfxPrompt] = useState('');
  const [duration, setDuration] = useState(5);
  const [voiceText, setVoiceText] = useState('');
  const [voiceStyle, setVoiceStyle] = useState<VoiceStyle>('neutral');
  const [attachToEntity, setAttachToEntity] = useState(!!entityId);
  // Typed: `execute` resolves to the imported asset's name, which the success
  // toast reports so the user can find it in the asset panel.
  const { execute, cancel, isLoading: isSubmitting } = useAIGeneration<string>({
    onError: (msg) => toast.error(msg),
  });

  const tokenBalance = useUserStore((s) => s.tokenBalance);
  const primaryName = useEditorStore((s) => s.primaryName);
  const dialogRef = useDialogA11y(onClose);

  const tokenCost = soundType === 'sfx' ? 20 : 40;
  const prompt = soundType === 'sfx' ? sfxPrompt : voiceText;
  // Capability gate (#9117): blocked only on a positive "unavailable" report.
  // Keyed by the selected type, so the type radios below are deliberately NOT
  // disabled by it: if one type is ever declared unavailable the user must
  // still be able to switch back to the other.
  const gate = useGenerationGate(soundType === 'sfx' ? 'sfx-generation' : 'voice-generation');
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
      const endpoint = soundType === 'sfx' ? '/api/generate/sfx' : '/api/generate/voice';
      const body =
        soundType === 'sfx'
          ? {
              prompt: sfxPrompt.trim(),
              durationSeconds: duration,
              entityId: attachToEntity && entityId ? entityId : undefined,
            }
          : {
              text: voiceText.trim(),
              voiceStyle,
              entityId: attachToEntity && entityId ? entityId : undefined,
            };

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

      // The clip only exists in this response body. Discarding it — which is
      // what this did — spends the user's tokens and leaves no asset, no
      // component and no sound, with a success toast on top.
      const data = (await response.json()) as { audioBase64?: unknown };
      if (typeof data.audioBase64 !== 'string' || data.audioBase64.length === 0) {
        // A provider can answer 200 with no artifact. Same sentence the chat
        // tool and the `*／status` routes use for the same condition.
        throw new EmptyArtifactError(soundType === 'sfx' ? 'Sound effect' : 'Voice', 'audio');
      }

      const store = useEditorStore.getState();
      return attachGeneratedAudio({
        kind: soundType,
        prompt: soundType === 'sfx' ? sfxPrompt.trim() : voiceText.trim(),
        audioBase64: data.audioBase64,
        entityId: attachToEntity && entityId ? entityId : undefined,
        sink: generatedAudioSink(store),
      });
    });

    if (result) {
      toast.success(
        attachToEntity && entityId
          ? `Sound generated and attached as "${result}".`
          : `Sound generated and imported as "${result}".`
      );
      onClose();
      setSfxPrompt('');
      setVoiceText('');
    }
  }, [canSubmit, execute, soundType, sfxPrompt, duration, attachToEntity, entityId, voiceText, voiceStyle, onClose]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="generate-sound-dialog-title" aria-describedby={gate.blocked ? 'generate-sound-unavailable' : undefined}
        className="w-full max-w-md rounded-lg bg-zinc-900 shadow-xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-zinc-700 px-4 py-3">
          <div className="flex items-center gap-2">
            <Sparkles size={16} className="text-purple-400" />
            <h2 id="generate-sound-dialog-title" className="text-base font-semibold text-zinc-100">Generate Sound</h2>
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
          {gate.blocked && <GenerationUnavailableNotice id="generate-sound-unavailable" reason={gate.reason} unprovisionable={gate.unprovisionable} byokConfigurable={gate.byokConfigurable} />}
          {/* Type selection */}
          <div>
            <label className="mb-2 block text-xs font-medium text-zinc-300">Type</label>
            <div className="flex gap-4">
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  checked={soundType === 'sfx'}
                  onChange={() => setSoundType('sfx')}
                  disabled={isSubmitting}
                  className="text-blue-500"
                />
                <span className="text-sm text-zinc-300">Sound Effect</span>
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  checked={soundType === 'voice'}
                  onChange={() => setSoundType('voice')}
                  disabled={isSubmitting}
                  className="text-blue-500"
                />
                <span className="text-sm text-zinc-300">Voice</span>
              </label>
            </div>
          </div>

          {/* SFX mode */}
          {soundType === 'sfx' && (
            <>
              <div>
                <label className="mb-1 block text-xs font-medium text-zinc-300">
                  Prompt <span className="text-zinc-400">(3-500 chars)</span>
                </label>
                <textarea
                  value={sfxPrompt}
                  onChange={(e) => setSfxPrompt(e.target.value)}
                  disabled={isSubmitting || gate.blocked}
                  placeholder="Sword clashing against metal shield"
                  className="h-20 w-full resize-none rounded border border-zinc-700 bg-zinc-800 px-3 py-2 text-sm text-zinc-200 outline-none focus:border-blue-500 disabled:opacity-50"
                />
                <div className="mt-1 text-right text-[10px] text-zinc-400">
                  {sfxPrompt.length}/500
                </div>
              </div>

              <div>
                <label htmlFor={fieldId('duration')} className="mb-1 block text-xs font-medium text-zinc-300">
                  Duration: {duration.toFixed(1)}s
                </label>
                <input
                  id={fieldId('duration')}
                  type="range"
                  min={0.5}
                  max={22}
                  step={0.1}
                  value={duration}
                  onChange={(e) => setDuration(parseFloat(e.target.value))}
                  disabled={isSubmitting || gate.blocked}
                  className="h-1 w-full cursor-pointer appearance-none rounded bg-zinc-700
                    [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:w-3
                    [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full
                    [&::-webkit-slider-thumb]:bg-zinc-300"
                />
              </div>
            </>
          )}

          {/* Voice mode */}
          {soundType === 'voice' && (
            <>
              <div>
                <label className="mb-1 block text-xs font-medium text-zinc-300">
                  Text <span className="text-zinc-400">(3-500 chars)</span>
                </label>
                <textarea
                  value={voiceText}
                  onChange={(e) => setVoiceText(e.target.value)}
                  disabled={isSubmitting || gate.blocked}
                  placeholder="Welcome, brave adventurer!"
                  className="h-20 w-full resize-none rounded border border-zinc-700 bg-zinc-800 px-3 py-2 text-sm text-zinc-200 outline-none focus:border-blue-500 disabled:opacity-50"
                />
                <div className="mt-1 text-right text-[10px] text-zinc-400">
                  {voiceText.length}/500
                </div>
              </div>

              <div>
                <label htmlFor={fieldId('style')} className="mb-1 block text-xs font-medium text-zinc-300">Style</label>
                <select
                  id={fieldId('style')}
                  value={voiceStyle}
                  onChange={(e) => setVoiceStyle(e.target.value as VoiceStyle)}
                  disabled={isSubmitting || gate.blocked}
                  className="w-full rounded border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-sm text-zinc-200 outline-none focus:border-blue-500 disabled:opacity-50"
                >
                  <option value="neutral">Neutral</option>
                  <option value="friendly">Friendly</option>
                  <option value="sinister">Sinister</option>
                  <option value="excited">Excited</option>
                  <option value="calm">Calm</option>
                </select>
              </div>
            </>
          )}

          {/* Auto-attach option */}
          {entityId && (
            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                id="attach"
                checked={attachToEntity}
                onChange={(e) => setAttachToEntity(e.target.checked)}
                disabled={isSubmitting || gate.blocked}
                className="h-3.5 w-3.5 rounded border-zinc-600 bg-zinc-800 text-blue-500 focus:ring-1 focus:ring-blue-500 focus:ring-offset-0"
              />
              <label htmlFor="attach" className="text-xs text-zinc-300">
                {/* eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing -- a blank primary entity name is unset; falls back to a display placeholder */}
                Auto-attach to <span className="font-medium">{primaryName || 'selected entity'}</span>
              </label>
            </div>
          )}

          <StorageNote />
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
            disabled={!canSubmit} aria-describedby={gate.blocked ? 'generate-sound-unavailable' : undefined}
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
