'use client';

import { useState, useEffect, useCallback, Suspense } from 'react';
import dynamic from 'next/dynamic';
import { X } from 'lucide-react';
import { Sidebar } from './Sidebar';
import { CanvasArea } from './CanvasArea';
import { SceneHierarchy } from './SceneHierarchy';
import { InspectorPanel } from './InspectorPanel';
import { lazyPart } from './PartBoundary';
import { PlayControls } from './PlayControls';
import { SceneToolbar } from './SceneToolbar';
import { LayoutMenu } from './LayoutMenu';
import { PanelsMenu } from './PanelsMenu';
import { TokenBalance } from '../settings/TokenBalance';
import { DrawerPanel } from './DrawerPanel';
import { MobileToolbar } from './MobileToolbar';
import { Button, cn, useDialogLayer } from '@spawnforge/ui';

// ThemeAmbient: SSR must be disabled — reads data-sf-theme from DOM at runtime
const ThemeAmbient = dynamic(
  () => import('@spawnforge/ui').then(m => ({ default: m.ThemeAmbient })),
  { ssr: false }
);

// Lazy-load heavy panels that aren't visible on initial render
const ScriptEditorPanel = lazyPart('Script Editor', () => import('./ScriptEditorPanel').then(m => ({ default: m.ScriptEditorPanel })));
const UIBuilderPanel = lazyPart('UI Builder', () => import('./UIBuilderPanel').then(m => ({ default: m.UIBuilderPanel })));
const ShaderEditorPanel = lazyPart('Shader Editor', () => import('./ShaderEditorPanel').then(m => ({ default: m.ShaderEditorPanel })), 'dialog');
const ChatPanel = lazyPart('AI Chat', () => import('../chat/ChatPanel').then(m => ({ default: m.ChatPanel })));
const ModifyPanel = lazyPart('Modify', () => import('./ModifyPanel').then(m => ({ default: m.ModifyPanel })));
const GDDPanel = lazyPart('Game Design Document', () => import('./GDDPanel').then(m => ({ default: m.GDDPanel })));
const KeyboardShortcutsPanel = lazyPart('Keyboard shortcuts', () => import('./KeyboardShortcutsPanel').then(m => ({ default: m.KeyboardShortcutsPanel })), 'dialog');
const ShortcutCheatSheet = lazyPart('The shortcut overview', () => import('./ShortcutCheatSheet').then(m => ({ default: m.ShortcutCheatSheet })), 'dialog');
const FeedbackDialog = lazyPart('The feedback form', () => import('./FeedbackDialog').then(m => ({ default: m.FeedbackDialog })), 'dialog');
// MCP editor bridge (#9293): the hook, the command manifest and the chat
// executor all hang off this import, so an ordinary tab never loads them.
const McpBridgeIndicator = lazyPart('The connection to your assistant', () => import('./McpBridgeIndicator').then(m => ({ default: m.McpBridgeIndicator })), 'dialog');
const BehaviorTreePanel = lazyPart('Behavior Tree', () => import('./BehaviorTreePanel').then(m => ({ default: m.BehaviorTreePanel })));
const QuickStartDialog = lazyPart('Make me a game', () => import('../onboarding/QuickStartDialog').then(m => ({ default: m.QuickStartDialog })), 'dialog');
const FirstChanges = lazyPart('First ideas for your game', () => import('../onboarding/FirstChanges').then(m => ({ default: m.FirstChanges })), 'dialog');
const TemplateStart = lazyPart('The template gallery', () => import('../onboarding/TemplateStart').then(m => ({ default: m.TemplateStart })), 'dialog');

import { WorkspaceProvider } from './WorkspaceProvider';
import { SceneTransitionOverlay } from './SceneTransitionOverlay';
import { DialogueOverlay } from '../game/DialogueOverlay';
import { TutorialOverlay } from './TutorialOverlay';
import { OnboardingGate } from '../onboarding/OnboardingGate';
import { OnboardingChecklist } from './OnboardingChecklist';
import { PerformanceProfiler } from './PerformanceProfiler';
import { GenerationStatus } from './GenerationStatus';
import { HelpMenu } from './HelpMenu';
import { AutoSaveRecovery } from './AutoSaveRecovery';
import { ProjectSetChoiceDialog } from './ProjectSetChoiceDialog';
import { TokenWarningBanner } from './TokenWarningBanner';
import { TokenDepletedModal } from './TokenDepletedModal';
import { Celebration } from '@/components/ui/Celebration';
import { useCelebrations } from '@/hooks/useCelebrations';
import { useChatStore, type RightPanelTab } from '@/stores/chatStore';
import { e2eHooksEnabled } from '@/lib/e2e/testHooks';
import { useMcpBridgeRequested } from '@/lib/mcp/bridgeOptIn';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import { useShaderEditorStore } from '@/stores/shaderEditorStore';
import { useEditorStore, getCommandDispatcher, setCommandDispatcher } from '@/stores/editorStore';
import type { CommandResponse } from '@/hooks/useEngine';
import { recordEntityObservation, readEntityObservation } from '@/lib/game-creation/engineObservation';
import { useGenerationStore } from '@/stores/generationStore';
import { useUserStore } from '@/stores/userStore';
import { useDialogueStore } from '@/stores/dialogueStore';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import { useMusicArrangementStore } from '@/lib/music/arrangementStore';
import { useResponsiveLayout } from '@/hooks/useResponsiveLayout';
import { useGenerationPolling } from '@/hooks/useGenerationPolling';
import { useProjectStart } from '@/hooks/useProjectStart';
import { useWaitingPlan } from '@/hooks/useWaitingPlan';
import { createReplaySessionRegistry } from '@/lib/playtest/replaySessionRegistry';
import { requestProjectSave } from '@/lib/projects/requestSave';
import { hasValidClerkKey } from '@/lib/auth/clerkKey';
import { startAutoSave } from '@/lib/storage/autoSave';
import { safeGetItem, safeSetItem } from '@/lib/storage/safeLocalStorage';
import { UserButton } from '@clerk/nextjs';

// Without a valid key there is no Clerk provider, and its components throw (CI E2E).
const hasClerk = hasValidClerkKey();

const MOBILE_DISMISSED_KEY = 'forge-mobile-dismissed';

// ---- Mobile-only components (unchanged) ----

const ReviewPanel = lazyPart('Review', () => import('./ReviewPanel').then(m => ({ default: m.ReviewPanel })));

const TAB_ORDER: RightPanelTab[] = ['inspector', 'chat', 'modify', 'script', 'ui', 'gdd', 'review', 'behavior'];

/**
 * Displays the current scene name in the top bar.
 * Extracted so the display logic (truncation, "Untitled" handling) lives in one place.
 */
function SceneNameDisplay({ sceneName, className }: { sceneName: string; className?: string }) {
  return (
    <span
      // It can come from what the person wrote about their game, which is not for recordings.
      className={cn('ph-no-capture', className ?? 'max-w-[200px] truncate text-xs text-zinc-400')}
      title={sceneName !== 'Untitled' ? sceneName : undefined}
    >
      {sceneName}
    </span>
  );
}

function RightPanelTabs({ activeTab, onTabChange }: { activeTab: RightPanelTab; onTabChange: (tab: RightPanelTab) => void }) {
  const hasUnread = useChatStore((s) => s.hasUnreadMessages);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const idx = TAB_ORDER.indexOf(activeTab);
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        onTabChange(TAB_ORDER[(idx + 1) % TAB_ORDER.length]);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        onTabChange(TAB_ORDER[(idx - 1 + TAB_ORDER.length) % TAB_ORDER.length]);
      } else if (e.key === 'Home') {
        e.preventDefault();
        onTabChange(TAB_ORDER[0]);
      } else if (e.key === 'End') {
        e.preventDefault();
        onTabChange(TAB_ORDER[TAB_ORDER.length - 1]);
      }
    },
    [activeTab, onTabChange]
  );

  return (
    <div role="tablist" aria-label="Right panel tabs" className="flex border-b border-zinc-800" onKeyDown={handleKeyDown}>
      <button
        role="tab"
        id="tab-inspector"
        aria-selected={activeTab === 'inspector'}
        aria-controls="tabpanel-inspector"
        tabIndex={activeTab === 'inspector' ? 0 : -1}
        onClick={() => onTabChange('inspector')}
        className={`flex-1 px-2 py-2.5 text-[10px] font-medium uppercase tracking-wider transition-colors ${
          activeTab === 'inspector'
            ? 'border-b border-blue-500 text-zinc-200'
            : 'text-zinc-400 hover:text-zinc-400'
        }`}
      >
        Inspector
      </button>
      <button
        role="tab"
        id="tab-chat"
        aria-selected={activeTab === 'chat'}
        aria-controls="tabpanel-chat"
        tabIndex={activeTab === 'chat' ? 0 : -1}
        onClick={() => onTabChange('chat')}
        className={`relative flex-1 px-2 py-2.5 text-[10px] font-medium uppercase tracking-wider transition-colors ${
          activeTab === 'chat'
            ? 'border-b border-purple-500 text-zinc-200'
            : 'text-zinc-400 hover:text-zinc-400'
        }`}
      >
        AI Chat
        {hasUnread && activeTab !== 'chat' && (
          <span className="absolute top-1 right-2 h-1.5 w-1.5 rounded-full bg-purple-400 animate-pulse" aria-label="Unread messages" />
        )}
      </button>
      <button
        role="tab"
        id="tab-modify"
        aria-selected={activeTab === 'modify'}
        aria-controls="tabpanel-modify"
        tabIndex={activeTab === 'modify' ? 0 : -1}
        onClick={() => onTabChange('modify')}
        className={`flex-1 px-2 py-1.5 text-[10px] font-medium uppercase tracking-wider transition-colors ${
          activeTab === 'modify'
            ? 'border-b border-amber-500 text-zinc-200'
            : 'text-zinc-400 hover:text-zinc-400'
        }`}
      >
        Modify
      </button>
      <button
        role="tab"
        id="tab-script"
        aria-selected={activeTab === 'script'}
        aria-controls="tabpanel-script"
        tabIndex={activeTab === 'script' ? 0 : -1}
        onClick={() => onTabChange('script')}
        className={`flex-1 px-2 py-2.5 text-[10px] font-medium uppercase tracking-wider transition-colors ${
          activeTab === 'script'
            ? 'border-b border-green-500 text-zinc-200'
            : 'text-zinc-400 hover:text-zinc-400'
        }`}
      >
        Script
      </button>
      <button
        role="tab"
        id="tab-ui"
        aria-selected={activeTab === 'ui'}
        aria-controls="tabpanel-ui"
        tabIndex={activeTab === 'ui' ? 0 : -1}
        onClick={() => onTabChange('ui')}
        className={`flex-1 px-2 py-2.5 text-[10px] font-medium uppercase tracking-wider transition-colors ${
          activeTab === 'ui'
            ? 'border-b border-orange-500 text-zinc-200'
            : 'text-zinc-400 hover:text-zinc-400'
        }`}
      >
        UI
      </button>
      <button
        role="tab"
        id="tab-gdd"
        aria-selected={activeTab === 'gdd'}
        aria-controls="tabpanel-gdd"
        tabIndex={activeTab === 'gdd' ? 0 : -1}
        onClick={() => onTabChange('gdd')}
        className={`flex-1 px-2 py-1.5 text-[10px] font-medium uppercase tracking-wider transition-colors ${
          activeTab === 'gdd'
            ? 'border-b border-amber-500 text-zinc-200'
            : 'text-zinc-400 hover:text-zinc-400'
        }`}
      >
        GDD
      </button>
      <button
        role="tab"
        id="tab-review"
        aria-selected={activeTab === 'review'}
        aria-controls="tabpanel-review"
        tabIndex={activeTab === 'review' ? 0 : -1}
        onClick={() => onTabChange('review')}
        className={`flex-1 px-2 py-1.5 text-[10px] font-medium uppercase tracking-wider transition-colors ${
          activeTab === 'review'
            ? 'border-b border-yellow-500 text-zinc-200'
            : 'text-zinc-400 hover:text-zinc-400'
        }`}
      >
        Review
      </button>
      <button
        role="tab"
        id="tab-behavior"
        aria-selected={activeTab === 'behavior'}
        aria-controls="tabpanel-behavior"
        tabIndex={activeTab === 'behavior' ? 0 : -1}
        onClick={() => onTabChange('behavior')}
        className={`flex-1 px-2 py-1.5 text-[10px] font-medium uppercase tracking-wider transition-colors ${
          activeTab === 'behavior'
            ? 'border-b border-teal-500 text-zinc-200'
            : 'text-zinc-400 hover:text-zinc-400'
        }`}
      >
        AI NPC

      </button>
    </div>
  );
}

function RightPanelContent({ activeTab }: { activeTab: RightPanelTab }) {
  return (
    <div role="tabpanel" id={`tabpanel-${activeTab}`} aria-labelledby={`tab-${activeTab}`} data-editor-region="right-panel" tabIndex={-1} className="outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500/50">
      {activeTab === 'inspector' && <InspectorPanel />}
      <Suspense fallback={<div className="p-4 text-zinc-400">Loading...</div>}>
        {activeTab === 'script' && <ScriptEditorPanel />}
        {activeTab === 'ui' && <UIBuilderPanel />}
        {activeTab === 'chat' && <ChatPanel />}
        {activeTab === 'modify' && <ModifyPanel />}
        {activeTab === 'gdd' && <GDDPanel />}
        {activeTab === 'review' && <ReviewPanel />}
        {activeTab === 'behavior' && <BehaviorTreePanel />}

      </Suspense>
    </div>
  );
}

function isMobileBannerDismissed(): boolean {
  if (typeof localStorage === 'undefined') return true;
  return !!safeGetItem(MOBILE_DISMISSED_KEY);
}

function MobileBanner() {
  const [dismissed, setDismissed] = useState(isMobileBannerDismissed);

  const handleDismiss = () => {
    setDismissed(true);
    safeSetItem(MOBILE_DISMISSED_KEY, '1');
  };

  if (dismissed) return null;

  return (
    <div className="absolute top-10 left-2 right-2 z-20 flex items-center gap-2 rounded border border-amber-700/50 bg-amber-900/80 px-3 py-2 text-xs text-amber-200 shadow-lg">
      <span className="flex-1">SpawnForge is optimized for desktop browsers. Some features may be limited on mobile.</span>
      <button onClick={handleDismiss} aria-label="Dismiss banner" className="shrink-0 flex items-center justify-center rounded h-8 w-8 hover:bg-amber-800">
        <X size={14} />
      </button>
    </div>
  );
}

// ---- Floating Chat Overlay ----

function ChatOverlay() {
  const chatOverlayOpen = useWorkspaceStore((s) => s.chatOverlayOpen);
  const setChatOverlayOpen = useWorkspaceStore((s) => s.setChatOverlayOpen);

  // Close on Escape key
  const takesKey = useDialogLayer(chatOverlayOpen);
  useEffect(() => {
    if (!chatOverlayOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (!takesKey(e)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        setChatOverlayOpen(false);
      }
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [chatOverlayOpen, setChatOverlayOpen, takesKey]);

  if (!chatOverlayOpen) return null;

  return (
    <>
      {/* Backdrop */}
      <div
        className="fixed inset-0 z-40 bg-black/30 backdrop-blur-sm"
        onClick={() => setChatOverlayOpen(false)}
      />
      {/* Chat panel */}
      <div className="fixed left-1/2 top-[10vh] z-50 flex h-[70vh] w-[600px] max-w-[90vw] -translate-x-1/2 flex-col rounded-lg border border-zinc-700 bg-zinc-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-zinc-800 px-3 py-1.5">
          <span className="text-xs font-medium text-zinc-400">AI Chat (Ctrl+K to toggle)</span>
          <button
            onClick={() => setChatOverlayOpen(false)}
            className="rounded p-0.5 text-zinc-400 hover:text-zinc-300"
          >
            <X size={14} />
          </button>
        </div>
        <div className="flex-1 overflow-hidden">
          <Suspense fallback={<div className="p-4 text-zinc-400">Loading chat...</div>}>
            {/* The overlay is what revealChat() always opens, so it is the one
                composer that takes a "Customize with AI" draft (#10172). */}
            <ChatPanel draftTarget />
          </Suspense>
        </div>
      </div>
    </>
  );
}

/** It is opened from the material inspector, through its own store. */
function ShaderEditorOverlay() {
  const isOpen = useShaderEditorStore((s) => s.isOpen);
  const close = useShaderEditorStore((s) => s.closeShaderEditor);
  return <ShaderEditorPanel open={isOpen} onClose={close} />;
}

// ---- Main EditorLayout ----

export function EditorLayout() {
  // MCP editor bridge (#9293): nothing is loaded unless this tab was opened
  // with ?mcp=<token>, and nothing attaches until the indicator is approved.
  const mcpBridgeAsked = useMcpBridgeRequested();
  const rightPanelTab = useChatStore((s) => s.rightPanelTab);
  const setRightPanelTab = useChatStore((s) => s.setRightPanelTab);
  const toggleChatOverlay = useWorkspaceStore((s) => s.toggleChatOverlay);
  const sceneName = useEditorStore((s) => s.sceneName);
  const hydrateFromServer = useGenerationStore((s) => s.hydrateFromServer);
  const layout = useResponsiveLayout();

  // Start generation job polling
  useGenerationPolling();

  // Milestone celebrations
  const { activeCelebration, dismissCelebration } = useCelebrations();

  // Hydrate generation jobs from server on mount
  useEffect(() => {
    void hydrateFromServer();
  }, [hydrateFromServer]);

  // Resolve the user's tier on mount so tier-gated UI (e.g. premium model
  // dropdown in ChatInput) doesn't render the 'starter' default for Pro users.
  const fetchProfile = useUserStore((s) => s.fetchProfile);
  useEffect(() => {
    void fetchProfile();
  }, [fetchProfile]);

  // Drawer state for compact mode
  const [leftDrawerOpen, setLeftDrawerOpen] = useState(false);
  const [rightDrawerOpen, setRightDrawerOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [cheatSheetOpen, setCheatSheetOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  // The one visible entry into the game-creation pipeline. Before PF-1215 the
  // only way to reach `startDecomposition` was to type something the chat
  // intent classifier happened to recognise, so the product's headline
  // capability had no control anywhere in the editor.
  const [quickStartOpen, setQuickStartOpen] = useState(false);
  const openQuickStart = useCallback(() => setQuickStartOpen(true), []);
  // What the person chose on the dashboard for this project (#10149).
  const { holdsWelcome, idea, forgetIdea, isOpeningTemplate, skipTemplate, templateFailure, dismissTemplateFailure } = useProjectStart(openQuickStart);
  useWaitingPlan(openQuickStart, quickStartOpen);
  const closeQuickStart = useCallback(() => {
    setQuickStartOpen(false);
    forgetIdea();
  }, [forgetIdea]);

  const templateStart = (
    <TemplateStart
      open={isOpeningTemplate || templateFailure !== null}
      isOpening={isOpeningTemplate}
      onSkip={skipTemplate}
      failure={templateFailure}
      onApplied={requestProjectSave}
      onClose={dismissTemplateFailure}
    />
  );

  // Close drawers when switching away from compact mode (prev-value pattern)
  const [prevMode, setPrevMode] = useState(layout.mode);
  if (prevMode !== layout.mode) {
    setPrevMode(layout.mode);
    if (layout.mode !== 'compact') {
      setLeftDrawerOpen(false);
      setRightDrawerOpen(false);
    }
  }

  // Global keyboard shortcuts
  const handleGlobalKeyDown = useCallback(
    (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const isInput = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable;

      // Ctrl+K / Cmd+K: Toggle AI chat overlay (works even in inputs)
      if (e.key === 'k' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        toggleChatOverlay();
        return;
      }

      // F6 / Shift+F6: Cycle focus between editor regions (standard IDE pattern)
      // Disabled in compact mode where regions are inside conditional drawers
      // Skip when focus is in a text input to avoid interrupting typing
      if (e.key === 'F6' && layout.mode !== 'compact' && !isInput) {
        e.preventDefault();
        // Filter to regions currently mounted in the DOM (right-panel only
        // exists inside compact mode drawers, not in desktop Dockview layout)
        const allRegions = ['sidebar', 'hierarchy', 'canvas', 'right-panel'] as const;
        const regions = allRegions.filter(
          (r) => document.querySelector(`[data-editor-region="${r}"]`) !== null,
        );
        if (regions.length === 0) return;
        const targetEl = e.target instanceof HTMLElement ? e.target : null;
        const current = targetEl?.closest('[data-editor-region]')?.getAttribute('data-editor-region');
        const currentIdx = current ? regions.indexOf(current as typeof regions[number]) : -1;
        const direction = e.shiftKey ? -1 : 1;
        // When unfocused (currentIdx=-1), forward starts at 0, backward at last
        const nextIdx = currentIdx === -1
          ? (direction === 1 ? 0 : regions.length - 1)
          : (currentIdx + direction + regions.length) % regions.length;
        const nextEl = document.querySelector(`[data-editor-region="${regions[nextIdx]}"]`) as HTMLElement | null;
        nextEl?.focus();
        return;
      }

      // F1: Open docs panel
      if (e.key === 'F1') {
        e.preventDefault();
        useWorkspaceStore.getState().openPanel('docs');
        return;
      }

      if (isInput) return;

      // Alt+T: Toggle Tasks panel (avoid Ctrl+Shift+T — browser-reserved for reopen tab)
      if (e.code === 'KeyT' && e.altKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        const ws = useWorkspaceStore.getState();
        const existing = ws.api?.getPanel('taskboard');
        if (existing) {
          // If panel exists but is in a background tab, activate it first.
          // Only close if it's already the active/visible panel.
          if (!existing.api.isActive) {
            existing.api.setActive();
          } else {
            existing.api.close();
          }
        } else {
          ws.openPanel('taskboard');
        }
        return;
      }

      // ? key opens cheat sheet overlay — but not when another dialog is already open
      if (e.key === '?') {
        e.preventDefault();
        setCheatSheetOpen((prev) => {
          // If already open, always allow closing
          if (prev) return false;
          // If a modal dialog is open, don't stack the cheat sheet on top.
          // Uses aria-modal to distinguish true modals from drawers/sheets.
          const hasOpenModal = document.querySelector('[role="dialog"][aria-modal="true"]') !== null;
          if (hasOpenModal) return false;
          return true;
        });
      }
    },
    [toggleChatOverlay, layout.mode]
  );

  useEffect(() => {
    document.addEventListener('keydown', handleGlobalKeyDown);
    return () => document.removeEventListener('keydown', handleGlobalKeyDown);
  }, [handleGlobalKeyDown]);

  // Signal that React has hydrated and event handlers are attached (used by E2E tests).
  // Also expose the Zustand stores on window for E2E tests to read/manipulate state.
  // This MUST happen here (not as a module-level side effect in editorStore.ts) because
  // Next.js evaluates modules during SSR where `typeof window === 'undefined'`, and
  // client-side module evaluation timing is unreliable relative to React hydration.
  useEffect(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).__REACT_HYDRATED = true;
    // SECURITY: gated behind e2eHooksEnabled() — on in dev/test, and in a prod
    // build ONLY when NEXT_PUBLIC_E2E_HOOKS=true is baked in at build time (the
    // strict interactive-journey CI gate). A normal prod deploy never sets that
    // flag, so these hooks are never attached to window. The flag cannot be
    // flipped at runtime. A2: TS global declarations are in
    // web/src/types/forge-globals.d.ts.
    if (e2eHooksEnabled()) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__EDITOR_STORE = useEditorStore;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__CHAT_STORE = useChatStore;
      // Expose command dispatcher for agent viewport integration.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__FORGE_DISPATCH = (cmd: string, payload: Record<string, unknown>) => {
        const dispatcher = getCommandDispatcher();
        if (dispatcher) {
          dispatcher(cmd, payload);
          return true;
        }
        return false;
      };
      // Install a caller-supplied command dispatcher.
      //
      // WHY THIS EXISTS: `runPipelineFromPlan` (orchestratorSlice) refuses with
      // `ENGINE_NOT_READY_MESSAGE` and returns before a single step runs when
      // `getCommandDispatcher()` is null. The strict journey gate builds no WASM
      // and launches Chromium with `--disable-gpu`, which hangs `init_engine` —
      // so a dispatcher can never be installed there by the real engine, and the
      // whole generated-game pipeline would be untestable in that gate. This lets
      // it install a recording stand-in and drive the REAL pipeline.
      //
      // The supplied function is handed to the production `setCommandDispatcher`,
      // so it is wrapped in the same `tracked` wrapper every engine command goes
      // through (payload-bounds guard, analytics, rejection reporting) and wired
      // into all 20 slices — the gate exercises the real dispatch path, not a
      // parallel one.
      //
      // SECURITY: same build-time gate as `__EDITOR_STORE` above — never attached
      // in a normal production build, and the flag cannot be flipped at runtime.
      // `__EDITOR_STORE` already lets a caller invoke every store action, and
      // those dispatch through whatever dispatcher is currently installed — so
      // this adds no new way to ISSUE a command. What it does add is the
      // ability to REPLACE that dispatcher: once called, every command any
      // slice dispatches (not just ones the caller triggers) routes through
      // the supplied function, so a caller could intercept or rewrite commands
      // issued by the rest of the app. That capability is scoped by the same
      // build-time gate as everything else here.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__FORGE_SET_DISPATCH = (
        dispatch: (cmd: string, payload: unknown) => CommandResponse | void,
      ) => {
        setCommandDispatcher(dispatch);
      };
      // Runtime input-trace replay (#9902; pinned runtime #10007). The engine
      // replay spec drives the REAL replay runner through this: the same
      // `replayEntryPoints` the manual Replay controls and the AI tool use,
      // labelled 'manual', returning the JSON-serializable observed-state
      // outcome. Same build-time gate as the hooks above; never attached in a
      // normal production build.
      window.__FORGE_REPLAY = async (
        trace: unknown,
        config: { playerEntityId: string; collectibleEntityIds: string[] },
      ) => {
        const { runReplay } = await import('@/lib/playtest/replayEntryPoints');
        const result = await runReplay('manual', { trace, ...config });
        return result.outcome;
      };
      // Controlled replay sessions for the pause/cancel/restart scenario
      // (#10007). Sessions live in a registry in this closure, addressed by
      // id; settled sessions are dropped when the next one starts (the spec
      // reads `state(id)` after `result(id)`, so the last finished one stays
      // addressable until then — `lib/playtest/replaySessionRegistry`).
      // `state` joins the runner's progress with the engine's OWN evaluated
      // input and the observed player position from the play-tick bus, so the
      // spec asserts "cancellation released input" on what the engine
      // reports, not on the runner's bookkeeping. Same gate as `__FORGE_REPLAY`.
      const replaySessions = createReplaySessionRegistry();
      const replaySession = (id: string) => replaySessions.get(id);
      window.__FORGE_REPLAY_CONTROL = {
        start: async (trace, config, options) => {
          const { startReplaySession } = await import('@/lib/playtest/replayEntryPoints');
          const session = startReplaySession('manual', { trace, ...config }, options ?? {});
          return replaySessions.register({ playerEntityId: config.playerEntityId, handle: session.handle });
        },
        state: async (id) => {
          const { playerEntityId, handle } = replaySession(id);
          const { getLatestPlayTick } = await import('@/lib/playtest/playTickBus');
          const tick = getLatestPlayTick();
          return {
            ...handle.getProgress(),
            engineInput: tick ? { pressed: tick.inputState.pressed, axes: tick.inputState.axes } : null,
            playerPosition: tick?.entities[playerEntityId]?.position ?? null,
          };
        },
        control: (id, action) => replaySession(id).handle[action](),
        result: async (id) => {
          const result = await replaySession(id).handle.result;
          if (result.status === 'failed') {
            return { status: 'failed', error: result.error.message, ticksReplayed: result.ticksReplayed };
          }
          return result;
        },
      };
      // Feeds a `get_entity_details` answer into the confirmed spawn/transform
      // observation cache (#9899). Same gate and rationale as
      // `__FORGE_SET_DISPATCH` above: the strict journey gate's stand-in
      // dispatcher can accept a `get_entity_details` command, but has no
      // engine event callback to answer it through — `useEngineEvents` only
      // registers one against a real `wasmModule`, which this gate never
      // builds. Without this, `entitySetupExecutor`'s confirmed-observation
      // poll runs out its deadline against an always-empty cache on every
      // spawn. This writes straight to the same module-singleton cache the
      // real `QUERY_ENTITY_DETAILS` event populates
      // (`lib/game-creation/engineObservation.ts`) — it adds no new way to
      // observe or mutate scene state beyond what `__EDITOR_STORE` already
      // exposes, only a way to answer a query the real engine would.
      window.__FORGE_RECORD_ENTITY_OBSERVATION = recordEntityObservation;
      // Reads the confirmed spawn/transform observation cache back (#9899), the
      // mirror of the recorder above. Same build-time gate. A real engine build
      // populates that cache off the `QUERY_ENTITY_DETAILS` event, so this lets
      // an @engine E2E assert on the SAME typed `ObservedEntity` the
      // orchestrator's `observeEntity` reads — the confirmation the slice adds —
      // rather than an adjacent store field like `primaryTransform`. Read-only:
      // it exposes no way to observe or mutate scene state beyond what
      // `__EDITOR_STORE` already does.
      window.__FORGE_READ_ENTITY_OBSERVATION = readEntityObservation;
    }
  }, []);

  // The engine reports its own edits, but it does not know about the game UI, the
  // music or the dialogue, so a change made only there has to mark the scene as unsaved (#10557).
  useEffect(() => useUIBuilderStore.subscribe((now, before) => {
    if (now.screens !== before.screens || now.globalTheme !== before.globalTheme) {
      useEditorStore.getState().setSceneModified(true);
    }
  }), []);
  useEffect(() => useMusicArrangementStore.subscribe((now, before) => {
    if (now.arrangement !== before.arrangement) useEditorStore.getState().setSceneModified(true);
  }), []);
  useEffect(() => useDialogueStore.subscribe((now, before) => {
    if (now.dialogueTrees !== before.dialogueTrees) useEditorStore.getState().setSceneModified(true);
  }), []);

  // Periodic IndexedDB auto-save (every 30 s)
  useEffect(() => {
    const handle = startAutoSave(
      () => useEditorStore.getState(),
      () => {
        // This ticker dispatches `export_scene` DIRECTLY rather than through
        // the store's `saveScene`, so it does not inherit that action's refusal
        // and needs its own: after a rejected scene load the engine holds an
        // empty scene, and every SCENE_EXPORTED consumer (localStorage
        // autosave, the IndexedDB cache, the sessionStorage panic backup) would
        // record it as this project's recoverable state (#10056).
        if (useEditorStore.getState().sceneLoadError) return;
        const dispatcher = getCommandDispatcher();
        // `export_scene`, not `save_scene`: only export emits SCENE_EXPORTED, which
        // is what writes the recovery copy. `save_scene`
        // is an engine stub that emits nothing, so crash-recovery autosave never
        // wrote a byte until the user had already saved by hand (PF-1097).
        if (dispatcher) dispatcher('export_scene', {});
      },
    );
    return () => handle.stop();
  }, []);

  // --- Compact layout (mobile/tablet) --- unchanged
  if (layout.mode === 'compact') {
    // h-dvh, not h-screen: 100vh is the LARGE viewport on mobile browsers and
    // would overflow <ViewportLock> by the browser-chrome height (PF-1017).
    return (
      <div className="relative h-dvh w-screen bg-zinc-950">
        {/* Top bar - simplified */}
        <div className="flex h-8 items-center justify-between border-b border-zinc-800 bg-zinc-900 px-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="shrink-0 text-xs font-semibold text-zinc-400">SpawnForge</span>
            {sceneName !== 'Untitled' && (
              <>
                <span className="text-zinc-700">/</span>
                <SceneNameDisplay sceneName={sceneName} className="truncate text-[10px] text-zinc-400" />
              </>
            )}
          </div>
          <PlayControls />
          <HelpMenu onOpenShortcuts={() => setShortcutsOpen(true)} onOpenFeedback={() => setFeedbackOpen(true)} />
        </div>

        {/* Canvas fills remaining space */}
        <div className="absolute inset-0 top-8 bottom-12">
          <CanvasArea />
          <MobileBanner />
        </div>

        {/* Bottom toolbar */}
        <MobileToolbar
          onToggleLeft={() => setLeftDrawerOpen((o) => !o)}
          onToggleRight={() => setRightDrawerOpen((o) => !o)}
          onQuickStart={openQuickStart}
        />

        {/* Drawers */}
        <DrawerPanel side="left" open={leftDrawerOpen} onClose={() => setLeftDrawerOpen(false)} width={280}>
          <SceneHierarchy />
        </DrawerPanel>
        <DrawerPanel side="right" open={rightDrawerOpen} onClose={() => setRightDrawerOpen(false)} width={300}>
          <RightPanelTabs activeTab={rightPanelTab} onTabChange={setRightPanelTab} />
          <div className="flex-1 overflow-hidden">
            <RightPanelContent activeTab={rightPanelTab} />
          </div>
        </DrawerPanel>

        <AutoSaveRecovery />
        <ProjectSetChoiceDialog />
        <ChatOverlay />
        <SceneTransitionOverlay />
        <DialogueOverlay />
        <TutorialOverlay />
        <OnboardingChecklist />
        <TokenDepletedModal />
        <Suspense fallback={null}>
          <OnboardingGate onRequestQuickStart={openQuickStart} quickStartOpen={quickStartOpen} isHeld={holdsWelcome} />
          <QuickStartDialog open={quickStartOpen} onClose={closeQuickStart} idea={idea} />
          {templateStart}
          {/* Nobody asks for it, so nobody is told when it cannot be loaded. */}
          <FirstChanges open={false} />
          <ShaderEditorOverlay />
          <KeyboardShortcutsPanel open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
          <ShortcutCheatSheet open={cheatSheetOpen} onClose={() => setCheatSheetOpen(false)} />
          <FeedbackDialog open={feedbackOpen} onClose={() => setFeedbackOpen(false)} />
        </Suspense>
        {activeCelebration && (
          <Celebration
            key={activeCelebration.id}
            title={activeCelebration.title}
            message={activeCelebration.message}
            onDismiss={dismissCelebration}
          />
        )}
      </div>
    );
  }

  // --- Desktop layout: Sidebar + Dockview Workspace ---
  return (
    <div className="flex h-dvh w-screen flex-col bg-zinc-950">
      {/* Top bar */}
      <div className="flex h-8 shrink-0 items-center justify-between border-b border-zinc-800 bg-zinc-900 px-3">
        <div className="flex items-center gap-3">
          <span className="text-xs font-semibold text-zinc-400">SpawnForge</span>
          <div className="h-3 w-px bg-zinc-700" />
          <SceneNameDisplay sceneName={sceneName} />
          <SceneToolbar />
          {/* PF-1215: the only visible entry into the game-creation pipeline. */}
          <Button size="sm" data-testid="quick-start-trigger" onClick={openQuickStart}>
            Make me a game
          </Button>
        </div>
        <div className="flex items-center gap-2">
          <PlayControls />
          <GenerationStatus />
        </div>
        <div className="flex items-center gap-3">
          <PanelsMenu />
          <LayoutMenu />
          <HelpMenu onOpenShortcuts={() => setShortcutsOpen(true)} onOpenFeedback={() => setFeedbackOpen(true)} />
          <TokenBalance />
          {hasClerk && <UserButton />}
        </div>
      </div>

      <TokenWarningBanner />

      {/* Main area: Sidebar + Dockview */}
      <main className="flex flex-1 overflow-hidden" aria-label="Editor workspace">
        {/* Tool sidebar */}
        <Sidebar />

        {/* Dockview workspace fills remaining space */}
        <div className="flex-1 overflow-hidden">
          <WorkspaceProvider />
        </div>
      </main>

      <AutoSaveRecovery />
      <ProjectSetChoiceDialog />
      <ChatOverlay />
      <SceneTransitionOverlay />
      <DialogueOverlay />
      <TutorialOverlay />
      <OnboardingChecklist />
      <TokenDepletedModal />
      <Suspense fallback={null}>
        <OnboardingGate onRequestQuickStart={openQuickStart} quickStartOpen={quickStartOpen} isHeld={holdsWelcome} />
        <QuickStartDialog open={quickStartOpen} onClose={closeQuickStart} idea={idea} />
        {templateStart}
        {/* Nobody asks for it, so nobody is told when it cannot be loaded. */}
        <FirstChanges open={false} />
        <ShaderEditorOverlay />
        <KeyboardShortcutsPanel open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
        <ShortcutCheatSheet open={cheatSheetOpen} onClose={() => setCheatSheetOpen(false)} />
        <FeedbackDialog open={feedbackOpen} onClose={() => setFeedbackOpen(false)} />
      </Suspense>
      {mcpBridgeAsked && (
        <Suspense fallback={null}>
          <McpBridgeIndicator />
        </Suspense>
      )}
      <PerformanceProfiler />
      {activeCelebration && (
        <Celebration
          key={activeCelebration.id}
          title={activeCelebration.title}
          message={activeCelebration.message}
          onDismiss={dismissCelebration}
        />
      )}
      <ThemeAmbient />
    </div>
  );
}
