'use client';

/**
 * Manual completion-mode picker (idea.FR-1.OP-04, #9998).
 *
 * Writes through `setCompletionMode`, the same store action the AI's
 * `set_completion_mode` tool calls, so both surfaces share one validator and
 * one error text. The Undo/Redo buttons drive that action's own history: the
 * engine's Ctrl+Z stack only holds what the engine owns, and this value is
 * frontend-only.
 *
 * Native radio inputs sharing one `name` give arrow-key navigation and a
 * checked state for free; the `radiogroup` is named by the section heading and
 * each option's consequence is wired as its accessible description.
 */

import { useCallback, useId, useState } from 'react';
import { Redo2, Undo2 } from 'lucide-react';
import { Button, Radio } from '@spawnforge/ui';
import { useEditorStore } from '@/stores/editorStore';
import {
  COMPLETION_MODES,
  COMPLETION_MODE_INFO,
  DEFAULT_COMPLETION_MODE,
  type CompletionMode,
} from '@/lib/playMode/completionMode';

/**
 * The library Button's `sm` size already holds a 44px minimum HEIGHT below the
 * `sm` breakpoint; an icon-only button also needs the WIDTH, which the library
 * leaves to the caller. Same shape as SceneBrowser's checkpoint icon buttons.
 */
const ICON_BUTTON_TARGET = 'min-w-[44px] px-2 sm:min-w-8';

interface CompletionModePickerProps {
  /** Without one, the default is shown. Choosing it then still counts. */
  mode: CompletionMode | undefined;
  onChoose: (mode: CompletionMode) => void;
  /** Its heading. */
  labelledBy: string;
}

/** The modes and what each one means, for the scene here and for the game brief (#10178). */
export function CompletionModePicker({ mode: chosen, onChoose, labelledBy }: CompletionModePickerProps) {
  const idBase = useId();
  const effective: CompletionMode = chosen ?? DEFAULT_COMPLETION_MODE;
  return (
    <div role="radiogroup" aria-labelledby={labelledBy} className="space-y-1">
      {COMPLETION_MODES.map((mode) => {
        const info = COMPLETION_MODE_INFO[mode];
        return (
          <Radio
            key={mode}
            id={`${idBase}-${mode}`}
            label={info.label}
            description={info.description}
            name={idBase + '-completion-mode'}
            value={mode}
            checked={effective === mode}
            onChange={() => onChoose(mode)}
            // Choosing the already checked legacy default must persist Win too.
            onClick={() => {
              if (chosen === undefined && mode === effective) onChoose(mode);
            }}
          />
        );
      })}
    </div>
  );
}

/**
 * Scene-level completion-mode radio group with undo/redo and a status line.
 * @returns The picker section for the Scene Settings panel.
 */
export function CompletionModeSection() {
  const completionMode = useEditorStore((s) => s.sceneGraph.completionMode);
  const canUndo = useEditorStore((s) => s.completionModeHistory.past.length > 0);
  const canRedo = useEditorStore((s) => s.completionModeHistory.future.length > 0);
  const setCompletionMode = useEditorStore((s) => s.setCompletionMode);
  const undoCompletionMode = useEditorStore((s) => s.undoCompletionMode);
  const redoCompletionMode = useEditorStore((s) => s.redoCompletionMode);
  const history = useEditorStore((s) => s.completionModeHistory);
  const [announcement, setAnnouncement] = useState<{ history: typeof history; message: string } | null>(null);
  // External edits and scene replacement invalidate the previous local message.
  const status = announcement?.history === history ? announcement.message : '';
  const announce = useCallback((message: string) => {
    setAnnouncement({ history: useEditorStore.getState().completionModeHistory, message });
  }, []);
  // Scoped ids: the panel can be mounted more than once in a dock layout.
  const idBase = useId();
  const headingId = `${idBase}-heading`;

  const handleChoose = useCallback(
    (mode: CompletionMode) => {
      const result = setCompletionMode(mode);
      // The radios only offer valid modes, but the action is the authority:
      // show its words rather than assuming it agreed.
      announce(result.ok ? `Completion mode set to ${COMPLETION_MODE_INFO[result.mode].label}.` : result.error);
    },
    [setCompletionMode, announce],
  );

  const announceStep = useCallback((verb: 'undone' | 'redone') => {
    const now = useEditorStore.getState().sceneGraph.completionMode ?? DEFAULT_COMPLETION_MODE;
    announce(`Completion mode change ${verb}. Now ${COMPLETION_MODE_INFO[now].label}.`);
  }, [announce]);

  const handleUndo = useCallback(() => {
    if (undoCompletionMode()) announceStep('undone');
  }, [undoCompletionMode, announceStep]);

  const handleRedo = useCallback(() => {
    if (redoCompletionMode()) announceStep('redone');
  }, [redoCompletionMode, announceStep]);

  return (
    <div className="min-w-0 rounded bg-[var(--sf-bg-surface)] p-2">
      <div className="mb-2 flex items-center justify-between">
        <h3 id={headingId} className="text-xs font-semibold uppercase tracking-wide text-[var(--sf-text-secondary)]">
          Completion mode
        </h3>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            onClick={handleUndo}
            disabled={!canUndo}
            aria-label="Undo completion mode change"
            title="Undo completion mode change"
            size="sm"
            variant="ghost"
            className={ICON_BUTTON_TARGET}
          >
            <Undo2 size={12} aria-hidden="true" />
          </Button>
          <Button
            type="button"
            onClick={handleRedo}
            disabled={!canRedo}
            aria-label="Redo completion mode change"
            title="Redo completion mode change"
            size="sm"
            variant="ghost"
            className={ICON_BUTTON_TARGET}
          >
            <Redo2 size={12} aria-hidden="true" />
          </Button>
        </div>
      </div>

      <CompletionModePicker mode={completionMode} onChoose={handleChoose} labelledBy={headingId} />

      {completionMode === undefined && (
        <p className="mt-1 text-[10px] text-[var(--sf-text-secondary)]">
          Win is the default and is not saved with this scene yet. Choose a mode to include it when this scene is saved.
        </p>
      )}

      <p role="status" aria-live="polite" className="mt-1 min-h-[1em] text-[10px] text-[var(--sf-text-secondary)]">
        {status}
      </p>
    </div>
  );
}
