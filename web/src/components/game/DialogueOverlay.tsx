'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { MessageSquare, ChevronRight, History } from 'lucide-react';
import { useDialogueStore, getTree, type TextNode, type ChoiceNode, type DialogueChoice } from '@/stores/dialogueStore';
import { useEditorStore } from '@/stores/editorStore';

const TYPEWRITER_MS = 30; // ms per character
/** How long after Escape has closed a dialogue the next Escape is for the game. */
const ESCAPE_AGAIN_MS = 1000;

/** Where keys are typed, or belong to something else that is open. */
const OWN_KEYS = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="dialog"], [role="alertdialog"]';

export function DialogueOverlay() {
  const isActive = useDialogueStore((s) => s.runtime.isActive);
  const currentNodeId = useDialogueStore((s) => s.runtime.currentNodeId);
  const activeTreeId = useDialogueStore((s) => s.runtime.activeTreeId);
  const dialogueTrees = useDialogueStore((s) => s.dialogueTrees);
  const runtimeHistory = useDialogueStore((s) => s.runtime.history);
  const typewriterComplete = useDialogueStore((s) => s.runtime.typewriterComplete);
  const displayedText = useDialogueStore((s) => s.runtime.displayedText);
  const currentChoices = useDialogueStore((s) => s.runtime.currentChoices);
  const advanceDialogue = useDialogueStore((s) => s.advanceDialogue);
  const selectChoice = useDialogueStore((s) => s.selectChoice);
  const skipTypewriter = useDialogueStore((s) => s.skipTypewriter);
  const endDialogue = useDialogueStore((s) => s.endDialogue);
  const engineMode = useEditorStore((s) => s.engineMode);

  const isOpen = isActive && engineMode === 'play';
  const overlay = useRef<HTMLDivElement>(null);
  const closedByEscape = useRef(-Infinity);

  const [showHistory, setShowHistory] = useState(false);
  const [typewriterText, setTypewriterText] = useState('');
  const [typewriterDone, setTypewriterDone] = useState(false);

  // Get current node
  const tree = (activeTreeId ? getTree(dialogueTrees, activeTreeId) : undefined) ?? null;
  const currentNode = tree?.nodes.find((n) => n.id === currentNodeId) ?? null;

  // The starting text is derived from the current node and the store's
  // typewriterComplete flag, so it is computed during render — the very first
  // paint of a new line already shows the right thing instead of flashing the
  // previous line's text for a frame.
  const typewriterKey = `${currentNodeId ?? ''}|${typewriterComplete}`;
  const [prevTypewriterKey, setPrevTypewriterKey] = useState<string | null>(null);
  if (prevTypewriterKey !== typewriterKey) {
    setPrevTypewriterKey(typewriterKey);
    if (!currentNode || currentNode.type !== 'text') {
      setTypewriterText('');
      setTypewriterDone(true);
    } else if (typewriterComplete) {
      setTypewriterText(currentNode.text);
      setTypewriterDone(true);
    } else {
      setTypewriterText('');
      setTypewriterDone(false);
    }
  }

  // Typewriter effect — owns only the ticking, which is deferred by design.
  useEffect(() => {
    if (!currentNode || currentNode.type !== 'text') {
      return;
    }

    if (typewriterComplete) {
      return;
    }

    const fullText = currentNode.text;
    let charIndex = 0;

    const interval = setInterval(() => {
      charIndex++;
      if (charIndex >= fullText.length) {
        setTypewriterText(fullText);
        setTypewriterDone(true);
        clearInterval(interval);
        // Mark typewriter as complete in store
        skipTypewriter();
      } else {
        setTypewriterText(fullText.slice(0, charIndex));
      }
    }, TYPEWRITER_MS);

    return () => clearInterval(interval);
  }, [currentNodeId, currentNode, typewriterComplete, skipTypewriter]);

  // Keyboard navigation. Keys that the dialogue uses go no further: the game's canvas would
  // stop Play for Escape, and the game would jump for Space. Releasing a key is not taken,
  // or the game would think that it is still held.
  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      if (e.ctrlKey || e.metaKey || e.altKey || target?.closest(OWN_KEYS)) return;
      // A button of the dialogue that has the focus takes these itself.
      if ((e.key === ' ' || e.key === 'Enter') && target !== null && overlay.current?.contains(target)) {
        e.stopPropagation();
        return;
      }

      // H key toggles history
      if (e.key === 'h' || e.key === 'H') {
        e.stopPropagation();
        setShowHistory((prev) => !prev);
        return;
      }

      // Space/Enter advances text nodes
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        // Still held from a jump that led to the dialogue.
        if (e.repeat) return;
        if (currentNode?.type === 'text') {
          if (!typewriterDone) {
            skipTypewriter();
          } else {
            advanceDialogue();
          }
        }
        return;
      }

      // Escape ends dialogue
      if (e.key === 'Escape') {
        // A script can start the dialogue again each time it ends. This one is for the game,
        // so that a player can always stop it with the keyboard.
        if (!e.repeat && Date.now() - closedByEscape.current < ESCAPE_AGAIN_MS) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.repeat) return;
        closedByEscape.current = Date.now();
        endDialogue();
        return;
      }

      // Number keys select choices (1-9)
      if (currentChoices.length > 0) {
        const num = parseInt(e.key, 10);
        if (num >= 1 && num <= currentChoices.length) {
          e.stopPropagation();
          selectChoice(currentChoices[num - 1].id);
        }
      }
    },
    [currentNode, typewriterDone, currentChoices, advanceDialogue, selectChoice, skipTypewriter, endDialogue]
  );

  useEffect(() => {
    if (!isOpen) return;
    // On the way down, so that this comes before the canvas.
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [isOpen, handleKeyDown]);

  // Clicking in the dialogue takes the focus from the game, and closing it leaves the focus
  // nowhere. The player should not have to click the game again.
  useEffect(() => {
    if (!isOpen) return;
    const before = document.activeElement;
    return () => {
      const isNowhere = document.activeElement === null || document.activeElement === document.body;
      if (before instanceof HTMLCanvasElement && before.isConnected && isNowhere) before.focus();
    };
  }, [isOpen]);

  // Only show in play mode when active
  if (!isOpen) return null;

  const speaker =
    currentNode?.type === 'text'
      ? (currentNode as TextNode).speaker
      : currentNode?.type === 'choice'
        ? (currentNode as ChoiceNode).speaker
        : null;

  return (
    <div ref={overlay} className="fixed inset-x-0 bottom-0 z-[100] flex flex-col items-center pb-8 pointer-events-none">
      {/* History panel */}
      {showHistory && runtimeHistory.length > 0 && (
        <div className="mb-2 w-[600px] max-w-[90vw] max-h-48 overflow-y-auto rounded-lg border border-zinc-700 bg-zinc-900/95 p-3 pointer-events-auto">
          <div className="mb-2 flex items-center gap-1.5 text-xs text-zinc-400">
            <History size={12} />
            <span>Dialogue History</span>
          </div>
          {runtimeHistory.map((entry, i) => (
            <div key={i} className="mb-1 text-xs">
              <span className="font-medium text-zinc-300">{entry.speaker}:</span>{' '}
              <span className="text-zinc-400">{entry.text}</span>
            </div>
          ))}
        </div>
      )}

      {/* Main dialogue box */}
      <div className="w-[600px] max-w-[90vw] rounded-lg border border-zinc-700 bg-zinc-900/95 shadow-2xl pointer-events-auto backdrop-blur-sm">
        {/* Speaker name bar */}
        {speaker && (
          <div className="flex items-center gap-2 border-b border-zinc-800 px-4 py-2">
            <MessageSquare size={14} className="text-blue-400" />
            <span className="text-sm font-semibold text-blue-400">{speaker}</span>
          </div>
        )}

        {/* Text content */}
        {currentNode?.type === 'text' && (
          <div className="px-4 py-3">
            <p className="text-sm leading-relaxed text-zinc-200">{typewriterText}</p>
            {typewriterDone && (
              <div className="mt-2 text-right text-xs text-zinc-400">
                <ChevronRight size={12} className="inline" /> Space to continue
              </div>
            )}
          </div>
        )}

        {/* Choice content */}
        {currentNode?.type === 'choice' && (
          <div className="px-4 py-3">
            {displayedText && (
              <p className="mb-3 text-sm text-zinc-300">{displayedText}</p>
            )}
            <div className="space-y-1.5">
              {currentChoices.map((choice: DialogueChoice, idx: number) => (
                <button
                  key={choice.id}
                  onClick={() => selectChoice(choice.id)}
                  className="flex w-full items-center gap-2 rounded border border-zinc-700 bg-zinc-800 px-3 py-2 text-left text-sm text-zinc-200 transition-colors hover:border-blue-500/50 hover:bg-zinc-700"
                >
                  <span className="shrink-0 rounded bg-zinc-700 px-1.5 py-0.5 text-xs font-mono text-zinc-400">
                    {idx + 1}
                  </span>
                  <span>{choice.text}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Nothing to show. Every block above is gated on `currentNode`, so
            without this the box renders as an empty shell that reads as a hang
            rather than as a dialogue that ended. The store ends a dialogue whose
            tree is dropped on load; this covers the tree being made unreadable
            underneath a running dialogue by any other writer. */}
        {!currentNode && (
          <div className="px-4 py-3">
            <p className="text-sm leading-relaxed text-zinc-300">
              This conversation can&apos;t continue — its dialogue could not be read.
            </p>
          </div>
        )}

        {/* Bottom bar */}
        <div className="flex items-center justify-between border-t border-zinc-800 px-4 py-1.5 text-xs text-zinc-400">
          <button
            // A click does not take the focus, or Space would press this instead of going on.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setShowHistory((prev) => !prev)}
            className="flex items-center gap-1 hover:text-zinc-300 transition-colors"
          >
            <History size={10} />H — History
          </button>
          <button
            onClick={endDialogue}
            className="hover:text-zinc-300 transition-colors"
          >
            Esc — Close
          </button>
        </div>
      </div>
    </div>
  );
}
