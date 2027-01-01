'use client';

import { useCallback, useId, useRef, useState, useMemo, memo } from 'react';
import { Image as ImageIcon, X, ChevronDown, ChevronRight, BookmarkPlus, Sparkles, HelpCircle, Layers } from 'lucide-react';
import { useEditorStore, type MaterialData } from '@/stores/editorStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import { useShaderEditorStore } from '@/stores/shaderEditorStore';
import { MATERIAL_PRESETS, ALL_CATEGORIES, getPresetById, saveCustomMaterial, type MaterialPreset } from '@/lib/materialPresets';
import { GenerateTextureDialog } from './GenerateTextureDialog';
import { InfoTooltip } from '@/components/ui/InfoTooltip';
import { linearToHex, hexToLinear } from '@/lib/colorUtils';
import { readTextureFile, fileReadFailureMessage, textureLoadFailureMessage } from '@/lib/engine/textureFormatGuard';
import { importProjectFile } from '@/lib/assets/projectAssets';
import { textureKindForSlot } from '@/lib/assets/textureKinds';
import { showError } from '@/lib/toast';
import { CustomWgslEditor } from './CustomWgslEditor';

interface SliderRowProps {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onChange: (v: number) => void;
  tooltipTerm?: string;
  tooltipText?: string;
}

function SliderRow({ label, value, min = 0, max = 1, step = 0.01, onChange, tooltipTerm, tooltipText }: SliderRowProps) {
  // useId, not an id derived from the label: a label-derived id repeats when
  // the inspector mounts twice, and whenever two rows share a label.
  const inputId = useId();
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={inputId} className="w-20 shrink-0 text-xs text-zinc-400">
        {label}
        {tooltipTerm && <InfoTooltip term={tooltipTerm} />}
        {tooltipText && <InfoTooltip text={tooltipText} />}
      </label>
      <input
        id={inputId}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="h-1 flex-1 cursor-pointer appearance-none rounded bg-[var(--sf-bg-elevated)]
          [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:w-3
          [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full
          [&::-webkit-slider-thumb]:bg-[var(--sf-border-strong)]"
      />
      <span className="w-10 text-right text-xs tabular-nums text-zinc-400">
        {value.toFixed(2)}
      </span>
    </div>
  );
}

interface TextureSlotProps {
  label: string;
  slot: string;
  textureRef: string | null | undefined;
  entityId: string;
  tooltipTerm?: string;
}

function TextureSlot({ label, slot, textureRef, entityId, tooltipTerm }: TextureSlotProps) {
  const loadTexture = useEditorStore((s) => s.loadTexture);
  const removeTexture = useEditorStore((s) => s.removeTexture);
  const assetRegistry = useEditorStore((s) => s.assetRegistry);
  const fileRef = useRef<HTMLInputElement>(null);
  const selectId = useId();
  const noteId = useId();

  const assetName = textureRef ? assetRegistry[textureRef]?.name : null;

  // Get available texture assets from registry
  const textureAssets = useMemo(
    () => Object.values(assetRegistry).filter((a) => a.kind === 'texture'),
    [assetRegistry]
  );

  const handleFileSelect = useCallback(async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const file = files[0];
    // The data URL is sent whole, its type filled in from the extension
    // when the OS declared none: the header is how the engine learns the
    // format, and it refuses anything but PNG/JPEG by name (#10396).
    let dataUrl: string;
    try {
      dataUrl = await readTextureFile(file);
    } catch {
      showError(fileReadFailureMessage(file.name));
      return;
    }
    // Outside the read's try: a throw from the store action is a load
    // failure, not an unreadable file, and must not be reported as one. It
    // is caught rather than left to propagate because this is an event
    // handler, where a rejection reaches nobody.
    try {
      importProjectFile(file, textureKindForSlot(slot), (assetId) => assetId
        ? loadTexture(dataUrl, file.name, entityId, slot, assetId)
        : loadTexture(dataUrl, file.name, entityId, slot));
    } catch (error) {
      showError(textureLoadFailureMessage(file.name, error));
    }
  }, [loadTexture, entityId, slot]);

  const handleSelectChange = useCallback((value: string) => {
    if (value === '__upload__') {
      fileRef.current?.click();
    } else if (value === '__none__') {
      removeTexture(entityId, slot);
    }
    // Any other value is an existing asset's id. Assigning one to a slot
    // needs a command the engine does not have yet (#10398); the option is
    // disabled, and a programmatic change lands here and does nothing. It
    // used to send an empty body as a texture, which the engine refused.
  }, [removeTexture, entityId, slot]);

  const hasAssets = textureAssets.length > 0;
  // Assets other than the slot's own: listed so a person can see them, but
  // not offered, because assigning by id needs an engine command that does
  // not exist yet (#10398). The slot's current texture reads as itself.
  const hasOtherAssets = textureAssets.some((asset) => asset.id !== textureRef);

  return (
    <div>
      <div className="flex items-center gap-2">
        {/* `for` must name an element that is there: with no texture asset
            the select is replaced by an Upload button that names itself. */}
        <label htmlFor={hasAssets ? selectId : undefined} className="w-20 shrink-0 text-xs text-zinc-400">
          {label}
          {tooltipTerm && <InfoTooltip term={tooltipTerm} />}
        </label>
        {hasAssets ? (
          <>
            <select
              id={selectId}
              value={textureRef ?? '__none__'}
              onChange={(e) => handleSelectChange(e.target.value)}
              aria-describedby={hasOtherAssets ? noteId : undefined}
              className="min-w-0 flex-1 rounded border border-[var(--sf-border)] bg-[var(--sf-bg-surface)] px-1.5 py-0.5 text-xs text-zinc-300"
            >
              <option value="__none__">None</option>
              {textureAssets.map((asset) => (
                asset.id === textureRef
                  ? <option key={asset.id} value={asset.id}>{asset.name}</option>
                  : <option key={asset.id} value={asset.id} disabled>{asset.name} (assign not available yet)</option>
              ))}
              <option value="__upload__">Upload new...</option>
            </select>
            {textureRef && (
              <button
                className="shrink-0 rounded p-0.5 text-zinc-400 hover:text-red-400"
                onClick={() => removeTexture(entityId, slot)}
                title="Remove texture"
              >
                <X size={12} />
              </button>
            )}
          </>
        ) : (
          <>
            <button
              className="flex items-center gap-1 rounded border border-[var(--sf-border)] bg-[var(--sf-bg-surface)] px-1.5 py-0.5 text-xs text-zinc-400 hover:border-[var(--sf-border-strong)] hover:text-zinc-200"
              onClick={() => fileRef.current?.click()}
              aria-label={`Upload ${label.toLowerCase()} texture`}
              title={`Upload ${label.toLowerCase()} texture`}
            >
              <ImageIcon size={12} />
              <span>Upload</span>
            </button>
            {textureRef && (
              <button
                className="rounded p-0.5 text-zinc-400 hover:text-red-400"
                onClick={() => removeTexture(entityId, slot)}
                title="Remove texture"
              >
                <X size={12} />
              </button>
            )}
            <span className="truncate text-[10px] text-zinc-400">
              {assetName ?? (textureRef ? textureRef.slice(0, 8) + '...' : 'none')}
            </span>
          </>
        )}
        <input
          ref={fileRef}
          type="file"
          accept=".png,.jpg,.jpeg"
          aria-label={`Upload ${label.toLowerCase()} texture file`}
          className="hidden"
          onChange={(e) => handleFileSelect(e.target.files)}
        />
      </div>
      {/* The note is a block under the row, never a flex sibling of the
          select: as one it kept its width and squeezed the select to
          nothing whenever another texture asset existed. */}
      {hasAssets && hasOtherAssets && (
        <p id={noteId} className="mt-0.5 pl-[5.5rem] text-[10px] text-zinc-500">
          Assign not available yet (#10398); upload instead
        </p>
      )}
    </div>
  );
}

function CollapsibleSection({ title, children, defaultOpen = false }: {
  title: string;
  children: React.ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="mt-2 border-t border-[var(--sf-border)] pt-2">
      <button
        className="mb-2 flex w-full items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-zinc-400 hover:text-zinc-400"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
      >
        {open ? <ChevronDown size={10} /> : <ChevronRight size={10} />}
        {title}
      </button>
      {open && <div className="space-y-2">{children}</div>}
    </div>
  );
}

function PresetSelector({ onApply, onSaveToLibrary }: { onApply: (preset: MaterialPreset) => void; onSaveToLibrary: () => void }) {
  const [selectedId, setSelectedId] = useState<string>('');
  const presetId = useId();

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        <label htmlFor={presetId} className="w-20 shrink-0 text-xs text-zinc-400">Preset<InfoTooltip term="materialPreset" /></label>
        <select
          id={presetId}
          value={selectedId}
          onChange={(e) => setSelectedId(e.target.value)}
          className="min-w-0 flex-1 rounded border border-[var(--sf-border)] bg-[var(--sf-bg-surface)] px-1.5 py-0.5 text-xs text-zinc-300"
        >
          <option value="">(Custom)</option>
          {ALL_CATEGORIES.map((cat) => {
            const presets = MATERIAL_PRESETS.filter((p) => p.category === cat);
            if (presets.length === 0) return null;
            return (
              <optgroup key={cat} label={cat.charAt(0).toUpperCase() + cat.slice(1)}>
                {presets.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </optgroup>
            );
          })}
        </select>
      </div>
      <div className="flex items-center gap-2 pl-20">
        <button
          className="shrink-0 rounded border border-[var(--sf-border)] bg-[var(--sf-bg-surface)] px-3 py-1 text-xs text-zinc-300 hover:border-blue-500 hover:text-blue-400 disabled:opacity-40 transition-colors"
          disabled={!selectedId}
          onClick={() => {
            const preset = getPresetById(selectedId);
            if (preset) {
              onApply(preset);
              setSelectedId('');
            }
          }}
        >
          Apply Preset
        </button>
        <button
          className="shrink-0 rounded border border-[var(--sf-border)] bg-[var(--sf-bg-surface)] p-1 text-zinc-400 hover:border-[var(--sf-border-strong)] hover:text-purple-400"
          onClick={onSaveToLibrary}
          title="Save current material to library"
        >
          <BookmarkPlus size={12} />
        </button>
      </div>
    </div>
  );
}

/** IOR reference labels */
const IOR_HINTS: Record<string, number> = {
  'Air': 1.0, 'Water': 1.33, 'Ice': 1.45, 'Glass': 1.5, 'Sapphire': 1.77, 'Diamond': 2.42,
};

export const MaterialInspector = memo(function MaterialInspector() {
  const [generateTextureOpen, setGenerateTextureOpen] = useState(false);

  const primaryId = useEditorStore((s) => s.primaryId);
  const primaryMaterial = useEditorStore((s) => s.primaryMaterial);
  const updateMaterial = useEditorStore((s) => s.updateMaterial);
  const primaryShaderEffect = useEditorStore((s) => s.primaryShaderEffect);
  const updateShaderEffect = useEditorStore((s) => s.updateShaderEffect);
  const removeShaderEffect = useEditorStore((s) => s.removeShaderEffect);
  const navigateDocs = useWorkspaceStore((s) => s.navigateDocs);
  const openShaderEditor = useShaderEditorStore((s) => s.openShaderEditor);
  // useId, not literal ids: the inspector can mount more than once, and a
  // repeated id sends the second <label for> to the first panel's control.
  const baseId = useId();
  const fieldId = (key: string) => `${baseId}-${key}`;

  const handleUpdate = useCallback(
    (partial: Partial<MaterialData>) => {
      if (primaryId && primaryMaterial) {
        updateMaterial(primaryId, { ...primaryMaterial, ...partial });
      }
    },
    [primaryId, primaryMaterial, updateMaterial]
  );

  const handleApplyPreset = useCallback(
    (preset: MaterialPreset) => {
      if (primaryId) {
        updateMaterial(primaryId, preset.data);
      }
    },
    [primaryId, updateMaterial]
  );

  const handleSaveToLibrary = useCallback(() => {
    if (!primaryMaterial) return;
    const name = window.prompt('Material name:');
    if (name && name.trim()) {
      saveCustomMaterial(name.trim(), primaryMaterial);
    }
  }, [primaryMaterial]);

  const handleShaderTypeChange = useCallback((newType: string) => {
    if (!primaryId) return;
    if (newType === 'none') {
      removeShaderEffect(primaryId);
    } else {
      // Apply default values for the selected shader
      updateShaderEffect(primaryId, {
        shaderType: newType,
        customColor: [1, 0.5, 0.2, 1],
        noiseScale: 5.0,
        emissionStrength: 2.0,
        dissolveThreshold: 0.5,
        dissolveEdgeWidth: 0.05,
        scanLineFrequency: 50.0,
        scanLineSpeed: 2.0,
        scrollSpeed: [0.1, 0.2],
        distortionStrength: 0.1,
        toonBands: 4,
        fresnelPower: 3.0,
      });
    }
  }, [primaryId, updateShaderEffect, removeShaderEffect]);

  const handleShaderParamChange = useCallback((param: string, value: unknown) => {
    if (!primaryId || !primaryShaderEffect) return;
    updateShaderEffect(primaryId, {
      ...primaryShaderEffect,
      [param]: value,
    });
  }, [primaryId, primaryShaderEffect, updateShaderEffect]);

  if (!primaryMaterial || !primaryId) return null;

  const baseColorHex = linearToHex(
    primaryMaterial.baseColor[0],
    primaryMaterial.baseColor[1],
    primaryMaterial.baseColor[2]
  );

  const emissiveHex = linearToHex(
    primaryMaterial.emissive[0],
    primaryMaterial.emissive[1],
    primaryMaterial.emissive[2]
  );

  const attColorHex = primaryMaterial.attenuationColor
    ? linearToHex(primaryMaterial.attenuationColor[0], primaryMaterial.attenuationColor[1], primaryMaterial.attenuationColor[2])
    : '#ffffff';

  const shaderType = primaryShaderEffect?.shaderType ?? 'none';

  return (
    <div className="border-t border-[var(--sf-border)] pt-4">
      <div className="mb-3 flex items-center justify-between">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-400">
          Material
        </h3>
        <button
          onClick={() => openShaderEditor()}
          className="flex items-center gap-1 rounded bg-[var(--sf-bg-surface)] px-2 py-1 text-[10px] text-zinc-400 hover:bg-[var(--sf-bg-elevated)] hover:text-zinc-300"
          title="Open Shader Editor"
        >
          <Layers className="h-3 w-3" />
          Shader Editor
        </button>
        <button onClick={() => navigateDocs('features/materials')} className="rounded p-0.5 text-zinc-400 hover:text-zinc-400" title="Documentation">
          <HelpCircle size={12} />
        </button>
      </div>

      <div className="space-y-3">
        {/* Shader Effect */}
        <CollapsibleSection title="Shader Effect" defaultOpen={shaderType !== 'none'}>
          <div className="flex items-center gap-2">
            <label htmlFor={fieldId('shader-type')} className="w-20 shrink-0 text-xs text-zinc-400">Type<InfoTooltip term="shaderType" /></label>
            <select
              id={fieldId('shader-type')}
              value={shaderType}
              onChange={(e) => handleShaderTypeChange(e.target.value)}
              className="flex-1 rounded border border-[var(--sf-border)] bg-[var(--sf-bg-surface)] px-1.5 py-0.5 text-xs text-zinc-300"
            >
              <option value="none">Standard PBR</option>
              <option value="dissolve">Dissolve</option>
              <option value="hologram">Hologram</option>
              <option value="force_field">Force Field</option>
              <option value="lava_flow">Lava / Flow</option>
              <option value="toon">Toon</option>
              <option value="fresnel_glow">Fresnel Glow</option>
              <option value="custom_wgsl">Custom WGSL (WebGPU)</option>
            </select>
          </div>

          {shaderType === 'custom_wgsl' && (
            <CustomWgslEditor className="mt-2" />
          )}

          {shaderType !== 'none' && shaderType !== 'custom_wgsl' && primaryShaderEffect && (
            <>
              {/* Common params */}
              <div className="flex items-center gap-2">
                <label htmlFor={fieldId('shader-color')} className="w-20 shrink-0 text-xs text-zinc-400">Color<InfoTooltip text="The color applied to this shader effect" /></label>
                <input
                  id={fieldId('shader-color')}
                  type="color"
                  value={linearToHex(primaryShaderEffect.customColor[0], primaryShaderEffect.customColor[1], primaryShaderEffect.customColor[2])}
                  onChange={(e) => {
                    const [r, g, b] = hexToLinear(e.target.value);
                    handleShaderParamChange('customColor', [r, g, b, primaryShaderEffect.customColor[3]]);
                  }}
                  className="h-6 w-8 cursor-pointer rounded border border-[var(--sf-border)] bg-transparent"
                />
              </div>
              <SliderRow
                label="Emission"
                value={primaryShaderEffect.emissionStrength}
                min={0}
                max={10}
                step={0.1}
                onChange={(v) => handleShaderParamChange('emissionStrength', v)}
                tooltipTerm="shaderEmission"
              />

              {/* Dissolve-specific */}
              {shaderType === 'dissolve' && (
                <>
                  <SliderRow label="Threshold" value={primaryShaderEffect.dissolveThreshold} min={0} max={1} step={0.01} onChange={(v) => handleShaderParamChange('dissolveThreshold', v)} tooltipTerm="dissolveThreshold" />
                  <SliderRow label="Edge Width" value={primaryShaderEffect.dissolveEdgeWidth} min={0} max={0.2} step={0.005} onChange={(v) => handleShaderParamChange('dissolveEdgeWidth', v)} tooltipTerm="dissolveEdgeWidth" />
                  <SliderRow label="Noise Scale" value={primaryShaderEffect.noiseScale} min={0.5} max={20} step={0.5} onChange={(v) => handleShaderParamChange('noiseScale', v)} tooltipTerm="noiseScale" />
                </>
              )}

              {/* Hologram-specific */}
              {shaderType === 'hologram' && (
                <>
                  <SliderRow label="Scan Freq" value={primaryShaderEffect.scanLineFrequency} min={10} max={200} step={1} onChange={(v) => handleShaderParamChange('scanLineFrequency', v)} tooltipTerm="scanFreq" />
                  <SliderRow label="Scan Speed" value={primaryShaderEffect.scanLineSpeed} min={0.5} max={10} step={0.1} onChange={(v) => handleShaderParamChange('scanLineSpeed', v)} tooltipTerm="scanSpeed" />
                </>
              )}

              {/* Force Field-specific */}
              {shaderType === 'force_field' && (
                <>
                  <SliderRow label="Fresnel" value={primaryShaderEffect.fresnelPower} min={1} max={10} step={0.1} onChange={(v) => handleShaderParamChange('fresnelPower', v)} tooltipTerm="fresnelPower" />
                  <SliderRow label="Noise Scale" value={primaryShaderEffect.noiseScale} min={0.5} max={20} step={0.5} onChange={(v) => handleShaderParamChange('noiseScale', v)} tooltipTerm="noiseScale" />
                </>
              )}

              {/* Lava/Flow-specific */}
              {shaderType === 'lava_flow' && (
                <>
                  <SliderRow label="Scroll X" value={primaryShaderEffect.scrollSpeed[0]} min={-2} max={2} step={0.1} onChange={(v) => handleShaderParamChange('scrollSpeed', [v, primaryShaderEffect.scrollSpeed[1]])} tooltipTerm="scrollX" />
                  <SliderRow label="Scroll Y" value={primaryShaderEffect.scrollSpeed[1]} min={-2} max={2} step={0.1} onChange={(v) => handleShaderParamChange('scrollSpeed', [primaryShaderEffect.scrollSpeed[0], v])} tooltipTerm="scrollY" />
                  <SliderRow label="Distortion" value={primaryShaderEffect.distortionStrength} min={0} max={1} step={0.01} onChange={(v) => handleShaderParamChange('distortionStrength', v)} tooltipTerm="distortion" />
                  <SliderRow label="Noise Scale" value={primaryShaderEffect.noiseScale} min={0.5} max={20} step={0.5} onChange={(v) => handleShaderParamChange('noiseScale', v)} tooltipTerm="noiseScale" />
                </>
              )}

              {/* Toon-specific */}
              {shaderType === 'toon' && (
                <SliderRow label="Bands" value={primaryShaderEffect.toonBands} min={2} max={8} step={1} onChange={(v) => handleShaderParamChange('toonBands', v)} tooltipTerm="toonBands" />
              )}

              {/* Fresnel Glow-specific */}
              {shaderType === 'fresnel_glow' && (
                <SliderRow label="Fresnel" value={primaryShaderEffect.fresnelPower} min={1} max={10} step={0.1} onChange={(v) => handleShaderParamChange('fresnelPower', v)} tooltipTerm="fresnelPower" />
              )}
            </>
          )}
        </CollapsibleSection>

        {/* Preset Selector */}
        <PresetSelector onApply={handleApplyPreset} onSaveToLibrary={handleSaveToLibrary} />


        {/* Base Color */}
        <div className="flex items-center gap-2">
          <label htmlFor={fieldId('base-color')} className="w-20 shrink-0 text-xs text-zinc-400">Color<InfoTooltip term="baseColor" /></label>
          <input
            id={fieldId('base-color')}
            type="color"
            value={baseColorHex}
            onChange={(e) => {
              const [r, g, b] = hexToLinear(e.target.value);
              handleUpdate({ baseColor: [r, g, b, primaryMaterial.baseColor[3]] });
            }}
            className="h-6 w-8 cursor-pointer rounded border border-[var(--sf-border)] bg-transparent"
          />
          <span className="text-xs text-zinc-400">{baseColorHex}</span>
        </div>

        {/* Alpha (opacity) */}
        <SliderRow
          label="Opacity"
          value={primaryMaterial.baseColor[3]}
          onChange={(v) =>
            handleUpdate({
              baseColor: [
                primaryMaterial.baseColor[0],
                primaryMaterial.baseColor[1],
                primaryMaterial.baseColor[2],
                v,
              ],
              alphaMode: v < 1 ? 'blend' : 'opaque',
            })
          }
          tooltipTerm="opacity"
        />

        {/* Metallic */}
        <div className="flex items-center gap-2">
          <label htmlFor={fieldId('metallic')} className="w-20 shrink-0 text-xs text-zinc-400">Metallic<InfoTooltip term="metallic" /></label>
          <input
            id={fieldId('metallic')}
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={primaryMaterial.metallic}
            onChange={(e) => handleUpdate({ metallic: parseFloat(e.target.value) })}
            className="h-1 flex-1 cursor-pointer appearance-none rounded bg-[var(--sf-bg-elevated)]
              [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:w-3
              [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full
              [&::-webkit-slider-thumb]:bg-[var(--sf-border-strong)]"
          />
          <span className="w-10 text-right text-xs tabular-nums text-zinc-400">
            {primaryMaterial.metallic.toFixed(2)}
          </span>
        </div>

        {/* Roughness */}
        <div className="flex items-center gap-2">
          <label htmlFor={fieldId('roughness')} className="w-20 shrink-0 text-xs text-zinc-400">Roughness<InfoTooltip term="roughness" /></label>
          <input
            id={fieldId('roughness')}
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={primaryMaterial.perceptualRoughness}
            onChange={(e) => handleUpdate({ perceptualRoughness: parseFloat(e.target.value) })}
            className="h-1 flex-1 cursor-pointer appearance-none rounded bg-[var(--sf-bg-elevated)]
              [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:w-3
              [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full
              [&::-webkit-slider-thumb]:bg-[var(--sf-border-strong)]"
          />
          <span className="w-10 text-right text-xs tabular-nums text-zinc-400">
            {primaryMaterial.perceptualRoughness.toFixed(2)}
          </span>
        </div>

        {/* Reflectance */}
        <div className="flex items-center gap-2">
          <label htmlFor={fieldId('reflectance')} className="w-20 shrink-0 text-xs text-zinc-400">Reflectance<InfoTooltip term="reflectance" /></label>
          <input
            id={fieldId('reflectance')}
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={primaryMaterial.reflectance}
            onChange={(e) => handleUpdate({ reflectance: parseFloat(e.target.value) })}
            className="h-1 flex-1 cursor-pointer appearance-none rounded bg-[var(--sf-bg-elevated)]
              [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:w-3
              [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full
              [&::-webkit-slider-thumb]:bg-[var(--sf-border-strong)]"
          />
          <span className="w-10 text-right text-xs tabular-nums text-zinc-400">
            {primaryMaterial.reflectance.toFixed(2)}
          </span>
        </div>

        {/* Emissive */}
        <div className="flex items-center gap-2">
          <label htmlFor={fieldId('emissive')} className="w-20 shrink-0 text-xs text-zinc-400">Emissive<InfoTooltip term="emissive" /></label>
          <input
            id={fieldId('emissive')}
            type="color"
            value={emissiveHex}
            onChange={(e) => {
              const [r, g, b] = hexToLinear(e.target.value);
              handleUpdate({ emissive: [r, g, b, primaryMaterial.emissive[3]] });
            }}
            className="h-6 w-8 cursor-pointer rounded border border-[var(--sf-border)] bg-transparent"
          />
          <span className="text-xs text-zinc-400">{emissiveHex}</span>
        </div>

        {/* Emissive intensity */}
        <SliderRow
          label="Emissive Str."
          value={primaryMaterial.emissive[3]}
          min={0}
          max={10}
          step={0.1}
          onChange={(v) =>
            handleUpdate({
              emissive: [
                primaryMaterial.emissive[0],
                primaryMaterial.emissive[1],
                primaryMaterial.emissive[2],
                v,
              ],
            })
          }
          tooltipTerm="emissiveStrength"
        />

        {/* Double Sided */}
        <div className="flex items-center gap-2">
          <label htmlFor={fieldId('double-sided')} className="w-20 shrink-0 text-xs text-zinc-400">Double Sided<InfoTooltip term="doubleSided" /></label>
          <input
            id={fieldId('double-sided')}
            type="checkbox"
            checked={primaryMaterial.doubleSided}
            onChange={(e) => handleUpdate({ doubleSided: e.target.checked })}
            className="h-3.5 w-3.5 rounded border-[var(--sf-border)] bg-[var(--sf-bg-surface)] text-blue-500
              focus:ring-1 focus:ring-blue-500 focus:ring-offset-0"
          />
        </div>

        {/* Unlit */}
        <div className="flex items-center gap-2">
          <label htmlFor={fieldId('unlit')} className="w-20 shrink-0 text-xs text-zinc-400">Unlit<InfoTooltip term="unlit" /></label>
          <input
            id={fieldId('unlit')}
            type="checkbox"
            checked={primaryMaterial.unlit}
            onChange={(e) => handleUpdate({ unlit: e.target.checked })}
            className="h-3.5 w-3.5 rounded border-[var(--sf-border)] bg-[var(--sf-bg-surface)] text-blue-500
              focus:ring-1 focus:ring-blue-500 focus:ring-offset-0"
          />
        </div>

        {/* Texture Slots */}
        <div className="mt-2 border-t border-[var(--sf-border)] pt-2">
          <div className="mb-2 flex items-center justify-between">
            <h4 className="text-[10px] font-semibold uppercase tracking-wide text-zinc-400">
              Textures<InfoTooltip term="textures" />
            </h4>
            <button
              onClick={() => setGenerateTextureOpen(true)}
              className="flex items-center gap-1 rounded bg-purple-900/30 px-2 py-0.5 text-[10px] text-purple-400 hover:bg-purple-900/50"
              title="Generate texture with AI"
            >
              <Sparkles size={10} />
              Generate
            </button>
          </div>
          <div className="space-y-2">
            <TextureSlot label="Base Color" slot="base_color" textureRef={primaryMaterial.baseColorTexture} entityId={primaryId} tooltipTerm="baseColorTexture" />
            <TextureSlot label="Normal Map" slot="normal_map" textureRef={primaryMaterial.normalMapTexture} entityId={primaryId} tooltipTerm="normalMap" />
            <TextureSlot label="Metal/Rough" slot="metallic_roughness" textureRef={primaryMaterial.metallicRoughnessTexture} entityId={primaryId} tooltipTerm="metalRoughTexture" />
            <TextureSlot label="Emissive" slot="emissive" textureRef={primaryMaterial.emissiveTexture} entityId={primaryId} tooltipTerm="emissiveTexture" />
            <TextureSlot label="Occlusion" slot="occlusion" textureRef={primaryMaterial.occlusionTexture} entityId={primaryId} tooltipTerm="occlusionTexture" />
          </div>
        </div>

        {/* UV Transform (E-1a) */}
        <CollapsibleSection title="UV Transform">
          <SliderRow label="Offset X" value={primaryMaterial.uvOffset?.[0] ?? 0} min={-10} max={10} step={0.01} onChange={(v) => handleUpdate({ uvOffset: [v, primaryMaterial.uvOffset?.[1] ?? 0] })} tooltipTerm="uvOffsetX" />
          <SliderRow label="Offset Y" value={primaryMaterial.uvOffset?.[1] ?? 0} min={-10} max={10} step={0.01} onChange={(v) => handleUpdate({ uvOffset: [primaryMaterial.uvOffset?.[0] ?? 0, v] })} tooltipTerm="uvOffsetY" />
          <SliderRow label="Scale X" value={primaryMaterial.uvScale?.[0] ?? 1} min={0.01} max={20} step={0.01} onChange={(v) => handleUpdate({ uvScale: [v, primaryMaterial.uvScale?.[1] ?? 1] })} tooltipTerm="uvScaleX" />
          <SliderRow label="Scale Y" value={primaryMaterial.uvScale?.[1] ?? 1} min={0.01} max={20} step={0.01} onChange={(v) => handleUpdate({ uvScale: [primaryMaterial.uvScale?.[0] ?? 1, v] })} tooltipTerm="uvScaleY" />
          <SliderRow
            label="Rotation"
            value={Math.round((primaryMaterial.uvRotation ?? 0) * 180 / Math.PI)}
            min={0} max={360} step={1}
            onChange={(v) => handleUpdate({ uvRotation: v * Math.PI / 180 })}
            tooltipTerm="uvRotation"
          />
        </CollapsibleSection>

        {/* Parallax Mapping (E-1b) */}
        <CollapsibleSection title="Parallax Mapping">
          <TextureSlot label="Depth Map" slot="depth_map" textureRef={primaryMaterial.depthMapTexture} entityId={primaryId} tooltipTerm="depthMap" />
          <SliderRow label="Depth Scale" value={primaryMaterial.parallaxDepthScale ?? 0.1} min={0} max={0.5} step={0.005} onChange={(v) => handleUpdate({ parallaxDepthScale: v })} tooltipTerm="depthScale" />
          <div className="flex items-center gap-2">
            <label htmlFor={fieldId('parallax-method')} className="w-20 shrink-0 text-xs text-zinc-400">Method<InfoTooltip term="parallaxMethod" /></label>
            <select
              id={fieldId('parallax-method')}
              value={primaryMaterial.parallaxMappingMethod ?? 'occlusion'}
              onChange={(e) => handleUpdate({ parallaxMappingMethod: e.target.value as 'occlusion' | 'relief' })}
              className="flex-1 rounded border border-[var(--sf-border)] bg-[var(--sf-bg-surface)] px-1.5 py-0.5 text-xs text-zinc-300"
            >
              <option value="occlusion">Occlusion</option>
              <option value="relief">Relief</option>
            </select>
          </div>
          <SliderRow label="Max Layers" value={primaryMaterial.maxParallaxLayerCount ?? 16} min={1} max={128} step={1} onChange={(v) => handleUpdate({ maxParallaxLayerCount: v })} tooltipTerm="parallaxMaxLayers" />
          {(primaryMaterial.parallaxMappingMethod === 'relief') && (
            <SliderRow label="Relief Steps" value={primaryMaterial.parallaxReliefMaxSteps ?? 5} min={1} max={32} step={1} onChange={(v) => handleUpdate({ parallaxReliefMaxSteps: v })} tooltipTerm="parallaxReliefSteps" />
          )}
        </CollapsibleSection>

        {/* Clearcoat (E-1c) */}
        <CollapsibleSection title="Clearcoat">
          <SliderRow label="Intensity" value={primaryMaterial.clearcoat ?? 0} onChange={(v) => handleUpdate({ clearcoat: v })} tooltipTerm="clearcoatIntensity" />
          <SliderRow label="Roughness" value={primaryMaterial.clearcoatPerceptualRoughness ?? 0.5} onChange={(v) => handleUpdate({ clearcoatPerceptualRoughness: v })} tooltipTerm="clearcoatRoughness" />
          <TextureSlot label="Coat Map" slot="clearcoat" textureRef={primaryMaterial.clearcoatTexture} entityId={primaryId} tooltipTerm="clearcoatMap" />
          <TextureSlot label="Rough Map" slot="clearcoat_roughness" textureRef={primaryMaterial.clearcoatRoughnessTexture} entityId={primaryId} tooltipTerm="clearcoatRoughMap" />
          <TextureSlot label="Normal Map" slot="clearcoat_normal" textureRef={primaryMaterial.clearcoatNormalTexture} entityId={primaryId} tooltipTerm="clearcoatNormal" />
        </CollapsibleSection>

        {/* Transmission (E-1d) */}
        <CollapsibleSection title="Transmission">
          <SliderRow label="Specular" value={primaryMaterial.specularTransmission ?? 0} onChange={(v) => handleUpdate({ specularTransmission: v })} tooltipTerm="specularTransmission" />
          <SliderRow label="Diffuse" value={primaryMaterial.diffuseTransmission ?? 0} onChange={(v) => handleUpdate({ diffuseTransmission: v })} tooltipTerm="diffuseTransmission" />
          <div>
            <SliderRow label="IOR" value={primaryMaterial.ior ?? 1.5} min={1.0} max={3.0} step={0.01} onChange={(v) => handleUpdate({ ior: v })} tooltipTerm="ior" />
            <div className="ml-24 mt-0.5 flex flex-wrap gap-x-2 text-[9px] text-zinc-400">
              {Object.entries(IOR_HINTS).map(([name, val]) => (
                <span key={name}>{name} {val}</span>
              ))}
            </div>
          </div>
          <SliderRow label="Thickness" value={primaryMaterial.thickness ?? 0} min={0} max={10} step={0.01} onChange={(v) => handleUpdate({ thickness: v })} tooltipTerm="transmissionThickness" />
          <div className="flex items-center gap-2">
            {/* The label names the distance slider; the checkbox beside it
                is the separate "Infinite" switch, named on its own. The
                slider is absent while "Infinite" is on, so `for` is too. */}
            <label
              htmlFor={primaryMaterial.attenuationDistance != null ? fieldId('attenuation-distance') : undefined}
              className="w-20 shrink-0 text-xs text-zinc-400">Atten. Dist.<InfoTooltip term="attenuationDist" /></label>
            <input
              type="checkbox"
              checked={primaryMaterial.attenuationDistance == null}
              onChange={(e) => handleUpdate({ attenuationDistance: e.target.checked ? null : 10 })}
              className="h-3 w-3 rounded border-[var(--sf-border)] bg-[var(--sf-bg-surface)] text-blue-500"
              aria-label="Infinite attenuation distance"
              title="Infinite attenuation distance"
            />
            <span className="text-[10px] text-zinc-400">Infinite</span>
            {primaryMaterial.attenuationDistance != null && (
              <input
                id={fieldId('attenuation-distance')}
                type="range"
                min={0.01}
                max={1000}
                step={0.1}
                value={primaryMaterial.attenuationDistance}
                onChange={(e) => handleUpdate({ attenuationDistance: parseFloat(e.target.value) })}
                className="h-1 flex-1 cursor-pointer appearance-none rounded bg-[var(--sf-bg-elevated)]
                  [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:w-3
                  [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full
                  [&::-webkit-slider-thumb]:bg-[var(--sf-border-strong)]"
              />
            )}
          </div>
          <div className="flex items-center gap-2">
            <label htmlFor={fieldId('attenuation-color')} className="w-20 shrink-0 text-xs text-zinc-400">Atten. Color<InfoTooltip term="attenuationColor" /></label>
            <input
              id={fieldId('attenuation-color')}
              type="color"
              value={attColorHex}
              onChange={(e) => {
                const [r, g, b] = hexToLinear(e.target.value);
                handleUpdate({ attenuationColor: [r, g, b] });
              }}
              className="h-6 w-8 cursor-pointer rounded border border-[var(--sf-border)] bg-transparent"
            />
            <span className="text-xs text-zinc-400">{attColorHex}</span>
          </div>
          {/* Tooltip warning for alpha mode */}
          {(primaryMaterial.specularTransmission ?? 0) > 0 && primaryMaterial.alphaMode === 'opaque' && (
            <p className="ml-24 text-[10px] text-amber-500">
              Tip: Set alpha mode to Blend for correct transmission rendering.
            </p>
          )}
        </CollapsibleSection>
      </div>

      {/* Generation dialog */}
      {primaryId && (
        <GenerateTextureDialog
          isOpen={generateTextureOpen}
          onClose={() => setGenerateTextureOpen(false)}
          entityId={primaryId}
        />
      )}
    </div>
  );
});
