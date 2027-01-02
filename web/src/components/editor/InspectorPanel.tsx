/** Selection-dependent entity Inspector chrome and deferred scene-wide settings. */
'use client';

import { useState, useRef, useCallback, memo, useId } from 'react';
import { Copy, ClipboardPaste, MousePointerClick, Plus } from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { useEditorStore } from '@/stores/editorStore';
import { useChatStore } from '@/stores/chatStore';
import { Vec3Input } from './Vec3Input';
import { LightInspector } from './LightInspector';
import { MaterialInspector } from './MaterialInspector';
import { SceneSettings } from './SceneSettings';
import { InputBindingsPanel } from './InputBindingsPanel';
import { PhysicsInspector } from './PhysicsInspector';
import { Physics2dInspector } from './Physics2dInspector';
import { AudioInspector } from './AudioInspector';
import { ParticleInspector } from './ParticleInspector';
import { AnimationInspector } from './AnimationInspector';
import { AnimationClipInspector } from './AnimationClipInspector';
import { TerrainInspector } from './TerrainInspector';
import { JointInspector } from './JointInspector';
import { GameComponentInspector } from './GameComponentInspector';
import { GameCameraInspector } from './GameCameraInspector';
import { SpriteInspector } from './SpriteInspector';
import { SpriteAnimationInspector } from './SpriteAnimationInspector';
import { SkeletonInspector } from './SkeletonInspector';
import { Camera2dInspector } from './Camera2dInspector';
import { TilemapInspector } from './TilemapInspector';
import { ReverbZoneInspector } from './ReverbZoneInspector';
import { EditModeInspector } from './EditModeInspector';
import AdaptiveMusicInspector from './AdaptiveMusicInspector';
import { LodInspector } from './LodInspector';
import { InspectorErrorBoundary } from './InspectorErrorBoundary';
import { CollapsibleSection } from './CollapsibleSection';
import { InfoTooltip } from '@/components/ui/InfoTooltip';
import {
  copyTransformProperty,
  copyFullTransform,
  getPropertyFromClipboard,
  readTransformFromClipboard,
} from '@/lib/transformClipboard';
import { radToDeg, degToRad } from '@/lib/colorUtils';
import { useComplexityStore } from '@/stores/complexitySlice';

const EMPTY_COMPONENTS: string[] = [];

/**
 * Renders scene settings without selection or the selected entity's inspectors.
 * Name blur/Enter commits; Escape cancels that edit without a blur commit.
 * Transform actions remain independent of their disclosure toggle.
 * @returns The named Inspector region and controls appropriate to store selection.
 */
export const InspectorPanel = memo(function InspectorPanel() {
  const nameId = useId();
  const isSectionVisible = useComplexityStore((s) => s.isInspectorSectionVisible);
  const primaryId = useEditorStore((s) => s.primaryId);
  const describedId = useEditorStore((s) => s.describedId);
  const sceneEmpty = useEditorStore((s) => s.sceneGraph.rootIds.length === 0);
  const primaryName = useEditorStore((s) => s.primaryName);
  const primaryTransform = useEditorStore((s) => s.primaryTransform);
  const engineMode = useEditorStore((s) => s.engineMode);
  const primaryLight = useEditorStore((s) => s.primaryLight);
  const updateTransform = useEditorStore((s) => s.updateTransform);
  const renameEntity = useEditorStore((s) => s.renameEntity);
  const allScripts = useEditorStore((s) => s.allScripts);
  const setRightPanelTab = useChatStore((s) => s.setRightPanelTab);
  const hasScript = primaryId ? !!allScripts[primaryId] : false;
  const projectType = useEditorStore((s) => s.projectType);
  const entityComponents = useEditorStore((s) =>
    primaryId ? (s.sceneGraph.nodes[primaryId]?.components ?? EMPTY_COMPONENTS) : EMPTY_COMPONENTS
  );
  const is2D = projectType === '2d';
  const skeletons2d = useEditorStore((s) => s.skeletons2d);
  const hasSkeleton = primaryId ? !!skeletons2d[primaryId] : false;

  const [localName, setLocalName] = useState(primaryName ?? '');
  const [trackedPrimaryId, setTrackedPrimaryId] = useState(primaryId);
  const nameInputRef = useRef<HTMLInputElement>(null);
  // Escape blurs the field to leave edit mode; the blur handler must NOT then
  // commit the discarded value, so Escape arms this one-shot cancel guard.
  const cancelNameBlurCommitRef = useRef(false);

  // Reset local name when selection changes (avoiding useEffect with setState)
  if (primaryId !== trackedPrimaryId) {
    setTrackedPrimaryId(primaryId);
    setLocalName(primaryName ?? '');
  }

  const handleNameBlur = () => {
    if (cancelNameBlurCommitRef.current) {
      // Escape just fired: discard the unconfirmed edit and leave focus.
      cancelNameBlurCommitRef.current = false;
      return;
    }
    if (primaryId && localName !== primaryName) {
      renameEntity(primaryId, localName);
    }
  };

  const handleNameKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      nameInputRef.current?.blur();
    } else if (e.key === 'Escape') {
      setLocalName(primaryName ?? '');
      cancelNameBlurCommitRef.current = true;
      nameInputRef.current?.blur();
    }
  };

  const handlePositionChange = useCallback(
    (value: [number, number, number]) => {
      if (primaryId) {
        updateTransform(primaryId, 'position', value);
      }
    },
    [primaryId, updateTransform]
  );

  const handleRotationChange = useCallback(
    (valueDeg: [number, number, number]) => {
      if (primaryId) {
        // Convert from degrees to radians before sending
        const valueRad: [number, number, number] = [
          degToRad(valueDeg[0]),
          degToRad(valueDeg[1]),
          degToRad(valueDeg[2]),
        ];
        updateTransform(primaryId, 'rotation', valueRad);
      }
    },
    [primaryId, updateTransform]
  );

  const handleScaleChange = useCallback(
    (value: [number, number, number]) => {
      if (primaryId) {
        updateTransform(primaryId, 'scale', value);
      }
    },
    [primaryId, updateTransform]
  );

  // Copy handlers
  const handleCopyPosition = useCallback(() => {
    if (primaryTransform) {
      void copyTransformProperty('position', primaryTransform.position);
    }
  }, [primaryTransform]);

  const handleCopyRotation = useCallback(() => {
    if (primaryTransform) {
      const rotationDeg: [number, number, number] = [
        radToDeg(primaryTransform.rotation[0]),
        radToDeg(primaryTransform.rotation[1]),
        radToDeg(primaryTransform.rotation[2]),
      ];
      void copyTransformProperty('rotation', rotationDeg);
    }
  }, [primaryTransform]);

  const handleCopyScale = useCallback(() => {
    if (primaryTransform) {
      void copyTransformProperty('scale', primaryTransform.scale);
    }
  }, [primaryTransform]);

  const handleCopyAll = useCallback(() => {
    if (primaryTransform) {
      const rotationDeg: [number, number, number] = [
        radToDeg(primaryTransform.rotation[0]),
        radToDeg(primaryTransform.rotation[1]),
        radToDeg(primaryTransform.rotation[2]),
      ];
      void copyFullTransform(primaryTransform.position, rotationDeg, primaryTransform.scale);
    }
  }, [primaryTransform]);

  // Paste handlers
  const handlePastePosition = useCallback(async () => {
    const value = await getPropertyFromClipboard('position');
    if (value) {
      handlePositionChange(value);
    }
  }, [handlePositionChange]);

  const handlePasteRotation = useCallback(async () => {
    const value = await getPropertyFromClipboard('rotation');
    if (value) {
      handleRotationChange(value);
    }
  }, [handleRotationChange]);

  const handlePasteScale = useCallback(async () => {
    const value = await getPropertyFromClipboard('scale');
    if (value) {
      handleScaleChange(value);
    }
  }, [handleScaleChange]);

  const handlePasteAll = useCallback(async () => {
    const data = await readTransformFromClipboard();
    if (!data) return;

    if (data.position) {
      handlePositionChange(data.position);
    }
    if (data.rotation) {
      handleRotationChange(data.rotation);
    }
    if (data.scale) {
      handleScaleChange(data.scale);
    }
  }, [handlePositionChange, handleRotationChange, handleScaleChange]);

  // No selection — show empty state hint + Scene Settings
  if (!primaryId) {
    return (
      <div
        role="region"
        aria-label="Inspector"
        className="flex h-full flex-col bg-[var(--sf-bg-app)] px-3 py-4 overflow-y-auto"
      >
        <EmptyState
          icon={sceneEmpty ? Plus : MousePointerClick}
          title={sceneEmpty ? 'Empty scene' : 'Select an entity'}
          description={sceneEmpty
            ? 'Use the Add Entity button to add your first entity, or use the AI chat to describe what you want to build'
            : 'Click an entity in the viewport or hierarchy to inspect its properties'}
          className="mb-4"
        />
        <h2 className="mb-4 text-sm font-semibold text-zinc-300">Scene Settings</h2>
        <SceneSettings />
        <InputBindingsPanel />
      </div>
    );
  }

  // The optimistic selection can precede the engine's description by a frame.
  // Never mount mutation controls with component buffers belonging to the old
  // entity (or missing data mistaken for absent components). In Play/Pause the
  // engine does not answer a new selection until Stop.
  if (primaryId !== describedId || !primaryTransform) {
    const running = engineMode === 'play' || engineMode === 'paused';
    return (
      <div role="region" aria-label="Inspector" className="flex h-full flex-col bg-[var(--sf-bg-app)] px-3 py-4 overflow-y-auto">
        <h2 className="mb-4 text-sm font-semibold text-[var(--sf-text)]">{primaryName ?? 'Inspector'}</h2>
        <p role="status" className="text-xs text-[var(--sf-text-secondary)]">
          {running ? 'The details of this object come back when you press Stop.' : 'Waiting for engine data...'}
        </p>
        {!running && <div aria-hidden="true" className="mt-4 space-y-3">
          <div className="h-3 w-24 animate-pulse rounded bg-[var(--sf-bg-surface)]" />
          <div className="h-8 w-full animate-pulse rounded bg-[var(--sf-bg-surface)]" />
          <div className="h-8 w-full animate-pulse rounded bg-[var(--sf-bg-surface)]" />
        </div>}
      </div>
    );
  }

  // Get rotation in degrees for display
  const rotationDeg: [number, number, number] = primaryTransform
    ? [
        radToDeg(primaryTransform.rotation[0]),
        radToDeg(primaryTransform.rotation[1]),
        radToDeg(primaryTransform.rotation[2]),
      ]
    : [0, 0, 0];

  const buttonClass = `
    min-h-11 min-w-11 inline-flex items-center justify-center
    rounded transition-opacity duration-150
    text-zinc-400 hover:text-zinc-200 hover:bg-[var(--sf-bg-elevated)]
    opacity-60 hover:opacity-100
    focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)] focus-visible:opacity-100
  `;

  return (
    <div
      role="region"
      aria-label="Inspector"
      className="flex h-full flex-col bg-zinc-900 px-3 py-4 overflow-y-auto"
    >
      <h2 className="mb-4 text-sm font-semibold text-zinc-300">Inspector</h2>

      {/* Name field */}
      <div className="mb-4">
        <label htmlFor={nameId} className="mb-1 block text-xs font-medium text-zinc-400">
          <span>Name <InfoTooltip term="name" /></span>
        </label>
        <input
          id={nameId}
          ref={nameInputRef}
          type="text"
          value={localName}
          onChange={(e) => setLocalName(e.target.value)}
          onBlur={handleNameBlur}
          onKeyDown={handleNameKeyDown}
          className="w-full rounded bg-[var(--sf-bg-surface)] px-2 py-1.5 text-sm text-zinc-200 outline-none
            focus:ring-1 focus:ring-blue-500"
        />
      </div>

      {/* Transform section */}
      {primaryTransform && (
        <CollapsibleSection
          id="transform"
          title="Transform"
          headerRight={
            <div className="flex items-center gap-1">
              <InfoTooltip text="The position, rotation, and size of this object in the 3D world" />
              <button
                type="button"
                onClick={handleCopyAll}
                title="Copy transform"
                aria-label="Copy transform"
                className={buttonClass}
              >
                <Copy className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={handlePasteAll}
                title="Paste transform"
                aria-label="Paste transform"
                className={buttonClass}
              >
                <ClipboardPaste className="w-3.5 h-3.5" />
              </button>
            </div>
          }
        >
          <div className="space-y-3">
            <Vec3Input
              label="Position"
              value={primaryTransform.position}
              onChange={handlePositionChange}
              onReset={() => handlePositionChange([0, 0, 0])}
              defaultValue={[0, 0, 0]}
              onCopy={handleCopyPosition}
              onPaste={handlePastePosition}
              step={0.1}
              precision={3}
              data-testid="vec3-position"
            />

            <Vec3Input
              label="Rotation"
              value={rotationDeg}
              onChange={handleRotationChange}
              onReset={() => handleRotationChange([0, 0, 0])}
              defaultValue={[0, 0, 0]}
              onCopy={handleCopyRotation}
              onPaste={handlePasteRotation}
              step={1}
              precision={1}
              data-testid="vec3-rotation"
            />

            <Vec3Input
              label="Scale"
              value={primaryTransform.scale}
              onChange={handleScaleChange}
              onReset={() => handleScaleChange([1, 1, 1])}
              defaultValue={[1, 1, 1]}
              onCopy={handleCopyScale}
              onPaste={handlePasteScale}
              step={0.1}
              precision={3}
              min={0.001}
              data-testid="vec3-scale"
            />
          </div>
        </CollapsibleSection>
      )}

      {/* 2D Sprite section (only for sprite entities in 2D projects) */}
      {is2D && entityComponents.includes('Sprite') && isSectionVisible('sprite') && (
        <InspectorErrorBoundary section="Sprite">
          <CollapsibleSection id="sprite" title="Sprite">
            <SpriteInspector />
          </CollapsibleSection>
        </InspectorErrorBoundary>
      )}

      {/* Sprite Animation section (for sprites with animation data) */}
      {is2D && entityComponents.includes('Sprite') && isSectionVisible('sprite-animation') && (
        <InspectorErrorBoundary section="Sprite Animation">
          <CollapsibleSection id="sprite-animation" title="Sprite Animation">
            <SpriteAnimationInspector />
          </CollapsibleSection>
        </InspectorErrorBoundary>
      )}

      {/* Skeletal 2D Animation section (for entities with skeleton data in 2D projects) */}
      {is2D && primaryId && (hasSkeleton || entityComponents.includes('Sprite')) && isSectionVisible('skeleton-2d') && (
        <InspectorErrorBoundary section="Skeleton 2D">
          <CollapsibleSection id="skeleton-2d" title="Skeleton 2D">
            <SkeletonInspector entityId={primaryId} />
          </CollapsibleSection>
        </InspectorErrorBoundary>
      )}

      {/* 2D Camera section (only for camera2d entities in 2D projects) */}
      {is2D && entityComponents.includes('Camera2d') && isSectionVisible('camera-2d') && (
        <InspectorErrorBoundary section="Camera 2D">
          <CollapsibleSection id="camera-2d" title="Camera 2D">
            <Camera2dInspector />
          </CollapsibleSection>
        </InspectorErrorBoundary>
      )}

      {/* Tilemap section (only in 2D projects) */}
      {is2D && isSectionVisible('tilemap') && (
        <InspectorErrorBoundary section="Tilemap">
          <CollapsibleSection id="tilemap" title="Tilemap">
            <TilemapInspector />
          </CollapsibleSection>
        </InspectorErrorBoundary>
      )}

      {/* Light section (only for light entities in 3D projects) */}
      {!is2D && primaryLight && isSectionVisible('light') && (
        <InspectorErrorBoundary section="Light">
          <CollapsibleSection id="light" title="Light">
            <LightInspector />
          </CollapsibleSection>
        </InspectorErrorBoundary>
      )}

      {/* Material section (only for mesh entities in 3D projects — mutually exclusive with light) */}
      {!is2D && !primaryLight && isSectionVisible('material') && (
        <InspectorErrorBoundary section="Material">
          <CollapsibleSection id="material" title="Material">
            <MaterialInspector />
          </CollapsibleSection>
        </InspectorErrorBoundary>
      )}

      {/* LOD section (only for mesh entities in 3D projects) */}
      {!is2D && !primaryLight && isSectionVisible('lod') && (
        <InspectorErrorBoundary section="LOD">
          <CollapsibleSection id="lod" title="LOD">
            <LodInspector />
          </CollapsibleSection>
        </InspectorErrorBoundary>
      )}

      {/* Physics section (conditional based on project type) */}
      {isSectionVisible('physics') && (
        <InspectorErrorBoundary section="Physics">
          <CollapsibleSection id="physics" title="Physics">
            {is2D ? <Physics2dInspector /> : <PhysicsInspector />}
          </CollapsibleSection>
        </InspectorErrorBoundary>
      )}

      {/* Joint section (for entities with physics) */}
      {isSectionVisible('joints') && (
        <InspectorErrorBoundary section="Joints">
          <CollapsibleSection id="joints" title="Joints">
            <JointInspector />
          </CollapsibleSection>
        </InspectorErrorBoundary>
      )}

      {/* Terrain section (for terrain entities) */}
      {isSectionVisible('terrain') && (
        <InspectorErrorBoundary section="Terrain">
          <CollapsibleSection id="terrain" title="Terrain">
            <TerrainInspector />
          </CollapsibleSection>
        </InspectorErrorBoundary>
      )}

      {/* Audio section (for all entities) */}
      {isSectionVisible('audio') && (
        <InspectorErrorBoundary section="Audio">
          <CollapsibleSection id="audio" title="Audio">
            <AudioInspector />
          </CollapsibleSection>
        </InspectorErrorBoundary>
      )}

      {/* Reverb Zone section (for all entities in 3D) */}
      {!is2D && primaryId && isSectionVisible('reverb-zone') && (
        <InspectorErrorBoundary section="Reverb Zone">
          <CollapsibleSection id="reverb-zone" title="Reverb Zone">
            <ReverbZoneInspector entityId={primaryId} />
          </CollapsibleSection>
        </InspectorErrorBoundary>
      )}

      {/* Adaptive Music section (global) */}
      {isSectionVisible('adaptive-music') && (
        <InspectorErrorBoundary section="Adaptive Music">
          <CollapsibleSection id="adaptive-music" title="Adaptive Music">
            <AdaptiveMusicInspector />
          </CollapsibleSection>
        </InspectorErrorBoundary>
      )}

      {/* Particle section (for all entities) */}
      {isSectionVisible('particles') && (
        <InspectorErrorBoundary section="Particles">
          <CollapsibleSection id="particles" title="Particles">
            <ParticleInspector />
          </CollapsibleSection>
        </InspectorErrorBoundary>
      )}

      {/* Animation section (for glTF entities with animations) */}
      {isSectionVisible('animation') && (
        <InspectorErrorBoundary section="Animation">
          <CollapsibleSection id="animation" title="Animation">
            <AnimationInspector />
          </CollapsibleSection>
        </InspectorErrorBoundary>
      )}

      {/* Keyframe property animation (D-2) */}
      {isSectionVisible('animation-clips') && (
        <InspectorErrorBoundary section="Animation Clips">
          <CollapsibleSection id="animation-clips" title="Animation Clips">
            <AnimationClipInspector />
          </CollapsibleSection>
        </InspectorErrorBoundary>
      )}

      {/* Game Components section */}
      {isSectionVisible('game-components') && (
        <InspectorErrorBoundary section="Game Components">
          <CollapsibleSection id="game-components" title="Game Components">
            <GameComponentInspector />
          </CollapsibleSection>
        </InspectorErrorBoundary>
      )}

      {/* Game Camera section */}
      {isSectionVisible('game-camera') && (
        <InspectorErrorBoundary section="Game Camera">
          <CollapsibleSection id="game-camera" title="Game Camera">
            <GameCameraInspector />
          </CollapsibleSection>
        </InspectorErrorBoundary>
      )}

      {/* Edit Mode section */}
      {isSectionVisible('edit-mode') && (
        <InspectorErrorBoundary section="Edit Mode">
          <CollapsibleSection id="edit-mode" title="Edit Mode">
            <EditModeInspector />
          </CollapsibleSection>
        </InspectorErrorBoundary>
      )}

      {/* Script section — always visible (critical workflow) */}
      <CollapsibleSection
        id="script"
        title="Script"
        headerRight={
          <>
            <InfoTooltip term="script" />
            {hasScript && (
              <span className="rounded bg-green-900/30 px-1.5 py-0.5 text-[10px] text-green-400 ml-1">
                Active
              </span>
            )}
          </>
        }
      >
        <button
          onClick={() => setRightPanelTab('script')}
          className="w-full rounded bg-[var(--sf-bg-surface)] px-2 py-1.5 text-xs text-zinc-400 hover:bg-[var(--sf-bg-elevated)] hover:text-zinc-300"
        >
          {hasScript ? 'Edit Script' : 'Add Script'}
        </button>
      </CollapsibleSection>

      {/* Input bindings section */}
      {isSectionVisible('input-bindings') && (
        <InspectorErrorBoundary section="Input Bindings">
          <CollapsibleSection id="input-bindings" title="Input Bindings">
            <InputBindingsPanel />
          </CollapsibleSection>
        </InspectorErrorBoundary>
      )}
    </div>
  );
});
