'use client';

import { useEffect, useState } from 'react';
import { Bug, Move, Palette, X } from 'lucide-react';
import { revealChat } from '@/lib/chat/revealChat';
import { useChatStore } from '@/stores/chatStore';
import { useEditorStore } from '@/stores/editorStore';
import { useOnboardingStore } from '@/stores/onboardingStore';

/** The person finishes the sentence, so that the change is theirs. */
const CHANGES = [
  { label: 'Change a color', draft: 'Change the color of ', icon: Palette },
  { label: 'Add an enemy', draft: 'Add an enemy that ', icon: Bug },
  { label: 'Move a platform', draft: 'Move the platform ', icon: Move },
] as const;

/**
 * Whether the person has just come back from playing a game that AI built, for the first time.
 *
 * Not while they play: the editor puts everything back when they stop, and a change made then
 * would be lost.
 */
function useIsBackFromFirstPlay(): [boolean, () => void] {
  const [isBack, setIsBack] = useState(false);
  useEffect(() => {
    let { engineMode } = useEditorStore.getState();
    let hasPlayedBuiltGame = false;
    return useEditorStore.subscribe((state) => {
      if (state.engineMode === engineMode) return;
      const wasEditing = engineMode === 'edit';
      engineMode = state.engineMode;
      if (engineMode !== 'edit') {
        if (wasEditing) hasPlayedBuiltGame = state.orchestratorStatus === 'completed';
        setIsBack(false);
        return;
      }
      const onboarding = useOnboardingStore.getState();
      if (!hasPlayedBuiltGame || onboarding.firstChangesShown) return;
      onboarding.markFirstChangesShown();
      setIsBack(true);
    });
  }, []);
  return [isBack, () => setIsBack(false)];
}

/** Three first things to change in a game that AI has built (#10173). Shown once for each person. */
export function FirstChanges() {
  const [isShown, hide] = useIsBackFromFirstPlay();

  const choose = (draft: string) => {
    useChatStore.getState().setComposerDraft(draft);
    revealChat();
    hide();
  };

  return (
    // Always there, because a screen reader announces only what changes in a region it knows.
    <div role="status" className="pointer-events-none fixed inset-x-0 bottom-16 z-40 flex justify-center px-4">
      {isShown && (
        <div className="pointer-events-auto max-w-md rounded-lg border border-zinc-700 bg-zinc-900 p-4 shadow-xl">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-sm font-semibold text-zinc-100">Now make it yours</p>
              <p className="mt-1 text-xs text-zinc-400">
                Choose what to change and finish the sentence. Nothing happens until you send it.
              </p>
            </div>
            <button
              type="button"
              onClick={hide}
              aria-label="Close suggestions"
              className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {CHANGES.map(({ label, draft, icon: Icon }) => (
              <button
                key={label}
                type="button"
                onClick={() => choose(draft)}
                className="flex min-h-[44px] items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-800 px-3 text-sm text-zinc-100 hover:border-blue-500"
              >
                <Icon size={16} aria-hidden="true" />
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
