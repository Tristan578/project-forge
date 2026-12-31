import React, { useState, useCallback, useEffect, useId } from 'react';
import { useEditorStore, getCommandDispatcher } from '@/stores/editorStore';
import { usePerformanceStore } from '@/stores/performanceStore';
import { readObject } from '@/lib/engine/objectState';

interface LodConfig {
  lodDistances: [number, number, number];
  autoGenerate: boolean;
  lodRatios: [number, number, number];
}

/** What the engine takes for an object without settings (`LodData::default`). */
const DEFAULT_LOD_CONFIG: LodConfig = {
  lodDistances: [20, 50, 100],
  autoGenerate: false,
  lodRatios: [0.5, 0.25, 0.1],
};

export function LodInspector() {
  // useId, not literal ids: the panel can mount more than once, and a
  // repeated id sends the second <label for> to the first panel's control.
  const baseId = useId();
  const fieldId = (key: string) => `${baseId}-${key}`;
  const selectedIds = useEditorStore((state) => state.selectedIds);
  const sceneGraph = useEditorStore((state) => state.sceneGraph);

  const primaryId = Array.from(selectedIds)[0];
  const currentLod = usePerformanceStore((state) => primaryId ? (state.lodLevels[primaryId] ?? 0) : 0);

  const [lodConfig, setLodConfig] = useState<LodConfig>(DEFAULT_LOD_CONFIG);
  const [backend, setBackend] = useState<'qem' | 'fast'>('qem');
  const [generateStatus, setGenerateStatus] = useState<string | null>(null);

  // The object's own settings, which the engine keeps.
  useEffect(() => {
    const dispatch = getCommandDispatcher();
    if (!primaryId || !dispatch) return;
    let selected = true;
    void readObject(dispatch, primaryId).then((object) => {
      if (!selected) return;
      const lod = object?.found ? object.lod : null;
      setLodConfig(lod
        ? { lodDistances: lod.lod_distances, autoGenerate: lod.auto_generate, lodRatios: lod.lod_ratios }
        : DEFAULT_LOD_CONFIG);
      setGenerateStatus(null);
    });
    return () => { selected = false; };
  }, [primaryId]);

  const entity = primaryId ? sceneGraph.nodes[primaryId] : null;

  const dispatchToEngine = useCallback((command: string, payload: unknown) => {
    const dispatch = getCommandDispatcher();
    if (dispatch) dispatch(command, payload);
  }, []);

  const handleDistanceChange = useCallback(
    (index: number, value: number) => {
      const newDistances: [number, number, number] = [...lodConfig.lodDistances] as [number, number, number];
      newDistances[index] = value;
      setLodConfig((prev) => ({ ...prev, lodDistances: newDistances }));
    },
    [lodConfig.lodDistances]
  );

  const handleRatioChange = useCallback(
    (index: number, value: number) => {
      const newRatios: [number, number, number] = [...lodConfig.lodRatios] as [number, number, number];
      newRatios[index] = value;
      setLodConfig((prev) => ({ ...prev, lodRatios: newRatios }));
    },
    [lodConfig.lodRatios]
  );

  const handleBackendChange = useCallback(
    (newBackend: 'qem' | 'fast') => {
      setBackend(newBackend);
      dispatchToEngine('set_simplification_backend', { backend: newBackend });
    },
    [dispatchToEngine]
  );

  const handleAutoGenerateToggle = useCallback(() => {
    const newValue = !lodConfig.autoGenerate;
    setLodConfig((prev) => ({ ...prev, autoGenerate: newValue }));
    if (primaryId) {
      dispatchToEngine('set_lod', {
        entityId: primaryId,
        lodDistances: lodConfig.lodDistances,
        autoGenerate: newValue,
        lodRatios: lodConfig.lodRatios,
      });
    }
  }, [lodConfig, primaryId, dispatchToEngine]);

  const handleGenerateLods = useCallback(() => {
    if (primaryId) {
      dispatchToEngine('set_lod', {
        entityId: primaryId,
        lodDistances: lodConfig.lodDistances,
        autoGenerate: lodConfig.autoGenerate,
        lodRatios: lodConfig.lodRatios,
      });
      dispatchToEngine('generate_lods', { entityId: primaryId });
      const backendLabel = backend === 'fast' ? 'Fast (position-only)' : 'QEM (attribute-preserving)';
      setGenerateStatus(`LOD meshes generated via ${backendLabel} simplification. Distance-based switching is active.`);
    }
  }, [primaryId, lodConfig, backend, dispatchToEngine]);

  if (!entity) {
    return null;
  }

  // Only show for mesh entities (check components array)
  const isMesh = entity.components?.some((comp) =>
    ['Mesh3d', 'Transform'].includes(comp)
  );
  if (!isMesh) {
    return null;
  }

  const lodLabels = ['Full', 'Medium', 'Low', 'Lowest'];

  return (
    <div className="border-t border-zinc-700 pt-3 mt-3">
      <h3 className="text-sm font-medium mb-3">LOD (Level of Detail)</h3>

      {/* Auto Generate Toggle */}
      <label className="flex items-center gap-2 mb-3">
        <input
          type="checkbox"
          checked={lodConfig.autoGenerate}
          onChange={handleAutoGenerateToggle}
          className="rounded"
        />
        <span className="text-sm">Auto-generate LODs</span>
      </label>

      {/* LOD Distances */}
      <div className="space-y-3 mb-3">
        <div>
          <label htmlFor={fieldId('lod1-distance')} className="text-xs text-zinc-400 block mb-1">LOD1 Distance</label>
          <input
            id={fieldId('lod1-distance')}
            type="range"
            min="5"
            max="200"
            step="5"
            value={lodConfig.lodDistances[0]}
            onChange={(e) => handleDistanceChange(0, parseFloat(e.target.value))}
            className="w-full"
          />
          <div className="text-xs text-zinc-400 text-right">{lodConfig.lodDistances[0]}m</div>
        </div>

        <div>
          <label htmlFor={fieldId('lod2-distance')} className="text-xs text-zinc-400 block mb-1">LOD2 Distance</label>
          <input
            id={fieldId('lod2-distance')}
            type="range"
            min="10"
            max="300"
            step="10"
            value={lodConfig.lodDistances[1]}
            onChange={(e) => handleDistanceChange(1, parseFloat(e.target.value))}
            className="w-full"
          />
          <div className="text-xs text-zinc-400 text-right">{lodConfig.lodDistances[1]}m</div>
        </div>

        <div>
          <label htmlFor={fieldId('lod3-distance')} className="text-xs text-zinc-400 block mb-1">LOD3 Distance</label>
          <input
            id={fieldId('lod3-distance')}
            type="range"
            min="20"
            max="500"
            step="20"
            value={lodConfig.lodDistances[2]}
            onChange={(e) => handleDistanceChange(2, parseFloat(e.target.value))}
            className="w-full"
          />
          <div className="text-xs text-zinc-400 text-right">{lodConfig.lodDistances[2]}m</div>
        </div>
      </div>

      {/* Triangle Reduction Ratios */}
      <div className="space-y-3 mb-3">
        <div>
          <label htmlFor={fieldId('lod1-quality')} className="text-xs text-zinc-400 block mb-1">LOD1 Quality (50% default)</label>
          <input
            id={fieldId('lod1-quality')}
            type="range"
            min="0.1"
            max="1"
            step="0.1"
            value={lodConfig.lodRatios[0]}
            onChange={(e) => handleRatioChange(0, parseFloat(e.target.value))}
            className="w-full"
          />
          <div className="text-xs text-zinc-400 text-right">{Math.round(lodConfig.lodRatios[0] * 100)}%</div>
        </div>

        <div>
          <label htmlFor={fieldId('lod2-quality')} className="text-xs text-zinc-400 block mb-1">LOD2 Quality (25% default)</label>
          <input
            id={fieldId('lod2-quality')}
            type="range"
            min="0.1"
            max="1"
            step="0.1"
            value={lodConfig.lodRatios[1]}
            onChange={(e) => handleRatioChange(1, parseFloat(e.target.value))}
            className="w-full"
          />
          <div className="text-xs text-zinc-400 text-right">{Math.round(lodConfig.lodRatios[1] * 100)}%</div>
        </div>

        <div>
          <label htmlFor={fieldId('lod3-quality')} className="text-xs text-zinc-400 block mb-1">LOD3 Quality (10% default)</label>
          <input
            id={fieldId('lod3-quality')}
            type="range"
            min="0.1"
            max="1"
            step="0.1"
            value={lodConfig.lodRatios[2]}
            onChange={(e) => handleRatioChange(2, parseFloat(e.target.value))}
            className="w-full"
          />
          <div className="text-xs text-zinc-400 text-right">{Math.round(lodConfig.lodRatios[2] * 100)}%</div>
        </div>
      </div>

      {/* Simplification Backend Selector */}
      <div className="mb-3">
        <label htmlFor={fieldId('simplification-algorithm')} className="text-xs text-zinc-400 block mb-1">Simplification Algorithm</label>
        <select
          id={fieldId('simplification-algorithm')}
          value={backend}
          onChange={(e) => {
            const v = e.target.value;
            if (v === 'qem' || v === 'fast') handleBackendChange(v);
          }}
          className="w-full bg-zinc-800 border border-zinc-600 rounded px-2 py-1 text-sm"
        >
          <option value="qem">QEM — attribute-preserving (recommended)</option>
          <option value="fast">Fast — position-only (lower quality)</option>
        </select>
      </div>

      {/* Generate LODs Button */}
      <button
        onClick={handleGenerateLods}
        className="w-full px-3 py-2 bg-indigo-600 hover:bg-indigo-700 rounded text-sm transition-colors"
      >
        Generate LOD Meshes
      </button>

      {/* Status Message */}
      {generateStatus && (
        <div className="mt-2 text-xs text-amber-400 bg-amber-900/20 rounded px-2 py-1.5">
          {generateStatus}
        </div>
      )}

      {/* Current LOD Level Display */}
      <div className="mt-3 text-xs text-zinc-400">
        Current LOD: Level {currentLod} ({lodLabels[currentLod] ?? 'Unknown'})
      </div>
    </div>
  );
}
