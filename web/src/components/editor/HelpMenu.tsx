'use client';

import { useState, useRef, useEffect, useCallback } from 'react';
import { HelpCircle, Keyboard, BookOpen, Compass, GraduationCap, RotateCcw, MessageSquareText } from 'lucide-react';
import { TUTORIALS } from '@/data/tutorials';
import { useOnboardingStore } from '@/stores/onboardingStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import { fitInWindow } from '@/lib/dom/fitInWindow';

const WELCOMED_KEY = 'forge-welcomed';

/**
 * The menu's focusable items, in the order the user tabs and arrows through them.
 *
 * This used to be an `itemsRef` array filled by a callback ref per item, indexed
 * by a `let itemIndex` counter incremented during render. That is render-time
 * bookkeeping deciding where a ref write lands (`react-hooks/refs` refuses it,
 * and rightly — the indices only lined up because the counter reset on every
 * render, so one conditionally rendered item would have shifted every later item
 * into the wrong arrow-key slot silently).
 *
 * The DOM already holds the answer, in true visual order, and both callers reach
 * it somewhere refs are legal to read: an effect and an event handler. Disabled
 * items stay in the list deliberately — that is the existing behaviour, and
 * `MenuItem` renders them as real buttons.
 */
function menuItems(root: HTMLElement | null): HTMLButtonElement[] {
  if (!root) return [];
  return Array.from(root.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
}


interface HelpMenuProps {
  onOpenShortcuts: () => void;
  onOpenFeedback: () => void;
}

export function HelpMenu({ onOpenShortcuts, onOpenFeedback }: HelpMenuProps) {
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const startTutorial = useOnboardingStore((s) => s.startTutorial);
  const openPanel = useWorkspaceStore((s) => s.openPanel);
  const hasWorkspaceApi = useWorkspaceStore((s) => s.api !== null);

  const close = useCallback(() => {
    setOpen(false);
    buttonRef.current?.focus();
  }, []);

  // Close on outside click
  useEffect(() => {
    if (!open) return;
    const handleClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        close();
      }
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [open, close]);

  // Focus first item when menu opens
  useEffect(() => {
    if (open) {
      // Defer to next frame so items are rendered
      requestAnimationFrame(() => {
        menuItems(menuRef.current)[0]?.focus();
      });
    }
  }, [open]);

  const handleMenuKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const items = menuItems(menuRef.current);
      const idx = items.indexOf(document.activeElement as HTMLButtonElement);

      switch (e.key) {
        case 'ArrowDown': {
          e.preventDefault();
          const next = idx < items.length - 1 ? idx + 1 : 0;
          items[next]?.focus();
          break;
        }
        case 'ArrowUp': {
          e.preventDefault();
          const prev = idx > 0 ? idx - 1 : items.length - 1;
          items[prev]?.focus();
          break;
        }
        case 'Escape':
          e.preventDefault();
          close();
          break;
        case 'Tab':
          close();
          break;
      }
    },
    [close]
  );

  const handleStartTutorial = (id: string) => {
    close();
    startTutorial(id);
  };

  // Highlight-only tour of AI building, Play and Export (#10171). It spends no
  // tokens and does not count as finishing onboarding.
  const handleCapabilitiesTour = () => {
    close();
    startTutorial('capabilities');
  };

  const handleResetWelcome = () => {
    close();
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(WELCOMED_KEY);
    }
    window.location.reload();
  };

  const handleOpenShortcuts = () => {
    close();
    onOpenShortcuts();
  };

  const handleOpenDocs = () => {
    if (!hasWorkspaceApi) return;
    close();
    openPanel('docs');
  };

  const handleOpenFeedback = () => {
    close();
    onOpenFeedback();
  };

  return (
    <div ref={menuRef} className="relative">
      <button
        ref={buttonRef}
        onClick={() => setOpen((prev) => !prev)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
        className="rounded p-1 text-zinc-400 hover:text-zinc-300 transition-colors"
        title="Help"
        aria-label="Help menu"
        aria-expanded={open}
        aria-haspopup="menu"
      >
        <HelpCircle size={14} />
      </button>

      {open && (
        <div
          ref={fitInWindow}
          role="menu"
          className="absolute right-0 top-full mt-1 z-[60] w-64 rounded-lg border border-zinc-700 bg-zinc-900 py-1 shadow-xl"
          onKeyDown={handleMenuKeyDown}
        >
          <MenuItem
            icon={<Keyboard size={14} />}
            label="Keyboard Shortcuts"
            shortcut="?"
            onClick={handleOpenShortcuts}
          />
          <MenuItem
            icon={<BookOpen size={14} />}
            label="Documentation"
            shortcut="F1"
            onClick={handleOpenDocs}
            disabled={!hasWorkspaceApi}
          />
          <div className="my-1 h-px bg-zinc-800" role="separator" />
          <MenuItem
            icon={<Compass size={14} />}
            label="What can SpawnForge do?"
            onClick={handleCapabilitiesTour}
          />
          {TUTORIALS.filter(({ id }) => id !== 'capabilities').map(({ id, name }) => (
            <MenuItem
              key={id}
              icon={<GraduationCap size={14} />}
              label={`Tutorial: ${name}`}
              onClick={() => handleStartTutorial(id)}
            />
          ))}
          <MenuItem
            icon={<RotateCcw size={14} />}
            label="Show Welcome Screen"
            onClick={handleResetWelcome}
          />
          <div className="my-1 h-px bg-zinc-800" role="separator" />
          <MenuItem
            icon={<MessageSquareText size={14} />}
            label="Send Feedback"
            onClick={handleOpenFeedback}
          />
        </div>
      )}
    </div>
  );
}

import { forwardRef } from 'react';

const MenuItem = forwardRef<
  HTMLButtonElement,
  {
    icon: React.ReactNode;
    label: string;
    shortcut?: string;
    onClick: () => void;
    disabled?: boolean;
  }
>(function MenuItem({ icon, label, shortcut, onClick, disabled }, ref) {
  return (
    <button
      ref={ref}
      role="menuitem"
      tabIndex={-1}
      onClick={onClick}
      disabled={disabled}
      className="flex w-full items-center gap-2 px-3 py-1.5 text-sm text-zinc-300 hover:bg-zinc-800 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
    >
      <span className="text-zinc-400">{icon}</span>
      <span className="flex-1 text-left">{label}</span>
      {shortcut && <span className="text-[10px] text-zinc-400">{shortcut}</span>}
    </button>
  );
});
