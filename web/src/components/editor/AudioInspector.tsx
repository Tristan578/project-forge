'use client';

import { useCallback, useId, useState, useSyncExternalStore } from 'react';
import { SliderInput, NumberField } from '@spawnforge/ui';
import { useEditorStore, type AudioData } from '@/stores/editorStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import { Play, StopCircle, Sparkles, HelpCircle, Lock } from 'lucide-react';
import { GenerateSoundDialog } from './GenerateSoundDialog';
import { GenerateMusicDialog } from './GenerateMusicDialog';
import { InfoTooltip } from '@/components/ui/InfoTooltip';
import { useUserStore } from '@/stores/userStore';
import { canAccessPanel, canAccessPanelBeforeProfileLoad, effectiveTier, getRequiredTier, TIER_LABELS } from '@/lib/ai/tierAccess';
import { useGenerationGate, combineGenerationGates } from '@/hooks/useGenerationGate';
import { resolveAudioAssetId } from '@/lib/audio/entityAudioGraph';
import { audioManager } from '@/lib/audio/audioManager';
import { ClipEditor } from './ClipEditor';

// The shared SliderInput composite has no `term` tooltip slot, so where a row
// carried one we compose the InfoTooltip alongside the composite rather than
// dropping the help affordance users rely on.
function SliderRowWithTerm({
  label,
  value,
  min = 0,
  max = 1,
  step = 0.01,
  precision = 2,
  onChange,
  term,
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  precision?: number;
  onChange: (v: number) => void;
  term?: string;
}) {
  return (
    <div className="flex items-start gap-1">
      <SliderInput
        label={label}
        value={value}
        min={min}
        max={max}
        step={step}
        formatValue={(v) => v.toFixed(precision)}
        onChange={onChange}
        className="flex-1"
      />
      {term && (
        <span className="pt-0.5 shrink-0">
          <InfoTooltip term={term} />
        </span>
      )}
    </div>
  );
}

interface CheckboxRowProps {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}

function CheckboxRow({ label, checked, onChange, term }: CheckboxRowProps & { term?: string }) {
  // useId + htmlFor/id gives the checkbox a programmatic accessible name, so
  // getByLabelText(label) resolves to it rather than the visual label sitting
  // next to an unassociated input (the drift PF-1182/PF-1183 exist to close).
  const id = useId();
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={id} className="w-20 shrink-0 text-xs text-zinc-400 flex items-center gap-1">
        {label}
        {term && <InfoTooltip term={term} />}
      </label>
      <input
        id={id}
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="h-3.5 w-3.5 rounded border-zinc-600 bg-zinc-800 text-blue-500
          focus:ring-1 focus:ring-blue-500 focus:ring-offset-0"
      />
    </div>
  );
}

// The shared NumberField composite has no `term` tooltip slot, so — exactly as
// SliderRowWithTerm does for sliders — we compose the InfoTooltip alongside the
// shared control rather than reintroducing a bespoke local number-input row.
// NumberField supplies the useId + htmlFor/id label association.
function NumberRowWithTerm({
  label,
  value,
  min,
  max,
  step = 0.1,
  onChange,
  term,
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onChange: (v: number) => void;
  term?: string;
}) {
  return (
    <div className="flex items-start gap-1">
      <NumberField
        label={label}
        value={value}
        min={min}
        max={max}
        step={step}
        onChange={onChange}
        className="flex-1"
      />
      {term && (
        <span className="pt-1.5 shrink-0">
          <InfoTooltip term={term} />
        </span>
      )}
    </div>
  );
}

export function AudioInspector() {
  // useId, not literal ids: the panel can mount more than once, and a
  // repeated id sends the second <label for> to the first panel's control.
  const baseId = useId();
  const fieldId = (key: string) => `${baseId}-${key}`;
  const [generateSoundOpen, setGenerateSoundOpen] = useState(false);
  const [generateMusicOpen, setGenerateMusicOpen] = useState(false);

  const rawTier = useUserStore((s) => s.tier);
  const spendableTokens = useUserStore((s) => s.spendableTokens);
  const profileLoaded = useUserStore((s) => s.profileLoaded);
  // A starter account with trial tokens reads as hobbyist here (#7715).
  const tier = effectiveTier(rawTier, spendableTokens);
  // #9117: a capability NO key can enable (`unprovisionable`) is disabled here,
  // at the entry point, not two clicks later inside an empty dialog — for BOTH
  // buttons, so the next declared-unavailable capability is handled the same
  // way as music. A merely unconfigured capability stays clickable: the dialog
  // notice names the provider and links to Settings, and that is the only
  // place a touch user can read it (#9725 p7).
  // The Sound dialog runs sfx OR voice and keeps its own type radios enabled
  // so the user can switch between them, so this entry point closes only when
  // NEITHER can run — gating it on sfx alone would make voice generation
  // unreachable from the UI the moment sfx were declared unavailable (#9725 p8).
  const soundGate = combineGenerationGates([
    useGenerationGate('sfx-generation'),
    useGenerationGate('voice-generation'),
  ]);
  const musicGate = useGenerationGate('music-generation');
  // Before /api/user/profile resolves, `tier`/`spendableTokens` are still
  // defaults. The same rule every editor gate uses decides the loading
  // window: a panel the trial can open (hobbyist tier) reads as unlocked,
  // anything above stays locked (#7715 review round 3).
  const soundTierOk = profileLoaded ? canAccessPanel('generate-sound', tier) : canAccessPanelBeforeProfileLoad('generate-sound');
  const musicTierOk = profileLoaded ? canAccessPanel('generate-music', tier) : canAccessPanelBeforeProfileLoad('generate-music');
  // While the first /api/capabilities body is in flight nothing is known yet,
  // so the button must not paint as ready and then contradict itself when the
  // answer lands. Held closed for that window rather than opening a dialog
  // whose own gate is about to change under the user (#9725 p8).
  const canGenerateSound = soundTierOk && !soundGate.unprovisionable && !soundGate.loading;
  const canGenerateMusic = musicTierOk && !musicGate.unprovisionable && !musicGate.loading;
  // These stay focusable when locked (aria-disabled, not disabled): they are
  // upgrade prompts, and a control removed from the tab order can never tell
  // anyone what it wants. But `title` alone is not that telling — it is
  // unreachable by keyboard and inconsistently announced — so the requirement
  // goes in the accessible name too.
  //
  // Name and badge below read the SAME key, `unprovisionable`. They used to
  // disagree — badge on `blocked`, name on `unprovisionable` — so a tier-locked
  // user missing only a key (the default free-tier state in production) got an
  // amber "Unavailable" beside a name reading "requires Starter tier": two
  // contradictory reasons for one disabled control, no upgrade affordance, and
  // visible text absent from the accessible name (WCAG 2.5.3). AssetPanel
  // already derived all three from `unprovisionable`; this now matches.
  const soundButtonLabel = canGenerateSound
    ? 'Generate sound with AI'
    : soundGate.unprovisionable
      ? `Generate sound with AI — ${soundGate.reason ?? 'not available yet'}`
      : !soundTierOk
        ? `Generate sound with AI — requires ${TIER_LABELS[getRequiredTier('generate-sound') ?? 'hobbyist']} tier`
        : 'Generate sound with AI — checking availability';
  const musicButtonLabel = canGenerateMusic
    ? 'Generate music with AI'
    : musicGate.unprovisionable
      ? `Generate music with AI — ${musicGate.reason ?? 'not available yet'}`
      : !musicTierOk
        ? `Generate music with AI — requires ${TIER_LABELS[getRequiredTier('generate-music') ?? 'hobbyist']} tier`
        : 'Generate music with AI — checking availability';

  const primaryId = useEditorStore((s) => s.primaryId);
  // Read the selected entity's audio out of the per-entity map. This used to be
  // a single `primaryAudio` holding whichever entity's AUDIO_CHANGED arrived
  // last, so a scene with two sound sources showed the wrong one.
  const primaryAudio = useEditorStore((s) => (primaryId ? s.entityAudio[primaryId] ?? null : null));
  const assetRegistry = useEditorStore((s) => s.assetRegistry);
  const audioBuses = useEditorStore((s) => s.audioBuses);
  const setAudio = useEditorStore((s) => s.setAudio);
  const removeAudio = useEditorStore((s) => s.removeAudio);
  const playAudio = useEditorStore((s) => s.playAudio);
  const stopAudio = useEditorStore((s) => s.stopAudio);
  const navigateDocs = useWorkspaceStore((s) => s.navigateDocs);

  const audioAssets = Object.values(assetRegistry).filter((a) => a.kind === 'audio');

  // An entity's `assetId` is not always an asset id: a generated clip carries
  // the import NAME, because the engine mints the id itself and never lets JS
  // supply one (see the header of `lib/audio/entityAudioGraph.ts`). The options
  // below are keyed by id, so without resolving the alias every AI-attached
  // sound displayed as "None" — and picking any option to see what was there
  // overwrote it.
  const selectedAssetId = primaryAudio?.assetId ? resolveAudioAssetId(primaryAudio.assetId) : '';
  // Still unknown means the asset is genuinely gone (deleted, or a scene saved
  // against assets this session never imported). Name it rather than silently
  // showing "None", which reads as "no sound attached".
  const selectedAssetMissing =
    selectedAssetId !== '' && !audioAssets.some((a) => a.id === selectedAssetId);

  // Only a decoded sound can be edited. The name of a new one gets its id while it is decoded.
  const audioBuffer = useSyncExternalStore(
    audioManager.onBuffersChanged,
    () => (primaryAudio?.assetId ? audioManager.getBuffer(resolveAudioAssetId(primaryAudio.assetId)) : undefined),
    () => undefined,
  );

  const handleUpdate = useCallback(
    (partial: Partial<AudioData>) => {
      if (primaryId) {
        setAudio(primaryId, partial);
      }
    },
    [primaryId, setAudio]
  );

  const handleAddAudio = useCallback(() => {
    if (primaryId) {
      setAudio(primaryId, {
        assetId: null,
        volume: 1.0,
        pitch: 1.0,
        loopAudio: false,
        spatial: false,
        maxDistance: 50,
        refDistance: 1,
        rolloffFactor: 1,
        autoplay: false,
      });
    }
  }, [primaryId, setAudio]);

  const handleRemoveAudio = useCallback(() => {
    if (primaryId) {
      removeAudio(primaryId);
    }
  }, [primaryId, removeAudio]);

  const handlePlay = useCallback(() => {
    if (primaryId) {
      playAudio(primaryId);
    }
  }, [primaryId, playAudio]);

  const handleStop = useCallback(() => {
    if (primaryId) {
      stopAudio(primaryId);
    }
  }, [primaryId, stopAudio]);

  return (
    <div className="border-t border-zinc-800 pt-4 mt-4">
      <div className="mb-3 flex items-center justify-between">
        <div className="flex items-center gap-1">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-400">
            Audio
          </h3>
          <InfoTooltip text="Sound attached to this object" />
          <button onClick={() => navigateDocs('features/audio')} className="rounded p-0.5 text-zinc-400 hover:text-zinc-400" title="Documentation">
            <HelpCircle size={12} />
          </button>
        </div>
        <div className="flex gap-1">
          <button
            onClick={() => canGenerateSound && setGenerateSoundOpen(true)}
            aria-disabled={!canGenerateSound || undefined}
            aria-busy={soundGate.loading || undefined}
            aria-label={soundButtonLabel}
            className={`flex items-center gap-1 rounded px-2 py-0.5 text-[10px] ${
              canGenerateSound
                ? 'bg-purple-900/30 text-purple-400 hover:bg-purple-900/50'
                : 'cursor-not-allowed bg-zinc-800 text-zinc-500'
            }`}
            title={soundButtonLabel}
          >
            {soundGate.unprovisionable ? (
              // "Not offered", never "upgrade your plan" — keyed on the same
              // field as the accessible name so the two cannot disagree.
              <span className="rounded border border-amber-700/40 px-1 text-[10px] text-amber-400">Unavailable</span>
            ) : !soundTierOk ? (
              <span className="flex items-center gap-1 text-[10px] text-zinc-500">
                <Lock size={10} />
                {TIER_LABELS[getRequiredTier('generate-sound') ?? 'hobbyist']}
              </span>
            ) : (
              <Sparkles size={10} />
            )}
            Sound
          </button>
          <button
            onClick={() => canGenerateMusic && setGenerateMusicOpen(true)}
            aria-disabled={!canGenerateMusic || undefined}
            aria-busy={musicGate.loading || undefined}
            aria-label={musicButtonLabel}
            className={`flex items-center gap-1 rounded px-2 py-0.5 text-[10px] ${
              canGenerateMusic
                ? 'bg-purple-900/30 text-purple-400 hover:bg-purple-900/50'
                : 'cursor-not-allowed bg-zinc-800 text-zinc-500'
            }`}
            title={musicButtonLabel}
          >
            {musicGate.unprovisionable ? (
              // Distinct from the tier lock: this is "not available yet".
              <span className="rounded border border-amber-700/40 px-1 text-[10px] text-amber-400">Unavailable</span>
            ) : !musicTierOk ? (
              <span className="flex items-center gap-1 text-[10px] text-zinc-500">
                <Lock size={10} />
                {TIER_LABELS[getRequiredTier('generate-music') ?? 'hobbyist']}
              </span>
            ) : (
              <Sparkles size={10} />
            )}
            Music
          </button>
        </div>
      </div>

      {!primaryAudio ? (
        <button
          onClick={handleAddAudio}
          className="w-full rounded bg-zinc-800 px-2 py-1.5 text-xs text-zinc-400 hover:bg-zinc-700 hover:text-zinc-300"
        >
          Add Audio
        </button>
      ) : (
        <div className="space-y-3">
          {/* Asset Dropdown */}
          <div className="flex items-center gap-2">
            <label
              htmlFor={fieldId('audio-asset-select')}
              className="w-20 shrink-0 text-xs text-zinc-400 flex items-center gap-1"
            >
              Asset
              <InfoTooltip term="audioAsset" />
            </label>
            <select
              id={fieldId('audio-asset-select')}
              value={selectedAssetId}
              onChange={(e) => handleUpdate({ assetId: e.target.value || null })}
              className="flex-1 rounded bg-zinc-800 px-2 py-1 text-xs text-zinc-200 outline-none
                focus:ring-1 focus:ring-blue-500"
            >
              <option value="">None</option>
              {selectedAssetMissing && (
                <option value={selectedAssetId}>{selectedAssetId} (missing)</option>
              )}
              {audioAssets.map((asset) => (
                <option key={asset.id} value={asset.id}>
                  {asset.name}
                </option>
              ))}
            </select>
          </div>

          {/* Bus Assignment */}
          <div className="flex items-center gap-2">
            <label
              htmlFor={fieldId('audio-bus-select')}
              className="w-20 shrink-0 text-xs text-zinc-400 flex items-center gap-1"
            >
              Bus
              <InfoTooltip term="audioBus" />
            </label>
            <select
              id={fieldId('audio-bus-select')}
              value={primaryAudio.bus ?? 'sfx'}
              onChange={(e) => handleUpdate({ bus: e.target.value })}
              className="flex-1 rounded bg-zinc-800 px-2 py-1 text-xs text-zinc-200 outline-none
                focus:ring-1 focus:ring-blue-500"
            >
              {!audioBuses.some(({ name }) => name === (primaryAudio.bus ?? 'sfx')) && (
                <option value={primaryAudio.bus ?? 'sfx'}>{primaryAudio.bus ?? 'sfx'} (no such bus)</option>
              )}
              {audioBuses.filter((b) => b.name !== 'master').map((bus) => (
                <option key={bus.name} value={bus.name}>
                  {bus.name}
                </option>
              ))}
            </select>
          </div>

          {/* Volume */}
          <SliderRowWithTerm
            label="Volume"
            value={primaryAudio.volume}
            min={0}
            max={1}
            step={0.01}
            onChange={(v) => handleUpdate({ volume: v })}
            term="audioVolume"
          />

          {/* Pitch */}
          <SliderRowWithTerm
            label="Pitch"
            value={primaryAudio.pitch}
            min={0.25}
            max={4}
            step={0.05}
            onChange={(v) => handleUpdate({ pitch: v })}
            term="audioPitch"
          />

          {/* Loop */}
          <CheckboxRow
            label="Loop"
            checked={primaryAudio.loopAudio}
            onChange={(v) => handleUpdate({ loopAudio: v })}
            term="audioLoop"
          />

          {/* Spatial */}
          <CheckboxRow
            label="Spatial"
            checked={primaryAudio.spatial}
            onChange={(v) => handleUpdate({ spatial: v })}
            term="audioSpatial"
          />

          {/* Spatial Settings (conditional) */}
          {primaryAudio.spatial && (
            <>
              <NumberRowWithTerm
                label="Max Distance"
                value={primaryAudio.maxDistance}
                min={1}
                onChange={(v) => handleUpdate({ maxDistance: v })}
                term="audioMaxDistance"
              />
              <NumberRowWithTerm
                label="Ref Distance"
                value={primaryAudio.refDistance}
                min={0.1}
                onChange={(v) => handleUpdate({ refDistance: v })}
                term="audioRefDistance"
              />
              <NumberRowWithTerm
                label="Rolloff"
                value={primaryAudio.rolloffFactor}
                min={0}
                max={10}
                step={0.1}
                onChange={(v) => handleUpdate({ rolloffFactor: v })}
                term="audioRolloff"
              />
            </>
          )}

          {/* Autoplay */}
          <CheckboxRow
            label="Autoplay"
            checked={primaryAudio.autoplay}
            onChange={(v) => handleUpdate({ autoplay: v })}
            term="audioAutoplay"
          />

          {/* Trim, gain, fades and loop points */}
          {audioBuffer && (
            <details>
              <summary className="cursor-pointer py-1 text-xs text-[var(--sf-text-secondary)] hover:text-[var(--sf-text-primary)]">Trim and fade</summary>
              <ClipEditor
                key={`${primaryId}:${selectedAssetId}`}
                assetId={selectedAssetId}
                sourceBuffer={audioBuffer}
                clip={primaryAudio.clip}
                onChange={(clip) => handleUpdate({ clip })}
              />
            </details>
          )}

          {/* Preview Buttons */}
          <div className="flex gap-2 pt-2">
            <button
              onClick={handlePlay}
              className="flex flex-1 items-center justify-center gap-1.5 rounded bg-green-900/30 px-2 py-1.5 text-xs text-green-400 hover:bg-green-900/50"
            >
              <Play size={12} />
              Preview
            </button>
            <button
              onClick={handleStop}
              className="flex flex-1 items-center justify-center gap-1.5 rounded bg-zinc-800 px-2 py-1.5 text-xs text-zinc-400 hover:bg-zinc-700 hover:text-zinc-300"
            >
              <StopCircle size={12} />
              Stop
            </button>
          </div>

          {/* Remove Audio */}
          <button
            onClick={handleRemoveAudio}
            className="w-full rounded bg-zinc-800 px-2 py-1.5 text-xs text-red-400 hover:bg-zinc-700"
          >
            Remove Audio
          </button>
        </div>
      )}

      {/* Generation dialogs */}
      {primaryId && (
        <>
          <GenerateSoundDialog
            isOpen={generateSoundOpen}
            onClose={() => setGenerateSoundOpen(false)}
            entityId={primaryId}
          />
          <GenerateMusicDialog
            isOpen={generateMusicOpen}
            onClose={() => setGenerateMusicOpen(false)}
            entityId={primaryId}
          />
        </>
      )}
    </div>
  );
}
