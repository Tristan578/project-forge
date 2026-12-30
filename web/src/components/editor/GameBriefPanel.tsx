'use client';

/**
 * The plan of a game, written by hand (idea.FR-1.OP-01, #10177). Everything here works without
 * the assistant and on every plan. Each change goes through the brief store, so the assistant
 * makes the same ones, and Undo here does not touch what was done in the scene.
 */
import { useEffect, useRef, useState } from 'react';
import { ClipboardList, Hammer, Redo2, Trash2, Undo2 } from 'lucide-react';
import { Button, InlineAlert } from '@spawnforge/ui';
import { EmptyState } from '@/components/ui/EmptyState';
import { useConfirmDialog } from '@/hooks/useConfirmDialog';
import type { GameBrief } from '@/lib/game-creation/briefSchema';
import { useBriefStore } from '@/lib/game-creation/briefStore';
import { useEditorStore } from '@/stores/editorStore';
import { isOrchestratorRunLive } from '@/stores/slices/orchestratorSlice';
import { useUserStore } from '@/stores/userStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import { AssetsSection } from './brief/AssetsSection';
import { Fold, inWords, SelectField, TextField, TextList } from './brief/BriefFields';
import { DecisionsSection } from './brief/DecisionsSection';
import { BriefViewContext, useBriefView, useBriefViewState, wordsFor, type BriefView } from './brief/briefView';
import { EstimateSection } from './brief/EstimateSection';
import { IdeaForm } from './brief/IdeaForm';
import { LimitsSection } from './brief/LimitsSection';
import { ScenesSection } from './brief/ScenesSection';
import { SystemsSection } from './brief/SystemsSection';
import { CompletionModePicker } from './CompletionModeSection';

const DIMENSIONS = [{ value: '3d', label: '3D' }, { value: '2d', label: '2D' }];
type Feel = GameBrief['feelDirective'];
const choices = (values: readonly string[]) => values.map((value) => ({ value, label: inWords(value) }));
const PACES = choices(['slow', 'medium', 'fast'] satisfies Array<Feel['pacing']>);
const WEIGHTS = choices(['floaty', 'light', 'medium', 'heavy', 'weighty'] satisfies Array<Feel['weight']>);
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
  const { setFields, setFeel, setConstraint } = useBriefStore.getState();
  const { idOf } = useBriefView();
  const { feelDirective: feel, constraints } = brief;
  const decisions = brief.openDecisions ?? [];
  const setReference = (index: number, _expected: string | undefined, next: string | undefined) =>
    setFeel({ referenceGames: feel.referenceGames.toSpliced(index, 1, ...(next === undefined ? [] : [next])) });
  return (
    <div className="divide-y divide-[var(--sf-border)] border-y border-[var(--sf-border)]">
      {decisions.length > 0 && (
        <Fold title={`Open questions (${decisions.length})`} path={['openDecisions']} id="openDecisions"><DecisionsSection decisions={decisions} /></Fold>
      )}
      <Fold title="Overview" path={['overview']} id="overview">
        <TextField label="Title" path={['title']} value={brief.title} save={(title) => setFields({ title })} />
        <TextField label="What the game is about" path={['description']} value={brief.description} multiline save={(description) => setFields({ description })} />
        <SelectField
          label="2D or 3D" path={['projectType']} value={brief.projectType} options={DIMENSIONS}
          save={(projectType) => setFields({ projectType: projectType as GameBrief['projectType'] })}
        />
        <TextField label="How it looks" path={['styleDirective']} value={brief.styleDirective} save={(styleDirective) => setFields({ styleDirective })} />
      </Fold>
      <Fold title={`Systems (${brief.systems.length})`} path={['systems']} id="systems"><SystemsSection systems={brief.systems} /></Fold>
      <Fold title={`Scenes (${brief.scenes.length})`} path={['scenes']} id="scenes"><ScenesSection brief={brief} /></Fold>
      <Fold title={`Assets (${brief.assetManifest.length})`} path={['assetManifest']} id="assetManifest"><AssetsSection brief={brief} /></Fold>
      <Fold title="How it ends" path={['completionMode']} id="completionMode">
        <CompletionModePicker
          mode={brief.completionMode} labelledBy={idOf(['completionMode'])}
          onChoose={(completionMode) => setFields({ completionMode })}
        />
      </Fold>
      <Fold title="How it feels" path={['feelDirective']} id="feelDirective">
        <TextField label="Mood" path={['feelDirective', 'mood']} value={feel.mood} save={(mood) => setFeel({ mood })} />
        <SelectField label="Pace" path={['feelDirective', 'pacing']} value={feel.pacing} options={PACES} save={(pacing) => setFeel({ pacing: pacing as Feel['pacing'] })} />
        <SelectField label="Weight of movement" path={['feelDirective', 'weight']} value={feel.weight} options={WEIGHTS} save={(weight) => setFeel({ weight: weight as Feel['weight'] })} />
        <TextField label="The game in one line" path={['feelDirective', 'oneLiner']} value={feel.oneLiner} save={(oneLiner) => setFeel({ oneLiner })} />
        <TextList noun="similar game" path={['feelDirective', 'referenceGames']} lines={feel.referenceGames} change={setReference} />
      </Fold>
      <Fold title={`Constraints (${constraints.length})`} path={['constraints']} id="constraints">
        <p className="text-xs text-[var(--sf-text-secondary)]">What the game must have, or must not have.</p>
        <TextList noun="constraint" path={['constraints']} lines={constraints} change={setConstraint} />
      </Fold>
      <Fold title="Limits" path={['budgets']} id="budgets"><LimitsSection budgets={brief.budgets} /></Fold>
      <Fold title="Write it with AI" path={['idea']} id="idea"><IdeaForm /></Fold>
    </div>
  );
}

/** From the brief to a plan with its cost, which the creator starts, or not, in the Game Creator. */
function BuildButton({ brief, view: { goTo, say } }: { brief: GameBrief; view: BriefView }) {
  const startFromBrief = useEditorStore((s) => s.startFromBrief);
  const isBuilding = useEditorStore((s) => isOrchestratorRunLive(s.orchestratorStatus));
  const build = async () => {
    const [first] = await startFromBrief(brief);
    if (first) {
      say('The brief has things to settle before it can be built.');
      goTo(first.path);
      return;
    }
    const { api, openPanel } = useWorkspaceStore.getState();
    openPanel('orchestrator');
    say(api ? 'Look at the plan and its cost in the Game Creator panel.' : 'Look at the plan and its cost with "Make me a game" in the toolbar.');
  };
  return (
    <div className="max-h-1/2 space-y-2 overflow-y-auto border-t border-[var(--sf-border)] p-3">
      <EstimateSection brief={brief} />
      <Button type="button" className="w-full gap-2" disabled={isBuilding} onClick={() => void build()}>
        <Hammer size={14} aria-hidden="true" /> {isBuilding ? 'A game is being built' : 'Build game'}
      </Button>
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
  const tier = useUserStore((s) => (s.profileLoaded ? s.tier : null));
  // How many assets a build takes is up to the plan of the account, which can arrive after the brief.
  useEffect(() => useBriefStore.getState().recheck(), [tier]);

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
            <>
              <EmptyState
                icon={ClipboardList} title="Plan your game first" action={{ label: 'Create brief', onClick: handleCreate }}
                description="A brief says what your game is about: its systems, its scenes and what is in them. You can write all of it by hand."
              />
              <h3 className="pt-2 text-sm font-semibold">Or start from an idea</h3>
              <IdeaForm />
            </>
          )}
          {brief === null && unreadable !== null && (
            <InlineAlert variant="error" className="space-y-2">
              <p>The brief of this project could not be read. It may be from a newer version of SpawnForge. It is kept as it is, and saved with the project.</p>
              <Button type="button" variant="outline" size="sm" onClick={() => void handleStartOver()}>Start a new brief instead</Button>
            </InlineAlert>
          )}
        </div>
        {brief !== null && <BuildButton brief={brief} view={view} />}
        <ConfirmDialogPortal />
      </div>
    </BriefViewContext>
  );
}
