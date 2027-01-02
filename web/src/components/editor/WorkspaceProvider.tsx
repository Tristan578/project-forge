'use client';

import type React from 'react';
import { Suspense, useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import {
  DockviewReact,
  type DockviewReadyEvent,
  type IDockviewPanelProps,
  type IDockviewPanelHeaderProps,
} from 'dockview-react';
import 'dockview-react/dist/styles/dockview.css';

// ---- Core panels — eager imports (always needed, affect initial render) ----
import { CanvasArea } from './CanvasArea';
import { SceneHierarchy } from './SceneHierarchy';
import { InspectorPanel } from './InspectorPanel';
import { ScriptEditorPanel } from './ScriptEditorPanel';

// ---- Supplemental panels — eager imports (commonly used, worth pre-loading) ----
import { ScriptExplorerPanel } from './ScriptExplorerPanel';
import { SceneSettings } from './SceneSettings';
import { AssetPanel } from './AssetPanel';
import { DocsPanel } from './DocsPanel';
import { lazyPart, PartBoundary } from './PartBoundary';

// ---- Heavy supplemental panels — lazy imports (not in default layout, opened on demand) ----
const AudioMixerPanel = lazyPart('Audio Mixer', () =>
  import('./AudioMixerPanel').then((m) => ({ default: m.AudioMixerPanel }))
);
const MusicArrangementPanel = lazyPart('Music Arrangement', () =>
  import('./MusicArrangementPanel').then((m) => ({ default: m.MusicArrangementPanel }))
);

// ---- AI / advanced panels — lazy imports (opened on demand) ----
const UIBuilderPanel = lazyPart('UI Builder', () =>
  import('./UIBuilderPanel').then((m) => ({ default: m.UIBuilderPanel }))
);
const DialogueTreeEditor = lazyPart('Dialogue Editor', () =>
  import('./DialogueTreeEditor').then((m) => ({ default: m.DialogueTreeEditor }))
);
const TilesetPanel = lazyPart('Tileset', () =>
  import('./TilesetPanel').then((m) => ({ default: m.TilesetPanel }))
);
const TimelinePanel = lazyPart('Timeline', () =>
  import('./TimelinePanel').then((m) => ({ default: m.TimelinePanel }))
);
const TaskboardPanel = lazyPart('Tasks', () =>
  import('./TaskboardPanel').then((m) => ({ default: m.TaskboardPanel }))
);
const ProceduralAnimPanel = lazyPart('Procedural Animation', () =>
  import('./ProceduralAnimPanel').then((m) => ({ default: m.ProceduralAnimPanel }))
);
const EffectBindingsPanel = lazyPart('Effects', () =>
  import('./EffectBindingsPanel').then((m) => ({ default: m.EffectBindingsPanel }))
);
const TutorialPanel = lazyPart('Tutorial Generator', () =>
  import('./TutorialPanel').then((m) => ({ default: m.TutorialPanel }))
);
const AccessibilityPanel = lazyPart('Accessibility', () =>
  import('./AccessibilityPanel').then((m) => ({ default: m.AccessibilityPanel }))
);
const ReviewPanel = lazyPart('AI Review', () =>
  import('./ReviewPanel').then((m) => ({ default: m.ReviewPanel }))
);
const BehaviorTreePanel = lazyPart('Behavior Tree', () =>
  import('./BehaviorTreePanel').then((m) => ({ default: m.BehaviorTreePanel }))
);
const LevelGeneratorPanel = lazyPart('Level Generator', () =>
  import('./LevelGeneratorPanel').then((m) => ({ default: m.LevelGeneratorPanel }))
);
const SaveSystemPanel = lazyPart('Save System', () =>
  import('./SaveSystemPanel').then((m) => ({ default: m.SaveSystemPanel }))
);
const NarrativePanel = lazyPart('Narrative Arc', () =>
  import('./NarrativePanel').then((m) => ({ default: m.NarrativePanel }))
);
const AutoIterationPanel = lazyPart('Auto-Iteration', () =>
  import('./AutoIterationPanel').then((m) => ({ default: m.default }))
);
const GameAnalyticsPanel = lazyPart('Game Analytics', () =>
  import('./GameAnalyticsPanel').then((m) => ({ default: m.GameAnalyticsPanel }))
);
const ArtStylePanel = lazyPart('Art Style', () =>
  import('./ArtStylePanel').then((m) => ({ default: m.ArtStylePanel }))
);
const PlaytestPanel = lazyPart('Playtest Bot', () =>
  import('./PlaytestPanel').then((m) => ({ default: m.PlaytestPanel }))
);
const PhysicsFeelPanel = lazyPart('Physics Feel', () =>
  import('./PhysicsFeelPanel').then((m) => ({ default: m.PhysicsFeelPanel }))
);
const DifficultyPanel = lazyPart('Dynamic Difficulty', () =>
  import('./DifficultyPanel').then((m) => ({ default: m.DifficultyPanel }))
);
const AutoRiggingPanel = lazyPart('Auto-Rigging', () =>
  import('./AutoRiggingPanel').then((m) => ({ default: m.AutoRiggingPanel }))
);
const DesignTeacherPanel = lazyPart('Design Teacher', () =>
  import('./DesignTeacherPanel').then((m) => ({ default: m.DesignTeacherPanel }))
);
const EconomyPanel = lazyPart('Economy Designer', () =>
  import('./EconomyPanel').then((m) => ({ default: m.EconomyPanel }))
);
const SmartCameraPanel = lazyPart('Smart Camera', () =>
  import('./SmartCameraPanel').then((m) => ({ default: m.SmartCameraPanel }))
);
const WorldBuilderPanel = lazyPart('World Builder', () =>
  import('./WorldBuilderPanel').then((m) => ({ default: m.WorldBuilderPanel }))
);
const TexturePainterPanel = lazyPart('Texture Painter', () =>
  import('./TexturePainterPanel').then((m) => ({ default: m.TexturePainterPanel }))
);
const IdeaGeneratorPanel = lazyPart('Idea Generator', () =>
  import('./IdeaGeneratorPanel').then((m) => ({ default: m.IdeaGeneratorPanel }))
);
const QuestGeneratorPanel = lazyPart('Quest Generator', () =>
  import('./QuestGeneratorPanel').then((m) => ({ default: m.QuestGeneratorPanel }))
);
const GDDPanel = lazyPart('GDD Generator', () =>
  import('./GDDPanel').then((m) => ({ default: m.GDDPanel }))
);
const ModifyPanel = lazyPart('Modify Game', () =>
  import('./ModifyPanel').then((m) => ({ default: m.ModifyPanel }))
);
const PacingAnalyzerPanel = lazyPart('Pacing Analyzer', () =>
  import('./PacingAnalyzerPanel').then((m) => ({ default: m.PacingAnalyzerPanel }))
);
const VoiceProfilePanel = lazyPart('Voice Profiles', () =>
  import('./VoiceProfilePanel').then((m) => ({ default: m.VoiceProfilePanel }))
);
const ShaderEditorPanel = lazyPart('Shader Editor', () =>
  import('./ShaderEditorPanel').then((m) => ({ default: m.ShaderEditorPanel }))
);
const OrchestratorPanel = lazyPart('Game Creator', () =>
  import('./OrchestratorPanel').then((m) => ({ default: m.OrchestratorPanel }))
);

import { useWorkspaceStore } from '@/stores/workspaceStore';
import { useUserStore } from '@/stores/userStore';
import { PANEL_DEFINITIONS, UNCLOSABLE_PANELS } from '@/lib/workspace/panelRegistry';
import { LAYOUT_PRESETS } from '@/lib/workspace/presets';
import { canAccessPanel, canAccessPanelBeforeProfileLoad, effectiveTier } from '@/lib/ai/tierAccess';
import { LockedPanelOverlay } from './LockedPanelOverlay';

// ---- Loading skeleton shown while a lazy panel is fetched ----
function PanelLoadingSkeleton() {
  return (
    <div
      className="flex h-full w-full flex-col gap-2 bg-[var(--sf-bg-surface)] p-3"
      role="status"
      aria-label="Loading panel"
    >
      <div className="h-3 w-2/3 animate-pulse rounded bg-[var(--sf-bg-overlay)]" />
      <div className="h-3 w-1/2 animate-pulse rounded bg-[var(--sf-bg-overlay)]" />
      <div className="h-3 w-3/4 animate-pulse rounded bg-[var(--sf-bg-overlay)]" />
      <div className="mt-2 h-3 w-1/3 animate-pulse rounded bg-[var(--sf-bg-overlay)]" />
    </div>
  );
}

// ---- Lazy panel wrapper — wraps each lazy component in Suspense ----
function withSuspense(Component: React.ComponentType): React.FunctionComponent<IDockviewPanelProps> {
  return function LazyPanelWrapper(_props: IDockviewPanelProps) {
    return (
      <div className="h-full w-full overflow-hidden bg-[var(--sf-bg-surface)]">
        <Suspense fallback={<PanelLoadingSkeleton />}>
          <Component />
        </Suspense>
      </div>
    );
  };
}

/** A tab that is behind another one stays mounted, and the UI Builder has to know which it is. */
function UIBuilderDockPanel({ api }: IDockviewPanelProps) {
  const isShown = useSyncExternalStore(
    useCallback((changed: () => void) => {
      const listening = api.onDidVisibilityChange(changed);
      return () => listening.dispose();
    }, [api]),
    () => api.isVisible,
    () => false,
  );
  return (
    <div className="h-full w-full overflow-hidden bg-[var(--sf-bg-surface)]">
      <Suspense fallback={<PanelLoadingSkeleton />}>
        <UIBuilderPanel isShown={isShown} />
      </Suspense>
    </div>
  );
}

// ---- Tier-gated lazy panel wrapper ----
// Wraps a lazy component with both Suspense and a tier access check.
// If the user's tier is insufficient, renders LockedPanelOverlay instead.
function withTierGate(
  panelId: string,
  Component: React.ComponentType,
): React.FunctionComponent<IDockviewPanelProps> {
  return function TierGatedPanel(_props: IDockviewPanelProps) {
    const rawTier = useUserStore((s) => s.tier);
    const spendableTokens = useUserStore((s) => s.spendableTokens);
    const profileLoaded = useUserStore((s) => s.profileLoaded);
    // A starter account with trial tokens reads as hobbyist here (#7715).
    const tier = effectiveTier(rawTier, spendableTokens);
    // Before /api/user/profile resolves, `tier`/`spendableTokens` read their
    // defaults ('starter'/0), which is indistinguishable from "no trial
    // access" — showing the lock on a panel the trial could open would flash
    // it in front of a trial-eligible account for the one render before the
    // real balance lands. Only those panels are ambiguous: a creator/pro panel
    // is locked for every $0 account, so it stays locked until the profile
    // loads (#7715 review round 3).
    const hasAccess = profileLoaded
      ? canAccessPanel(panelId, tier)
      : canAccessPanelBeforeProfileLoad(panelId);

    // Track feature flag evaluation once on mount (non-critical analytics)
    useEffect(() => {
      import('@/lib/analytics/posthog').then(({ trackEvent, AnalyticsEvent }) => {
        trackEvent(AnalyticsEvent.FEATURE_FLAG_EVALUATED, {
          flag: `panel_access_${panelId}`,
          value: hasAccess,
          tier,
        });
      }).catch(() => { /* analytics non-critical */ });
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    if (!hasAccess) {
      return (
        <div className="h-full w-full overflow-hidden bg-[var(--sf-bg-surface)]">
          <LockedPanelOverlay panelId={panelId} />
        </div>
      );
    }
    return (
      <div className="h-full w-full overflow-hidden bg-[var(--sf-bg-surface)]">
        <Suspense fallback={<PanelLoadingSkeleton />}>
          <Component />
        </Suspense>
      </div>
    );
  };
}

// ---- Panel wrappers ----
// Each dockview panel component receives IDockviewPanelProps.
// Core panels are wrapped directly; lazy panels use withSuspense().
// AI / advanced panels that require a subscription use withTierGate().

function SceneViewportPanel(_props: IDockviewPanelProps) {
  return (
    <div className="h-full w-full overflow-hidden">
      <CanvasArea />
    </div>
  );
}

function SceneHierarchyPanel(_props: IDockviewPanelProps) {
  return (
    <div className="h-full w-full overflow-hidden bg-[var(--sf-bg-surface)]">
      <SceneHierarchy />
    </div>
  );
}

function InspectorPanelWrapper(_props: IDockviewPanelProps) {
  return (
    <div className="h-full w-full overflow-hidden bg-[var(--sf-bg-surface)]">
      <InspectorPanel />
    </div>
  );
}

function ScriptEditorPanelWrapper(_props: IDockviewPanelProps) {
  return (
    <div className="h-full w-full overflow-hidden bg-[var(--sf-bg-surface)]">
      <ScriptEditorPanel />
    </div>
  );
}

function ScriptExplorerPanelWrapper(_props: IDockviewPanelProps) {
  return (
    <div className="h-full w-full overflow-hidden bg-[var(--sf-bg-surface)]">
      <ScriptExplorerPanel />
    </div>
  );
}

function SceneSettingsPanel(_props: IDockviewPanelProps) {
  return (
    <div className="h-full w-full overflow-hidden bg-[var(--sf-bg-surface)]">
      <SceneSettings />
    </div>
  );
}

function AssetPanelWrapper(_props: IDockviewPanelProps) {
  return (
    <div className="h-full w-full overflow-hidden bg-[var(--sf-bg-surface)]">
      <AssetPanel />
    </div>
  );
}

function DocsPanelWrapper(_props: IDockviewPanelProps) {
  return (
    <div className="h-full w-full overflow-hidden bg-[var(--sf-bg-surface)]">
      <DocsPanel />
    </div>
  );
}

// ---- Component registry ----
const PANEL_COMPONENTS: Record<string, React.FunctionComponent<IDockviewPanelProps>> = {
  // Core — eager
  'scene-viewport': SceneViewportPanel,
  'scene-hierarchy': SceneHierarchyPanel,
  inspector: InspectorPanelWrapper,
  'script-editor': ScriptEditorPanelWrapper,
  // Supplemental — eager
  'script-explorer': ScriptExplorerPanelWrapper,
  'scene-settings': SceneSettingsPanel,
  'asset-browser': AssetPanelWrapper,
  // Heavy supplemental — lazy
  'audio-mixer': withSuspense(AudioMixerPanel),
  'music-arrangement': withSuspense(MusicArrangementPanel),
  docs: DocsPanelWrapper,
  // AI / advanced — lazy, no tier restriction
  'ui-builder': UIBuilderDockPanel,
  'dialogue-editor': withSuspense(DialogueTreeEditor),
  tileset: withSuspense(TilesetPanel),
  timeline: withSuspense(TimelinePanel),
  taskboard: withSuspense(TaskboardPanel),
  'effect-bindings': withSuspense(EffectBindingsPanel),
  // AI panels — tier-gated (hobbyist+)
  tutorial: withTierGate('tutorial', TutorialPanel),
  accessibility: withTierGate('accessibility', AccessibilityPanel),
  review: withTierGate('review', ReviewPanel),
  'design-teacher': withTierGate('design-teacher', DesignTeacherPanel),
  'idea-generator': withTierGate('idea-generator', IdeaGeneratorPanel),
  // AI panels — tier-gated (creator+)
  'behavior-tree': withTierGate('behavior-tree', BehaviorTreePanel),
  'level-generator': withTierGate('level-generator', LevelGeneratorPanel),
  'save-system': withTierGate('save-system', SaveSystemPanel),
  narrative: withTierGate('narrative', NarrativePanel),
  'game-analytics': withTierGate('game-analytics', GameAnalyticsPanel),
  'art-style': withTierGate('art-style', ArtStylePanel),
  'physics-feel': withTierGate('physics-feel', PhysicsFeelPanel),
  difficulty: withTierGate('difficulty', DifficultyPanel),
  economy: withTierGate('economy', EconomyPanel),
  'smart-camera': withTierGate('smart-camera', SmartCameraPanel),
  'world-builder': withTierGate('world-builder', WorldBuilderPanel),
  'texture-painter': withTierGate('texture-painter', TexturePainterPanel),
  'quest-generator': withTierGate('quest-generator', QuestGeneratorPanel),
  'gdd-generator': withTierGate('gdd-generator', GDDPanel),
  'modify-game': withTierGate('modify-game', ModifyPanel),
  'pacing-analyzer': withTierGate('pacing-analyzer', PacingAnalyzerPanel),
  'procedural-anim': withTierGate('procedural-anim', ProceduralAnimPanel),
  // Dialogue/voice tools — no tier restriction
  'voice-profile': withSuspense(VoiceProfilePanel),
  // Shader graph editor — no tier restriction, always-rendered for canvas continuity
  'shader-editor': withSuspense(ShaderEditorPanel),
  // Game creation pipeline — deliberately NOT tier-gated. The orchestrator caps
  // work per tier internally (ASSET_TIER_CAPS in planBuilder, starter included)
  // and reserves tokens server-side, so gating the panel would deny a flow that
  // is designed to degrade rather than refuse.
  orchestrator: withSuspense(OrchestratorPanel),
  // AI panels — tier-gated (pro only)
  'auto-iteration': withTierGate('auto-iteration', AutoIterationPanel),
  playtest: withTierGate('playtest', PlaytestPanel),
  'auto-rigging': withTierGate('auto-rigging', AutoRiggingPanel),
};

/**
 * Every panel fails alone, also one that is added later without `lazyPart` (#10789). Not the
 * viewport: `WasmErrorBoundary` is for what happens to the engine.
 */
const PANELS_ALONE = Object.fromEntries(Object.entries(PANEL_COMPONENTS).map(([id, Panel]) => [
  id,
  id === 'scene-viewport' ? Panel : function PanelAlone(props: IDockviewPanelProps) {
    return <PartBoundary name={PANEL_DEFINITIONS[id]?.title ?? 'This panel'}><Panel {...props} /></PartBoundary>;
  },
]));

// ---- Custom tab that hides close button for unclosable panels ----
function DefaultTab(props: IDockviewPanelHeaderProps) {
  const { api } = props;
  const isUnclosable = UNCLOSABLE_PANELS.has(api.id);

  return (
    <div className="dv-default-tab">
      <div className="dv-default-tab-content">
        <span>{api.title}</span>
      </div>
      {!isUnclosable && (
        <div className="dv-default-tab-action" onClick={() => api.close()}>
          <svg width="8" height="8" viewBox="0 0 8 8" className="dv-svg">
            <line x1="1" y1="1" x2="7" y2="7" stroke="currentColor" strokeWidth="1.5" />
            <line x1="7" y1="1" x2="1" y2="7" stroke="currentColor" strokeWidth="1.5" />
          </svg>
        </div>
      )}
    </div>
  );
}

// ---- Debounce helper ----
function debounce(fn: () => void, ms: number) {
  let timer: ReturnType<typeof setTimeout>;
  return () => {
    clearTimeout(timer);
    timer = setTimeout(fn, ms);
  };
}

// ---- Main workspace provider ----
export function WorkspaceProvider() {
  const setApi = useWorkspaceStore((s) => s.setApi);

  // Debounced layout save — reads store directly to avoid ref-during-render
  const debouncedSave = useMemo(
    () => debounce(() => useWorkspaceStore.getState().saveLayout(), 500),
    []
  );

  const handleReady = useCallback(
    (event: DockviewReadyEvent) => {
      const api = event.api;
      setApi(api);

      // Try to restore saved layout
      let restored = false;
      try {
        const raw = localStorage.getItem('forge-workspace-layout');
        if (raw) {
          const data = JSON.parse(raw);
          api.fromJSON(data);
          restored = true;
        }
      } catch {
        // Corrupted layout, fall back to default
      }

      if (!restored) {
        LAYOUT_PRESETS.default.apply(api);
      }

      // Auto-save on layout changes (debounced)
      api.onDidLayoutChange(() => {
        debouncedSave();
      });
    },
    [setApi, debouncedSave]
  );

  // Prevent close on unclosable panels via will-close interception
  // (dockview doesn't have onWillClose, so we use the custom tab approach above)

  return (
    <div className="h-full w-full dockview-theme-forge">
      <DockviewReact
        components={PANELS_ALONE}
        defaultTabComponent={DefaultTab}
        onReady={handleReady}
        className="h-full w-full"
      />
    </div>
  );
}
