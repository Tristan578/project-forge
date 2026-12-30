/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@/test/utils/componentTestUtils';
import { ModifyPanel } from '../ModifyPanel';

vi.mock('@/stores/editorStore', () => ({
  useEditorStore: vi.fn(),
  getCommandDispatcher: vi.fn(),
}));

vi.mock('@/lib/ai/sceneContext', () => ({
  buildSceneContext: vi.fn(() => ({ entities: [], selectedIds: [] })),
}));

vi.mock('@/lib/ai/gameModifier', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/ai/gameModifier')>(),
  planModification: vi.fn(),
}));

const runTool = vi.hoisted(() => vi.fn());
vi.mock('@/lib/chat/executor', () => ({ executeToolCall: runTool }));

vi.mock('lucide-react', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('lucide-react');
  return Object.fromEntries(Object.keys(actual).map(k => [k, () => null]));
});

import { useEditorStore, getCommandDispatcher } from '@/stores/editorStore';
import { planModification } from '@/lib/ai/gameModifier';
import { buildSceneContext } from '@/lib/ai/sceneContext';
import { offerEngineAnswer } from '@/lib/engine/engineAnswers';

function mockStore(overrides: Record<string, unknown> = {}) {
  const state: Record<string, unknown> = {
    sceneGraph: { nodes: {} },
    selectedIds: new Set<string>(),
    ambientLight: null,
    environment: null,
    engineMode: 'edit',
    ...overrides,
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  vi.mocked(useEditorStore).mockImplementation((selector: any) => selector(state));
  Object.assign(useEditorStore, { getState: () => state });
}

describe('ModifyPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockStore();
    vi.mocked(getCommandDispatcher).mockReturnValue(vi.fn());
  });

  afterEach(() => cleanup());

  it('renders the Modify Game heading', () => {
    render(<ModifyPanel />);
    expect(screen.getByText('Modify Game')).toBeInTheDocument();
  });

  it('renders the description textarea in idle state', () => {
    render(<ModifyPanel />);
    const textarea = screen.getByLabelText('What would you like to change?');
    expect(textarea).toBeInTheDocument();
  });

  it('Plan Changes button is disabled when description is empty', () => {
    render(<ModifyPanel />);
    const button = screen.getByText('Plan Changes');
    expect(button.hasAttribute('disabled')).toBe(true);
  });

  it('Plan Changes button is enabled when description is entered', () => {
    render(<ModifyPanel />);
    fireEvent.change(screen.getByLabelText('What would you like to change?'), {
      target: { value: 'make enemies faster' },
    });
    const button = screen.getByText('Plan Changes');
    expect(button.hasAttribute('disabled')).toBe(false);
  });

  it('shows planning spinner while planModification is running', async () => {
    // planModification returns a promise that doesn't resolve immediately
    vi.mocked(planModification).mockReturnValue(new Promise(() => {}));
    render(<ModifyPanel />);
    fireEvent.change(screen.getByLabelText('What would you like to change?'), {
      target: { value: 'make enemies faster' },
    });
    fireEvent.click(screen.getByText('Plan Changes'));
    expect(screen.getByText('Planning the changes...')).toBeInTheDocument();
  });

  it('shows error message when planModification throws', async () => {
    vi.mocked(planModification).mockRejectedValue(new Error('AI service unavailable'));
    render(<ModifyPanel />);
    fireEvent.change(screen.getByLabelText('What would you like to change?'), {
      target: { value: 'make enemies faster' },
    });
    fireEvent.click(screen.getByText('Plan Changes'));
    await waitFor(() => screen.getByText('AI service unavailable'));
    expect(screen.getByText('AI service unavailable')).toBeInTheDocument();
  });

  it('shows Try again button after error', async () => {
    vi.mocked(planModification).mockRejectedValue(new Error('Connection failed'));
    render(<ModifyPanel />);
    fireEvent.change(screen.getByLabelText('What would you like to change?'), {
      target: { value: 'change background' },
    });
    fireEvent.click(screen.getByText('Plan Changes'));
    await waitFor(() => screen.getByText('Try again'));
    expect(screen.getByText('Try again')).toBeInTheDocument();
  });

  it('resets to idle state when Try again is clicked', async () => {
    vi.mocked(planModification).mockRejectedValue(new Error('Failed'));
    render(<ModifyPanel />);
    fireEvent.change(screen.getByLabelText('What would you like to change?'), {
      target: { value: 'make it faster' },
    });
    fireEvent.click(screen.getByText('Plan Changes'));
    await waitFor(() => screen.getByText('Try again'));
    fireEvent.click(screen.getByText('Try again'));
    // The error is gone, and what was typed is still there.
    expect(screen.getByLabelText('What would you like to change?')).toHaveValue('make it faster');
    expect(screen.queryByText('Try again')).toBeNull();
    expect(screen.getByText('Plan Changes')).toBeInTheDocument();
  });

  it('shows plan summary after successful planning', async () => {
    vi.mocked(planModification).mockResolvedValue({
      summary: 'Increase enemy speed by 50%',
      steps: [
        { command: 'set_physics', entityId: 'enemy-1', action: 'update', component: 'physics', changes: {} },
      ],
      affectedEntities: ['enemy-1'],
      confidence: 0.92,
    });
    render(<ModifyPanel />);
    fireEvent.change(screen.getByLabelText('What would you like to change?'), {
      target: { value: 'make enemies faster' },
    });
    fireEvent.click(screen.getByText('Plan Changes'));
    await waitFor(() => screen.getByText('Increase enemy speed by 50%'));
    expect(screen.getByText('Increase enemy speed by 50%')).toBeInTheDocument();
    expect(screen.getByText('The AI is 92% sure')).toBeInTheDocument();
  });

  it('names what a plan deletes, and what it cannot do, before and after Apply', async () => {
    mockStore({ sceneGraph: { nodes: { tree: { name: 'Tree', children: ['nest'] }, rock: { name: 'Rock', children: [] } } } });
    const step = { action: 'update' as const, changes: {} };
    vi.mocked(planModification).mockResolvedValue({
      summary: 'Remove the tree, let it rain, paint the rock',
      steps: [
        { ...step, command: 'delete_entities', entityId: 'tree', component: 'object' },
        { ...step, command: 'set_weather', component: 'rain' },
        { ...step, command: 'update_material', entityId: 'rock', component: 'material', changes: { baseColor: [1, 0, 0, 1] } },
        { ...step, command: 'remove_game_component', entityId: 'rock', component: 'health', changes: { componentName: 'health' } },
      ],
      affectedEntities: ['tree'],
      confidence: 1,
    });
    // Each step has to see what the step before it did.
    const seen: unknown[] = [];
    runTool.mockImplementation(async (tool: string, _args: unknown, store: unknown) => {
      seen.push(store);
      mockStore({ sceneGraph: { nodes: { tree: { name: 'Tree', children: [] }, rock: { name: 'Rock', children: [] } } } });
      if (tool === 'update_material') return { success: false, error: 'Rock has no material' };
      return tool === 'remove_game_component' ? { success: true, result: { note: 'It shows later.' } } : { success: true };
    });
    render(<ModifyPanel />);
    fireEvent.change(screen.getByLabelText('What would you like to change?'), { target: { value: 'autumn' } });
    fireEvent.click(screen.getByText('Plan Changes'));
    expect(await screen.findByText('Deletes "Tree", and everything inside.')).toBeInTheDocument();
    expect(screen.getByText('One change cannot be made here: rain.')).toBeInTheDocument();
    expect(screen.getByText('Take behaviour from "Rock" (health).')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Apply Changes'));
    const failed = await screen.findByRole('alert');
    expect(failed).toHaveTextContent('rain (cannot be changed here): There is no command "set_weather", so this change was not made.');
    expect(failed).toHaveTextContent('Change the look of "Rock": Rock has no material');
    expect(failed).toHaveTextContent('Take behaviour from "Rock" (health): It shows later.');
    expect(new Set(seen).size).toBe(3);
    expect(runTool.mock.calls.map(([tool, args]) => [tool, args])).toEqual([
      ['delete_entities', { entityIds: ['tree'] }],
      ['update_material', { entityId: 'rock', baseColor: [1, 0, 0, 1] }],
      ['remove_game_component', { entityId: 'rock', componentName: 'health' }],
    ]);
  });

  it('leaves an object alone whose id the plan gives to a new one, and names the new one', async () => {
    mockStore({ sceneGraph: { nodes: { tree: { name: 'Old oak', children: [] } } } });
    vi.mocked(planModification).mockResolvedValue({
      steps: [
        { action: 'add', command: 'spawn_entity', component: 'object', changes: { id: 'tree', name: 'Crate', entityType: 'cube' } },
        { action: 'remove', command: 'delete_entities', component: 'object', changes: { entityIds: ['tree'] } },
      ],
      affectedEntities: ['tree'], summary: 'A crate that goes', confidence: 1,
    });
    render(<ModifyPanel />);
    fireEvent.change(screen.getByLabelText('What would you like to change?'), { target: { value: 'crate' } });
    fireEvent.click(screen.getByText('Plan Changes'));
    expect(await screen.findByText('Deletes "Crate".')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Apply Changes'));
    expect(await screen.findByRole('alert')).toHaveTextContent('The new object could not be made. Plan the changes again.');
    expect(screen.queryByText(/Old oak/)).toBeNull();
    expect(runTool).not.toHaveBeenCalled();
  });

  describe('with "Selected"', () => {
    const plan = (text = 'paint it') => {
      render(<ModifyPanel />);
      fireEvent.click(screen.getByText('Selected'));
      fireEvent.change(screen.getByLabelText('What would you like to change?'), { target: { value: text } });
      fireEvent.click(screen.getByText('Plan Changes'));
    };

    it('asks for a selection when there is none, and plans nothing', async () => {
      plan();
      expect(await screen.findByText('Select an object first, or choose Entire Scene.')).toBeInTheDocument();
      expect(planModification).not.toHaveBeenCalled();
      expect(screen.getByLabelText('What would you like to change?')).toHaveValue('paint it');
    });

    it('sends the current values of the selected object only, names the steps for others before Apply, and leaves them out', async () => {
      const object = (name: string) => ({ name, children: [] });
      mockStore({ sceneGraph: { nodes: { rock: object('Rock'), tree: object('Tree') } }, allGameComponents: { rock: [] } });
      vi.mocked(buildSceneContext).mockReturnValueOnce({ entities: [], selectedIds: ['rock'] } as unknown as ReturnType<typeof buildSceneContext>);
      vi.mocked(getCommandDispatcher).mockReturnValue((command, payload) => {
        if (command === 'get_object_state') offerEngineAnswer('OBJECT_STATE', { ...payload as object, found: true, name: 'Rock' });
        return { success: true };
      });
      const paint = (entityId: string) => ({ action: 'update' as const, command: 'update_material', entityId, component: 'material', changes: { metallic: 1 } });
      vi.mocked(planModification).mockResolvedValue({
        steps: [paint('rock'), paint('tree'), { ...paint('tree'), command: 'delete_entities', changes: {} }],
        affectedEntities: ['rock', 'tree'], summary: 'Shiny', confidence: 1,
      });
      runTool.mockResolvedValue({ success: true });
      plan();
      expect(await screen.findByText('Will not be made, because they go beyond the selected objects: Change the look of "Tree", Delete "Tree".')).toBeInTheDocument();
      expect(screen.queryByText(/^Deletes/)).toBeNull();
      const values = vi.mocked(planModification).mock.lastCall?.[2];
      expect([...values?.objects.keys() ?? []]).toEqual(['rock']);
      expect(values?.components).toEqual({ rock: [] });
      fireEvent.click(screen.getByText('Apply Changes'));
      await screen.findByText('1 succeeded');
      expect(runTool.mock.calls.map(([tool, args]) => [tool, args])).toEqual([['update_material', { entityId: 'rock', metallic: 1 }]]);
    });
  });

  it('renders scope selector with Selected and Entire Scene buttons', () => {
    render(<ModifyPanel />);
    expect(screen.getByTitle('Change only the selected objects')).toBeInTheDocument();
    expect(screen.getByTitle('Change any object in the scene')).toBeInTheDocument();
  });

  it('toggles scope when scope buttons are clicked', () => {
    render(<ModifyPanel />);
    const selectedBtn = screen.getByTitle('Change only the selected objects');
    fireEvent.click(selectedBtn);
    expect(selectedBtn.getAttribute('aria-pressed')).toBe('true');
  });
});
