import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@/test/utils/componentTestUtils';
import { ToolCallCard } from '../ToolCallCard';
import { saveWork } from '@/lib/projects/unsavedWork';
import { useEditorStore } from '@/stores/editorStore';
import { usePublishStore } from '@/stores/publishStore';
import { TOOL_CALL_STATUSES, type ToolCallStatus, type ToolCallStatusName } from '@/stores/chatStore';

vi.mock('lucide-react', () => ({
  Check: (props: Record<string, unknown>) => <span data-testid="check-icon" {...props} />,
  X: (props: Record<string, unknown>) => <span data-testid="x-icon" {...props} />,
  Loader2: (props: Record<string, unknown>) => <span data-testid="loader-icon" {...props} />,
  ChevronDown: (props: Record<string, unknown>) => <span data-testid="chevron-down" {...props} />,
  ChevronRight: (props: Record<string, unknown>) => <span data-testid="chevron-right" {...props} />,
  Undo2: (props: Record<string, unknown>) => <span data-testid="undo-icon" {...props} />,
  RotateCcw: (props: Record<string, unknown>) => <span data-testid="rotate-ccw" {...props} />,
  Eye: (props: Record<string, unknown>) => <span data-testid="eye-icon" {...props} />,
  XCircle: (props: Record<string, unknown>) => <span data-testid="x-circle-icon" {...props} />,
  ShieldAlert: (props: Record<string, unknown>) => <span data-testid="shield-alert-icon" {...props} />,
  Ban: (props: Record<string, unknown>) => <span data-testid="ban-icon" {...props} />,
}));

vi.mock('@/lib/projects/unsavedWork', () => ({
  hasUnsavedMark: (_scope: string, { sceneModified }: { sceneModified?: boolean }) => sceneModified === true,
  saveWork: vi.fn(async () => true),
}));
const missingFromGame = vi.hoisted(() => vi.fn(async (_sceneId?: string): Promise<Array<{ part: string; text: string }> | null> => []));
vi.mock('@/lib/publishing/gameContents', () => ({ missingFromGame, MISSING_IN_ANY_GAME: 'Some things are missing.' }));

const sceneNodes: Record<string, { entityId: string; name: string }> = {
  'e-1': { entityId: 'e-1', name: 'Player' },
};

vi.mock('@/stores/editorStore', () => ({
  useEditorStore: vi.fn((selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      undo: vi.fn(),
      sceneGraph: { nodes: sceneNodes, rootIds: ['e-1'] },
    })
  ),
}));

describe('ToolCallCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('renders a successful tool call with label', () => {
    render(
      <ToolCallCard
        toolCall={{
          id: 'tc-1',
          name: 'spawn_entity',
          input: { entityType: 'cube', name: 'MyCube' },
          status: 'success',
          undoable: true,
        }}
      />
    );
    expect(screen.getByText('Spawn Entity')).toBeDefined();
    expect(screen.getByText('cube "MyCube"')).toBeDefined();
  });

  it('renders a pending tool call with loading indicator', () => {
    render(
      <ToolCallCard
        toolCall={{
          id: 'tc-2',
          name: 'update_transform',
          input: { position: [1, 2, 3] },
          status: 'pending',
          undoable: false,
        }}
      />
    );
    expect(screen.getByText('Transform')).toBeDefined();
    expect(screen.getByTestId('loader-icon')).toBeDefined();
  });

  it('shows approve/reject buttons for preview status', () => {
    const mockApprove = vi.fn();
    const mockReject = vi.fn();
    render(
      <ToolCallCard
        toolCall={{
          id: 'tc-3',
          name: 'despawn_entity',
          input: { entityId: 'e-1' },
          status: 'preview',
          undoable: false,
        }}
        onApprove={mockApprove}
        onReject={mockReject}
      />
    );
    expect(screen.getByText('Approve')).toBeDefined();
    expect(screen.getByText('Reject')).toBeDefined();

    fireEvent.click(screen.getByText('Approve'));
    expect(mockApprove).toHaveBeenCalledWith('tc-3');
  });

  // ---------------------------------------------------------------------------
  // PF-1148: the chat turn that caused an adjustment says so, without expanding.
  // ---------------------------------------------------------------------------
  describe('adjusted values', () => {
    const clamp = {
      component: 'movingPlatform', field: 'speed', requested: 99999, applied: 1000, reason: 'clamped',
    };
    const cut = {
      component: 'movingPlatform', field: 'waypoints', requested: 300, applied: 64, reason: 'truncated', unit: 'points',
      appliedPoints: Array.from({ length: 64 }, (_, i) => [i, 0, 0]),
    };
    const card = (result: unknown, status: ToolCallStatus['status'] = 'success') => render(
      <ToolCallCard
        toolCall={{
          id: 'tc-adj',
          name: 'add_game_component',
          input: { entityId: 'e-1', componentType: 'moving_platform' },
          status,
          undoable: false,
          result,
        }}
      />,
    );

    it('lists each adjustment in the author’s terms, visible without expanding', () => {
      card({ message: 'Added moving_platform', corrections: [clamp, cut] });
      const note = screen.getByRole('status', { name: 'Adjusted to fit the engine’s limits' });
      const items = Array.from(note.querySelectorAll('li')).map((li) => li.textContent);
      expect(items).toEqual([
        'Moving Platform speed: you asked for 99999, it was capped at 1000.',
        'Moving Platform waypoints: you gave 300 points; only the first 64 points were kept, the most the engine supports.',
      ]);
    });

    it('names the entity for a record a multi-entity tool tagged', () => {
      card({ summary: 'Created 1 entities.', corrections: [{ ...clamp, entityId: 'e-1' }, { ...cut, entityId: 'e-9' }] });
      const note = screen.getByRole('status', { name: 'Adjusted to fit the engine’s limits' });
      expect(Array.from(note.querySelectorAll('li')).map((li) => li.textContent)).toEqual([
        // `e-1` is "Player" in the scene graph; `e-9` is unknown, so its id stands in.
        '"Player" Moving Platform speed: you asked for 99999, it was capped at 1000.',
        '"e-9" Moving Platform waypoints: you gave 300 points; only the first 64 points were kept, the most the engine supports.',
      ]);
    });

    it('shows no note when nothing was adjusted', () => {
      card({ message: 'Added moving_platform', corrections: [] });
      expect(screen.queryByRole('status')).toBeNull();
      // The card itself did render, so the absence above is not a blank render.
      expect(screen.getByText('Add Game Component')).toBeDefined();
    });

    it('shows no note for a result that carries no corrections at all', () => {
      card('Added moving_platform');
      expect(screen.queryByRole('status')).toBeNull();
    });

    it('renders only well-formed records, never a note built from junk', () => {
      card({ corrections: [{ component: 'movingPlatform', field: 'speed', reason: 'guessed' }, 'x', null] });
      expect(screen.queryByRole('status')).toBeNull();
    });

    it('drops the note once the call is undone — the adjusted value is gone', () => {
      card({ message: 'Added moving_platform', corrections: [clamp] }, 'undone');
      expect(screen.queryByRole('status')).toBeNull();
    });

    // Board round 3: only `success` shows the note. Every other status either
    // applied nothing (`error`, and a call still pending, previewed, rejected,
    // blocked or denied) or no longer stands (`undone`), so a note on it would
    // claim an adjustment the scene does not hold. Each status is rendered with
    // a result that DOES carry a well-formed correction, so only the status can
    // be what keeps the note away — a condition loosened to `!== 'undone'` or
    // `!== 'error'` fails here by name.
    const NOT_APPLIED = [
      'error', 'pending', 'preview', 'rejected', 'undone', 'approval-required', 'denied',
    ] as const satisfies readonly Exclude<ToolCallStatus['status'], 'success'>[];

    it('covers every status except success', () => {
      // `satisfies` above rejects a status the union does not have; it cannot
      // notice one the union gains and this list misses. The `Record` can: a
      // missing key does not compile, so its keys are the whole union.
      const every: Record<ToolCallStatus['status'], true> = {
        pending: true, success: true, error: true, preview: true, rejected: true,
        undone: true, 'approval-required': true, denied: true,
      };
      expect([...NOT_APPLIED].sort()).toEqual(Object.keys(every).filter((s) => s !== 'success').sort());
    });

    it.each(NOT_APPLIED)('shows no note when the status is %s, even though the result carries corrections', (status) => {
      card({ message: 'Added moving_platform', corrections: [clamp] }, status);
      expect(screen.queryByRole('status', { name: 'Adjusted to fit the engine’s limits' })).toBeNull();
      expect(screen.queryByText('Moving Platform speed: you asked for 99999, it was capped at 1000.')).toBeNull();
      // Non-vacuous: the card itself rendered, for this status.
      expect(screen.getByText('Add Game Component')).toBeDefined();
    });

    it('shows the same result’s note on a success call', () => {
      // The control for the case above: the identical result, only the status
      // differs, and here the note is there.
      card({ message: 'Added moving_platform', corrections: [clamp] }, 'success');
      const note = screen.getByRole('status', { name: 'Adjusted to fit the engine’s limits' });
      expect(Array.from(note.querySelectorAll('li')).map((li) => li.textContent))
        .toEqual(['Moving Platform speed: you asked for 99999, it was capped at 1000.']);
    });

    it('says how many entries of a refused route could be used', () => {
      // Read back from an untrusted result, so this also proves the `usable`
      // count survives `readCorrections`.
      card({
        message: 'Added moving_platform',
        corrections: [{
          component: 'movingPlatform', field: 'waypoints', requested: 2, applied: 2, reason: 'invalid-replaced',
          unit: 'points', appliedPoints: [[0, 0, 0], [0, 3, 0]], usable: 1,
        }],
      });
      const note = screen.getByRole('status', { name: 'Adjusted to fit the engine’s limits' });
      expect(Array.from(note.querySelectorAll('li')).map((li) => li.textContent)).toEqual([
        'Moving Platform waypoints: you gave 2 points, but only 1 could be used, and a route needs at least 2, '
          + 'so the default route (2 points) was used instead.',
      ]);
    });
  });

  it('expands to show input JSON when header button is clicked', () => {
    render(
      <ToolCallCard
        toolCall={{
          id: 'tc-4',
          name: 'rename_entity',
          input: { entityId: 'e-1', name: 'NewName' },
          status: 'success',
          undoable: false,
        }}
      />
    );
    // Click the main button (which contains the label text)
    const headerButton = screen.getByText('Rename').closest('button')!;
    fireEvent.click(headerButton);
    // JSON pre block should be visible after expanding — find the <pre> element
    const preElement = screen.getByText(/entityId/);
    expect(preElement.tagName).toBe('PRE');
  });

  // ---------------------------------------------------------------------------
  // Server-side approval gate (PF-8860)
  // ---------------------------------------------------------------------------
  describe('server approval gate', () => {
    const gated = {
      id: 'tc-gate',
      name: 'delete_entities',
      input: { entityIds: ['e-1'] },
      status: 'approval-required' as const,
      undoable: true,
      approvalId: 'ap-1',
    };

    it('says what will happen in the user’s words, not raw JSON', () => {
      // Approving what you cannot read is not approval. The id `e-1` means
      // nothing to a user — the editor only ever shows them "Player".
      render(<ToolCallCard toolCall={gated} onApprove={vi.fn()} onReject={vi.fn()} />);

      const summary = screen.getByTestId('approval-action');
      expect(summary.textContent).toContain('"Player"');
      expect(summary.textContent).toContain('Delete');
      expect(summary.textContent).not.toContain('entityIds');
    });

    it('shows the code of a library script, which the arguments only name by id', () => {
      const attach = (libraryScript: { name: string; source: string } | null) =>
        ({ ...gated, name: 'attach_script_to_entity', input: { scriptId: 'script_1', entityId: 'e-1' }, approvalPin: { libraryScript } });
      const { rerender } = render(<ToolCallCard toolCall={attach({ name: 'Door opener', source: 'let n = 0;\nforge.log("opened")' })} />);
      expect(screen.getByTestId('approval-script').textContent).toContain('Door opener');
      expect(screen.getByTestId('approval-script').textContent).toContain('forge.log("opened")');
      expect(screen.getByTestId('approval-script').textContent).toContain('2 lines');

      rerender(<ToolCallCard toolCall={attach(null)} />);
      expect(screen.getByTestId('approval-script').textContent).toContain('not in your library');
      // Code in the arguments is shown as it is written too, and the object is the one it was asked for.
      rerender(<ToolCallCard toolCall={{ ...gated, name: 'create_script', input: { source: 'a();\nb();' }, approvalPin: { entityId: 'e-1' } }} />);
      expect(screen.getByTestId('approval-script').querySelector('pre')!.textContent).toBe('a();\nb();');
      expect(screen.getByTestId('approval-action').textContent).toContain('"Player"');
      rerender(<ToolCallCard toolCall={{ ...gated, name: 'create_script', input: {}, approvalPin: { entityId: null } }} />);
      expect(screen.getByTestId('approval-script').textContent).toContain('No object is selected');
      rerender(<ToolCallCard toolCall={gated} />);
      expect(screen.queryByTestId('approval-script')).toBeNull();
    });

    it('falls back to the id when the scene graph does not know the entity', () => {
      render(
        <ToolCallCard
          toolCall={{ ...gated, input: { entityIds: ['0f3a9c21b4d85e17'] } }}
          onApprove={vi.fn()}
          onReject={vi.fn()}
        />
      );
      // An unresolvable id is information, not something to paper over.
      expect(screen.getByTestId('approval-action').textContent).toContain('0f3a9c21\u2026');
    });

    it('is visually distinct from the routine client-side preview card', () => {
      // The two cards can sit side by side in one turn. When the server-gate
      // card and the ordinary preview card look alike, the gate reads as
      // routine — so the difference is carried by three cues, not colour
      // alone: a testid-bearing container, a heavier border, and a header band.
      const { container: gateEl } = render(
        <ToolCallCard toolCall={gated} onApprove={vi.fn()} onReject={vi.fn()} />
      );
      const gate = gateEl.querySelector('[data-testid="server-approval-gate"]')!;
      expect(gate).not.toBeNull();
      expect(gate.className).toContain('border-2');
      expect(gate.className).toContain('rose');
      expect(screen.getByText(/needs your approval/i)).toBeDefined();

      cleanup();

      // A preview card carries no approvalId at all (the field is exact).
      const { approvalId: _approvalId, ...ungated } = gated;
      const { container: previewEl } = render(
        <ToolCallCard
          toolCall={{ ...ungated, status: 'preview' }}
          onApprove={vi.fn()}
          onReject={vi.fn()}
        />
      );
      expect(previewEl.querySelector('[data-testid="server-approval-gate"]')).toBeNull();
      expect(screen.queryByText(/needs your approval/i)).toBeNull();
    });

    it('gives Approve and Deny a 44px touch target', () => {
      // WCAG 2.5.5 / the platform 44px minimum. The consequence of missing it
      // here is not a mis-tap on a nav link — it is a mis-tap on "delete
      // everything in this scene".
      render(<ToolCallCard toolCall={gated} onApprove={vi.fn()} onReject={vi.fn()} />);

      for (const label of ['Approve', 'Deny']) {
        const button = screen.getByText(label).closest('button')!;
        expect(button.className, `${label} is under the 44px minimum`).toContain('min-h-11');
        expect(button.className).toContain('min-w-[88px]');
      }
    });

    it('routes Approve and Deny to the GATE callbacks, never the local preview ones', () => {
      // The two pairs are deliberately separate props: onApprove/onReject
      // resolve a client-side preview locally and the server hears nothing,
      // which for a gated call would leave the SDK waiting forever on an
      // approval that was answered only in the browser.
      const onApproveGated = vi.fn();
      const onDenyGated = vi.fn();
      const onApprove = vi.fn();
      const onReject = vi.fn();
      render(
        <ToolCallCard
          toolCall={gated}
          onApproveGated={onApproveGated}
          onDenyGated={onDenyGated}
          onApprove={onApprove}
          onReject={onReject}
        />
      );

      fireEvent.click(screen.getByText('Deny'));
      expect(onDenyGated).toHaveBeenCalledWith('tc-gate');
      expect(onApproveGated).not.toHaveBeenCalled();

      fireEvent.click(screen.getByText('Approve'));
      expect(onApproveGated).toHaveBeenCalledWith('tc-gate');

      expect(onApprove).not.toHaveBeenCalled();
      expect(onReject).not.toHaveBeenCalled();
    });
  });

  // ---- PF-950 / #8931: one rendering contract per lifecycle state ---------
  // Typed as Record<ToolCallStatusName, …>, so a state added to
  // TOOL_CALL_STATUSES without a row here is a type error, and the loop below
  // runs every row against the real component.
  describe('renders every tool-invocation state distinctly', () => {
    const expectations: Record<
      ToolCallStatusName,
      { icon: string; badge?: string; struck: boolean; gate?: boolean; undo?: boolean }
    > = {
      pending: { icon: 'loader-icon', struck: false },
      success: { icon: 'check-icon', struck: false, undo: true },
      error: { icon: 'x-icon', struck: false },
      preview: { icon: 'eye-icon', badge: 'Preview', struck: false },
      rejected: { icon: 'x-circle-icon', badge: 'Rejected', struck: true },
      undone: { icon: 'rotate-ccw', badge: 'Undone', struck: true },
      'approval-required': { icon: 'shield-alert-icon', struck: false, gate: true },
      denied: { icon: 'ban-icon', badge: 'Denied', struck: true },
    };

    it('lists an expectation for every state and nothing else', () => {
      expect(Object.keys(expectations).sort()).toEqual([...TOOL_CALL_STATUSES].sort());
    });

    it.each(TOOL_CALL_STATUSES)('%s', (status) => {
      const want = expectations[status];
      const toolCall: ToolCallStatus = {
        id: `tc-${status}`,
        name: 'rename_entity',
        input: { entityId: 'e-1', name: 'Renamed' },
        status,
        undoable: true,
        ...(status === 'error' ? { error: 'boom' } : {}),
        ...(status === 'approval-required' ? { approvalId: 'ap-1' } : {}),
      };
      render(<ToolCallCard toolCall={toolCall} />);

      // The header row carries exactly this state's status icon and no other
      // state's. (Approve/Deny action rows below the header carry their own
      // check/x icons, and the approval band repeats the shield, so the
      // assertion is scoped to the header, not the whole card.)
      const label = screen.getByText('Rename');
      const header = within(label.closest('button') as HTMLElement);
      expect(header.getByTestId(want.icon)).toBeDefined();
      for (const other of Object.values(expectations)) {
        if (other.icon !== want.icon) expect(header.queryByTestId(other.icon)).toBeNull();
      }
      // The badge text, and only this state's badge.
      for (const badge of ['Preview', 'Rejected', 'Undone', 'Denied']) {
        if (want.badge === badge) expect(screen.getByText(badge)).toBeDefined();
        else expect(screen.queryByText(badge)).toBeNull();
      }
      // Struck-through label for the three "did not happen" states.
      expect(label.className.includes('line-through')).toBe(want.struck);
      // The server gate band exists for approval-required alone.
      if (want.gate) expect(screen.getByTestId('server-approval-gate')).toBeDefined();
      else expect(screen.queryByTestId('server-approval-gate')).toBeNull();
      // Undo is offered only for a successful, undoable call, and it is a
      // sibling of the header button, never nested inside it: a <button> in a
      // <button> is invalid HTML that browsers repair by hoisting, so the
      // tree assistive tech sees is not the one React declared (#8931 board).
      if (want.undo) {
        const undoButton = screen.getByLabelText('Undo this action');
        expect(undoButton.closest('button')).toBe(undoButton);
        expect(undoButton.parentElement?.closest('button')).toBeNull();
      } else {
        expect(screen.queryByLabelText('Undo this action')).toBeNull();
      }
      expect(document.querySelectorAll('button button')).toHaveLength(0);
      cleanup();
    });
  });
});

describe('a tool that replaces unsaved work', () => {
  const card = (name: string, input = {}) => render(<ToolCallCard toolCall={{ id: 'tc-r', name, input, status: 'approval-required', undoable: false, approvalId: 'a' }} />);
  const setEditor = (state: Record<string, unknown>) => vi.mocked(useEditorStore).mockImplementation(((selector: (s: Record<string, unknown>) => unknown) =>
    selector({ undo: vi.fn(), sceneGraph: { nodes: sceneNodes, rootIds: ['e-1'] }, engineMode: 'edit', projectId: 'p', ...state })) as never);
  afterEach(() => { cleanup(); setEditor({}); });

  it.each([
    ['new_scene', {}, 'scene'], ['load_scene', {}, 'scene'], ['load_template', {}, 'scene'],
    ['create_scene_from_description', { clearExisting: true }, 'scene'], ['restore_checkpoint', {}, 'project'],
  ])('offers to save before %s is approved', async (name, input, scope) => {
    setEditor({ sceneModified: true });
    card(name, input);
    expect(screen.getByTestId('approval-unsaved').textContent).toContain('you are asked about them');
    fireEvent.click(screen.getByRole('button', { name: 'Save now' }));
    expect(screen.getByRole('button', { name: 'Saving...' })).toHaveProperty('disabled', true);
    expect(saveWork).toHaveBeenLastCalledWith(scope);
    await screen.findByRole('button', { name: 'Save now' });
  });

  it.each([
    ['everything is saved', {}, 'new_scene'],
    ['the tool replaces nothing', { sceneModified: true }, 'create_scene_from_description'],
  ])('says nothing when %s', (_what, state, name) => {
    setEditor(state);
    card(name);
    expect(screen.queryByTestId('approval-unsaved')).toBeNull();
  });

  it('offers no save while the game runs', () => {
    setEditor({ sceneModified: true, engineMode: 'play' });
    card('new_scene');
    expect(screen.getByTestId('approval-unsaved').querySelector('button')).toBeNull();
  });
});

describe('the question whether to publish', () => {
  const toolCall = {
    id: 'tc-p', name: 'publish_game', input: { title: 'Maze', slug: ' maze ' }, status: 'approval-required' as const, undoable: false, approvalId: 'a',
    approvalPin: { game: { projectId: 'p', projectName: 'My project', startScene: null } },
  };
  const approve = () => screen.getByRole('button', { name: /^Approve/ });
  const live = [{ projectId: 'p', slug: 'maze', status: 'published' }, { projectId: 'other', slug: 'maze', status: 'published' }];
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); usePublishStore.setState({ publications: [] }); });

  it('cannot be approved until it is known whether people play a version now', async () => {
    let answer: (response: Response) => void = () => {};
    vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => { answer = resolve; }));
    const onApproveGated = vi.fn();
    render(<ToolCallCard toolCall={toolCall} onApproveGated={onApproveGated} />);
    expect(screen.getByTestId('approval-action').textContent).toContain('Checking whether');
    expect(approve()).toHaveProperty('disabled', true);
    // It can always be refused.
    expect(screen.getByRole('button', { name: /^Deny/ })).toHaveProperty('disabled', false);
    answer(new Response('{}', { status: 500 }));
    const again = await screen.findByRole('button', { name: 'Check again' });
    expect(screen.getByTestId('approval-action').textContent).toContain('It is not known whether');
    expect(approve()).toHaveProperty('disabled', true);
    fireEvent.click(again);
    answer(new Response(JSON.stringify({ publications: live })));
    await vi.waitFor(() => expect(approve()).toHaveProperty('disabled', false));
    expect(screen.getByTestId('approval-action').textContent).toBe(
      'Save the project "My project" and publish the game publicly as "Maze", at the link ending in "maze". This replaces the version that people play now',
    );
    fireEvent.click(approve());
    expect(onApproveGated).toHaveBeenCalledExactlyOnceWith('tc-p');
  });

  it.each([
    [[{ part: 'sound', text: 'Sound does not play.' }], 'Sound does not play.'],
    [null, 'Some things are missing.'],
  ])('says what the game will lack, and cannot be approved before that is known', async (parts, text) => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ publications: live })));
    let answer: (missing: typeof parts) => void = () => {};
    missingFromGame.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    render(<ToolCallCard toolCall={{ ...toolCall, approvalPin: { game: { ...toolCall.approvalPin.game, startScene: { id: 's1', name: 'One' } } } }} />);
    await vi.waitFor(() => expect(screen.getByTestId('approval-action').textContent).toContain('This replaces the version'));
    expect(missingFromGame).toHaveBeenLastCalledWith('s1');
    expect(approve()).toHaveProperty('disabled', true);
    answer(parts);
    expect((await screen.findByTestId('approval-missing')).textContent).toContain(text);
    expect(approve()).toHaveProperty('disabled', false);
  });

  it('is about the project that was open when it was asked', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ publications: live.slice(1) })));
    render(<ToolCallCard toolCall={toolCall} />);
    await vi.waitFor(() => expect(approve()).toHaveProperty('disabled', false));
    expect(screen.getByTestId('approval-action').textContent).not.toContain('replaces');
  });
});
