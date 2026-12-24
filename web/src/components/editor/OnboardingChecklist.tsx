/**
 * Onboarding checklist panel showing getting-started tasks.
 * Auto-completes tasks based on user actions and tracks progress.
 */

'use client';

import { useState, useEffect, useCallback } from 'react';
import { CheckCircle2, Circle, ChevronDown, ChevronUp, X, Trophy } from 'lucide-react';
import { useOnboardingStore } from '@/stores/onboardingStore';
import { useEditorStore } from '@/stores/editorStore';
import { useChatStore } from '@/stores/chatStore';
import { tutorialCompletesOnboarding } from '@/data/tutorials';
import { hasCelebrated } from '@/lib/celebrations/milestones';

interface ChecklistTask {
  id: string;
  title: string;
  description: string;
  category: 'basics' | 'advanced';
  checkCompletion: (state: ReturnType<typeof useEditorStore.getState>) => boolean;
}

type EditorSnapshot = ReturnType<typeof useEditorStore.getState>;

// `?? {}`: these run on whatever snapshot they are given, and must never throw.
const hasComponent = (state: EditorSnapshot, type: string) =>
  Object.values(state.allGameComponents ?? {}).some((list) => list.some((component) => component.type === type));

const CHECKLIST_TASKS: ChecklistTask[] = [
  {
    id: 'add-player',
    title: 'Add a player',
    description: 'Press + at the top left and choose Player',
    category: 'basics',
    checkCompletion: (state) => hasComponent(state, 'characterController'),
  },
  {
    id: 'add-coin',
    title: 'Add a coin or a goal',
    description: 'Now there is a way to win',
    category: 'basics',
    checkCompletion: (state) => hasComponent(state, 'collectible') || hasComponent(state, 'winCondition'),
  },
  {
    id: 'press-play',
    title: 'Press Play',
    description: 'Walk with the arrow keys. Esc stops the game',
    category: 'basics',
    checkCompletion: () => hasCelebrated('FIRST_PLAY'),
  },
  {
    id: 'win-game',
    title: 'Win your game',
    description: 'Collect all coins or reach the goal',
    category: 'basics',
    checkCompletion: () => hasCelebrated('FIRST_WIN'),
  },
  {
    id: 'use-ai-chat',
    title: 'Ask the AI',
    description: 'Press Ctrl+K and say what you want',
    category: 'basics',
    checkCompletion: () =>
      useChatStore.getState().messages.filter((m) => m.role === 'user').length > 0,
  },
  {
    id: 'build-with-ai',
    title: 'Let the AI build a game',
    description: 'Press "Make me a game" and describe it',
    category: 'basics',
    // Completion is recomputed from live state on every store change, so a
    // status check alone would untick the moment the next run starts. The
    // FIRST_AI_GENERATION record, written once by useCelebrations when a run
    // completes, is what keeps it ticked (#10170).
    checkCompletion: (state) =>
      state.orchestratorStatus === 'completed' || hasCelebrated('FIRST_AI_GENERATION'),
  },
  {
    id: 'export-game',
    title: 'Download your game',
    description: 'Press the download arrow at the top',
    category: 'advanced',
    checkCompletion: () => {
      // Export success tracked via cloudSaveStatus or isExporting completed
      const state = useEditorStore.getState();
      return state.cloudSaveStatus === 'saved';
    },
  },
  {
    id: 'create-prefab',
    title: 'Save an object to use again',
    description: 'Panels, then Prefabs',
    category: 'advanced',
    checkCompletion: () => {
      try {
        const stored = localStorage.getItem('forge-prefabs');
        if (!stored) return false;
        const prefabs = JSON.parse(stored);
        return Array.isArray(prefabs) && prefabs.some((p: { builtIn?: boolean }) => !p.builtIn);
      } catch { return false; }
    },
  },
  {
    id: 'add-particles',
    title: 'Add fire, smoke or sparks',
    description: 'Complexity Level at the bottom left: Expert. Then Particles in the Inspector',
    category: 'advanced',
    checkCompletion: (state) => state.particleEnabled,
  },
  {
    id: 'add-audio',
    title: 'Add a sound',
    description: 'Complexity Level at the bottom left: Intermediate. Then Audio in the Inspector',
    category: 'advanced',
    // Any entity carrying audio completes this, not just the most recently
    // changed one — the store holds a map now rather than a single component.
    // `?? {}` because these predicates run against whatever state snapshot they
    // are handed; `Object.keys(undefined)` throws, and a checklist item must
    // never be able to take down the panel that renders it.
    checkCompletion: (state) => Object.keys(state.entityAudio ?? {}).length > 0,
  },
  {
    id: 'build-ui',
    title: 'Make a menu or a score display',
    description: 'The UI Builder tab on the right',
    category: 'advanced',
    checkCompletion: (state) => state.hudElements.length > 0,
  },
  {
    id: 'add-animation',
    title: 'Use a model that moves',
    description: 'Assets tab: import a 3D model with animations',
    category: 'advanced',
    checkCompletion: (state) => state.primaryAnimationClip !== null,
  },
  {
    id: 'publish-game',
    title: 'Publish your game',
    description: 'So that others can play it',
    category: 'advanced',
    checkCompletion: (state) => state.projectId !== null && state.cloudSaveStatus === 'saved',
  },
];

const STORAGE_KEY = 'forge-checklist-dismissed';

export function OnboardingChecklist() {
  const [dismissed, setDismissed] = useState(() => {
    if (typeof window === 'undefined') return true;
    return !!window.localStorage.getItem(STORAGE_KEY);
  });
  // Closed at first: the hint in the view leads through the first steps, and open it covers
  // a good part of a small view.
  const [collapsed, setCollapsed] = useState(true);
  const [completedTasks, setCompletedTasks] = useState<Set<string>>(new Set());

  const tutorialCompleted = useOnboardingStore((s) => s.tutorialCompleted);
  // Only a hands-on tutorial counts. Any completed tutorial used to dismiss
  // this checklist for good, and a highlight-only one such as the
  // "What can SpawnForge do?" tour teaches none of its tasks (#10171).
  const hasCompletedOnboarding = Object.entries(tutorialCompleted).some(
    ([id, done]) => done && tutorialCompletesOnboarding(id),
  );

  // Auto-dismiss if user completed onboarding via tutorial
  const [prevOnboarded, setPrevOnboarded] = useState(hasCompletedOnboarding);
  if (prevOnboarded !== hasCompletedOnboarding) {
    setPrevOnboarded(hasCompletedOnboarding);
    if (hasCompletedOnboarding && !dismissed) {
      setDismissed(true);
      localStorage.setItem(STORAGE_KEY, '1');
    }
  }

  // Check task completion on editor state changes
  useEffect(() => {
    const unsubscribe = useEditorStore.subscribe((state) => {
      const newCompleted = new Set<string>();

      CHECKLIST_TASKS.forEach((task) => {
        if (task.checkCompletion(state)) {
          newCompleted.add(task.id);
        }
      });

      setCompletedTasks(newCompleted);
    });

    return unsubscribe;
  }, []);

  const handleDismiss = useCallback(() => {
    setDismissed(true);
    localStorage.setItem(STORAGE_KEY, '1');
  }, []);

  if (dismissed) return null;

  const basicsTasks = CHECKLIST_TASKS.filter((t) => t.category === 'basics');
  const advancedTasks = CHECKLIST_TASKS.filter((t) => t.category === 'advanced');

  const basicsCompleted = basicsTasks.filter((t) => completedTasks.has(t.id)).length;
  const advancedCompleted = advancedTasks.filter((t) => completedTasks.has(t.id)).length;
  const totalCompleted = completedTasks.size;
  const totalTasks = CHECKLIST_TASKS.length;
  const progressPercent = Math.round((totalCompleted / totalTasks) * 100);

  return (
    <div className="absolute bottom-2 left-2 z-10 w-72 max-w-[calc(100%-1rem)] rounded-lg border border-zinc-700 bg-zinc-900 shadow-2xl">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-zinc-800 px-3 py-2">
        <div className="flex items-center gap-2">
          <Trophy size={16} className="text-blue-400" />
          <span className="text-sm font-semibold text-zinc-200">Getting Started</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={() => setCollapsed((c) => !c)}
            className="rounded p-1 text-zinc-400 hover:text-zinc-300 transition-colors"
            title={collapsed ? 'Expand' : 'Collapse'}
          >
            {collapsed ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
          <button
            onClick={handleDismiss}
            className="rounded p-1 text-zinc-400 hover:text-zinc-300 transition-colors"
            title="Dismiss checklist"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {!collapsed && (
        <>
          {/* Progress bar */}
          <div className="border-b border-zinc-800 px-3 py-2">
            <div className="mb-1 flex items-center justify-between text-xs text-zinc-400">
              <span>Progress</span>
              <span>
                {totalCompleted} / {totalTasks}
              </span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-zinc-800">
              <div
                className="h-full bg-blue-600 transition-all duration-300"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
          </div>

          {/* Task lists */}
          <div className="max-h-[min(24rem,50vh)] overflow-y-auto px-3 py-2">
            {/* Basics */}
            <div className="mb-3">
              <div className="mb-2 flex items-center gap-2">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Basics
                </h4>
                <span className="text-xs text-zinc-400">
                  {basicsCompleted}/{basicsTasks.length}
                </span>
              </div>
              <div className="space-y-1.5">
                {basicsTasks.map((task) => (
                  <TaskItem
                    key={task.id}
                    task={task}
                    completed={completedTasks.has(task.id)}
                  />
                ))}
              </div>
            </div>

            <div>
              <div className="mb-2 flex items-center gap-2">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Next steps
                </h4>
                <span className="text-xs text-zinc-400">
                  {advancedCompleted}/{advancedTasks.length}
                </span>
              </div>
              <div className="space-y-1.5">
                {advancedTasks.map((task) => (
                  <TaskItem
                    key={task.id}
                    task={task}
                    completed={completedTasks.has(task.id)}
                  />
                ))}
              </div>
            </div>

            {/* All done message */}
            {totalCompleted === totalTasks && (
              <div className="mt-3 rounded border border-green-700/50 bg-green-900/20 px-3 py-2 text-xs text-green-300">
                <div className="flex items-center gap-2">
                  <Trophy size={14} className="text-green-400" />
                  <span className="font-semibold">All tasks complete!</span>
                </div>
                <p className="mt-1 text-green-400/80">
                  You did it all. Keep building!
                </p>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function TaskItem({
  task,
  completed,
}: {
  task: ChecklistTask;
  completed: boolean;
}) {
  return (
    <div
      className={`flex items-start gap-2 rounded px-2 py-1.5 transition-colors ${
        completed ? 'bg-green-900/20' : 'hover:bg-zinc-800'
      }`}
    >
      {completed ? (
        <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-green-500" />
      ) : (
        <Circle size={16} className="mt-0.5 shrink-0 text-zinc-400" />
      )}
      <div className="flex-1">
        <div
          className={`text-sm font-medium ${
            completed ? 'text-zinc-400 line-through' : 'text-zinc-300'
          }`}
        >
          {task.title}
        </div>
        <div className="text-xs text-zinc-400">{task.description}</div>
      </div>
    </div>
  );
}
