'use client';

/**
 * The plan of a game, written by hand (idea.FR-1.OP-01, #10177). Everything here works without
 * the assistant and on every plan. Each change goes through the brief store, so the assistant
 * makes the same ones, and Undo here does not touch what was done in the scene.
 */
import { useRef, useState } from 'react';
import { ClipboardList, Redo2, Trash2, Undo2 } from 'lucide-react';
import { Button, InlineAlert } from '@spawnforge/ui';
import { EmptyState } from '@/components/ui/EmptyState';
import { useConfirmDialog } from '@/hooks/useConfirmDialog';
import type { GameBrief } from '@/lib/game-creation/briefSchema';
import { useBriefStore } from '@/lib/game-creation/briefStore';
import { Fold, SelectField, TextField } from './brief/BriefFields';
import { BriefViewContext, useBriefViewState, wordsFor, type BriefView } from './brief/briefView';
import { ScenesSection } from './brief/ScenesSection';
import { SystemsSection } from './brief/SystemsSection';

const DIMENSIONS = [{ value: '3d', label: '3D' }, { value: '2d', label: '2D' }];
const ICON_BUTTON = 'min-w-11 px-2 sm:min-w-8';

function Issues({ goTo }: Pick<BriefView, 'goTo'>) {
  const issues = useBriefStore((s) => s.issues);
  if (issues.length === 0) return null;
  return (
    <div className="rounded-[var(--sf-radius-md)] border border-[var(--sf-warning)] px-3 py-2 text-xs">
      <p className="font-medium">{issues.length === 1 ? '1 thing to settle' : `${issues.length} things to settle`}</p>
      <ul className="mt-1 space-y-1">
        {issues.map((issue) => (
          <li key={`${issue.code} ${issue.path.join('.')}`}>
            <button
              type="button" onClick={() => goTo(issue.path)}
              className="min-h-11 rounded text-left underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sf-accent)] sm:min-h-0"
            >
              {wordsFor(issue)}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Sections({ brief }: { brief: GameBrief }) {
  const { setFields } = useBriefStore.getState();
  return (
    <div className="divide-y divide-[var(--sf-border)] border-y border-[var(--sf-border)]">
      <Fold title="Overview" path={['overview']} id="overview">
        <TextField label="Title" path={['title']} value={brief.title} save={(title) => setFields({ title })} />
        <TextField label="What the game is about" path={['description']} value={brief.description} multiline save={(description) => setFields({ description })} />
        <SelectField
          label="2D or 3D" path={['projectType']} value={brief.projectType} options={DIMENSIONS}
          save={(projectType) => setFields({ projectType: projectType as GameBrief['projectType'] })}
        />
      </Fold>
      <Fold title={`Systems (${brief.systems.length})`} path={['systems']} id="systems"><SystemsSection systems={brief.systems} /></Fold>
      <Fold title={`Scenes (${brief.scenes.length})`} path={['scenes']} id="scenes"><ScenesSection brief={brief} /></Fold>
    </div>
  );
}

export function GameBriefPanel() {
  const { brief, unreadable, past, future } = useBriefStore();
  const { undo, redo, createBrief, deleteBrief, discardUnreadable } = useBriefStore.getState();
  const { confirm, ConfirmDialogPortal } = useConfirmDialog();
  const [said, setSaid] = useState('');
  const view = useBriefViewState(setSaid);
  const heading = useRef<HTMLHeadingElement>(null);

  const handleDelete = async () => {
    if (!await confirm('Delete the game brief? Undo brings it back until you close the project.', 'Delete brief')) return;
    deleteBrief();
    setSaid('Deleted the brief. Undo brings it back.');
    // The button that was pressed is gone.
    heading.current?.focus();
  };
  const handleCreate = () => {
    createBrief();
    view.goTo(['title']);
  };
  const handleStartOver = async () => {
    if (!await confirm('The stored brief is replaced when you save the project next time, and cannot be brought back.', 'Start a new brief')) return;
    discardUnreadable();
    handleCreate();
  };

  return (
    <BriefViewContext value={view}>
      <div data-testid="game-brief-panel" className="flex h-full min-w-0 flex-col bg-[var(--sf-bg-surface)] text-[var(--sf-text)]">
        <div className="flex items-center gap-1 border-b border-[var(--sf-border)] px-3 py-2">
          <h2 ref={heading} tabIndex={-1} className="mr-auto text-sm font-semibold focus-visible:outline-none">Game brief</h2>
          <Button type="button" variant="ghost" size="sm" className={ICON_BUTTON} aria-label="Undo brief change" title="Undo brief change" disabled={past.length === 0} onClick={() => { undo(); setSaid('Undone.'); }}>
            <Undo2 size={14} aria-hidden="true" />
          </Button>
          <Button type="button" variant="ghost" size="sm" className={ICON_BUTTON} aria-label="Redo brief change" title="Redo brief change" disabled={future.length === 0} onClick={() => { redo(); setSaid('Done again.'); }}>
            <Redo2 size={14} aria-hidden="true" />
          </Button>
          {brief !== null && (
            <Button type="button" variant="ghost" size="sm" className={ICON_BUTTON} aria-label="Delete brief" title="Delete brief" onClick={() => void handleDelete()}>
              <Trash2 size={14} aria-hidden="true" />
            </Button>
          )}
        </div>
        <div className="flex-1 space-y-3 overflow-y-auto p-3">
          <p role="status" className="min-h-4 text-xs text-[var(--sf-text-secondary)]">{said}</p>
          {brief !== null && <Issues goTo={view.goTo} />}
          {brief !== null && <Sections brief={brief} />}
          {brief === null && unreadable === null && (
            <EmptyState
              icon={ClipboardList} title="Plan your game first" action={{ label: 'Create brief', onClick: handleCreate }}
              description="A brief says what your game is about: its systems, its scenes and what is in them. You can write all of it by hand."
            />
          )}
          {brief === null && unreadable !== null && (
            <InlineAlert variant="error" className="space-y-2">
              <p>The brief of this project could not be read. It may be from a newer version of SpawnForge. It is kept as it is, and saved with the project.</p>
              <Button type="button" variant="outline" size="sm" onClick={() => void handleStartOver()}>Start a new brief instead</Button>
            </InlineAlert>
          )}
        </div>
        <ConfirmDialogPortal />
      </div>
    </BriefViewContext>
  );
}
