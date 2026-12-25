/**
 * Moving objects in the hierarchy with the real rows, store and drag events (#10648).
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, createEvent, fireEvent, render, screen } from '@/test/utils/componentTestUtils';
import { REPARENT_ANSWER_TIMEOUT_MS, settleReparent } from '@/lib/engine/reparentResults';
import { showError, showInfo } from '@/lib/toast';
import { useEditorStore } from '@/stores/editorStore';
import { SceneHierarchy } from '../SceneHierarchy';

vi.mock('@/lib/toast', async (importOriginal) => ({ ...await importOriginal<object>(), showError: vi.fn(), showInfo: vi.fn() }));

const before = useEditorStore.getState();
const sent = vi.fn();
let refusal: string | null;
/** Refuse only these; null for all. */
let refused: string[] | null;
let answers: boolean;

const node = (entityId: string, parentId: string | null, children: string[] = []) =>
  ({ entityId, name: `Name ${entityId}`, parentId, children, components: [], visible: true });

/**
 * The first child of `p` in the engine, as in an imported model or a tilemap. It has no id,
 * so the hierarchy never hears of it.
 */
const WITHOUT_ID = '(no id)';
let engineChildren: Record<string, string[]>;

/**
 * What `core/reparent.rs` does: take the object out, then count the place without it, among
 * the children that have an id.
 */
function engineMove(entityId: string, newParentId: string | null, insertIndex: number | undefined, requestId?: string) {
  sent(entityId, newParentId, insertIndex);
  if (!answers) return true;
  if (refusal && (!refused || refused.includes(entityId))) {
    settleReparent(requestId, false, refusal);
    return true;
  }
  const graph = structuredClone(useEditorStore.getState().sceneGraph);
  const old = graph.nodes[entityId].parentId;
  if (old === null) graph.rootIds.splice(graph.rootIds.indexOf(entityId), 1);
  else engineChildren[old].splice(engineChildren[old].indexOf(entityId), 1);
  graph.nodes[entityId].parentId = newParentId;
  if (newParentId === null) graph.rootIds.splice(insertIndex ?? graph.rootIds.length, 0, entityId);
  else {
    const all = engineChildren[newParentId] ??= [];
    const next = all.filter((id) => id !== WITHOUT_ID)[insertIndex ?? Infinity];
    all.splice(next === undefined ? all.length : all.indexOf(next), 0, entityId);
  }
  for (const [id, all] of Object.entries(engineChildren)) graph.nodes[id].children = all.filter((child) => child !== WITHOUT_ID);
  useEditorStore.setState({ sceneGraph: graph });
  settleReparent(requestId, true, null);
  return true;
}

const row = (id: string) => document.querySelector<HTMLElement>(`[data-tree-entity-id="${id}"]`)!;
const childrenOf = (id: string) => useEditorStore.getState().sceneGraph.nodes[id].children;
const line = () => {
  const element = document.querySelector('[data-drop-line]');
  return element && [element.closest('[data-tree-entity-id]')?.getAttribute('data-tree-entity-id') ?? null, element.getAttribute('data-drop-line')];
};

/** A row is 20 pixels high: 1 is its top edge, 10 its middle, 19 its bottom edge. */
function drag(type: 'dragStart' | 'dragOver' | 'drop', id: string, clientY = 10) {
  const target = row(id).querySelector('[draggable]')!;
  const event = createEvent[type](target, { dataTransfer: { setData: vi.fn() } });
  Object.defineProperty(event, 'clientY', { value: clientY });
  fireEvent(target, event);
}
function dragTo(from: string, to: string, clientY: number) {
  drag('dragStart', from);
  drag('dragOver', to, clientY);
  const shown = line();
  drag('drop', to, clientY);
  return shown;
}

beforeEach(() => {
  sent.mockClear();
  refusal = null;
  refused = null;
  answers = true;
  engineChildren = { p: [WITHOUT_ID, 'a', 'b', 'c', 'd'], c: ['c1'], q: ['x', 'y'] };
  vi.mocked(showError).mockClear();
  vi.mocked(showInfo).mockClear();
  Element.prototype.scrollIntoView = vi.fn();
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ top: 0, height: 20 } as DOMRect);
  useEditorStore.setState({
    engineMode: 'edit',
    reparentEntity: engineMove,
    selectedIds: new Set(),
    primaryId: null,
    sceneGraph: {
      nodes: {
        p: node('p', null, ['a', 'b', 'c', 'd']), a: node('a', 'p'), b: node('b', 'p'), c: node('c', 'p', ['c1']), c1: node('c1', 'c'), d: node('d', 'p'),
        q: node('q', null, ['x', 'y']), x: node('x', 'q'), y: node('y', 'q'),
      },
      rootIds: ['p', 'q'],
    },
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useEditorStore.setState(before, true);
});

describe('dragging in the hierarchy', () => {
  it('puts an object into the row it is dropped on', () => {
    render(<SceneHierarchy />);
    dragTo('x', 'b', 10);
    expect(sent.mock.calls).toEqual([['x', 'b', undefined]]);
  });

  it.each([
    ['above a row', 'b', 1, ['b', 'before'], ['a', 'x', 'b', 'c', 'd']],
    ['below a row without children', 'b', 19, ['b', 'after'], ['a', 'b', 'x', 'c', 'd']],
  ])('shows and uses the place %s', (_where, target, y, shown, order) => {
    render(<SceneHierarchy />);
    expect(dragTo('x', target, y)).toEqual(shown);
    expect(childrenOf('p')).toEqual(order);
  });

  it('puts an object below an open row in front of its first child, and shows it there', () => {
    render(<SceneHierarchy />);
    expect(dragTo('x', 'c', 19)).toEqual(['c1', 'before']);
    expect(childrenOf('c')).toEqual(['x', 'c1']);
  });

  it('moves the selection in the order of the tree, without what is in a moved object', () => {
    useEditorStore.setState({ selectedIds: new Set(['d', 'c1', 'x', 'c']) });
    render(<SceneHierarchy />);
    dragTo('d', 'a', 19);
    expect(childrenOf('p')).toEqual(['a', 'c', 'd', 'x', 'b']);
    expect(childrenOf('c')).toEqual(['c1']);
  });

  it('moves only the dragged object when it is not part of the selection', () => {
    useEditorStore.setState({ selectedIds: new Set(['a', 'b']) });
    render(<SceneHierarchy />);
    dragTo('x', 'd', 19);
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['above a row', 'x', 'q', 1, ['q', 'before'], ['p', 'x', 'q']],
    ['between two rows that are there already', 'q', 'p', 1, ['p', 'before'], ['q', 'p']],
  ])('puts an object at the top level %s', (_where, moved, target, y, shown, order) => {
    render(<SceneHierarchy />);
    expect(dragTo(moved, target, y)).toEqual(shown);
    expect(useEditorStore.getState().sceneGraph.rootIds).toEqual(order);
  });

  it('puts what is dropped on the empty area at the end of the top level', () => {
    render(<SceneHierarchy />);
    const tree = screen.getByRole('tree');
    drag('dragStart', 'p');
    fireEvent.dragOver(tree);
    expect(line()).toEqual([null, 'root']);
    fireEvent.drop(tree);
    expect(useEditorStore.getState().sceneGraph.rootIds).toEqual(['q', 'p']);
  });

  it('says once when several dropped objects are refused', async () => {
    refusal = 'It is no longer in the scene';
    useEditorStore.setState({ selectedIds: new Set(['x', 'y']) });
    render(<SceneHierarchy />);
    dragTo('x', 'b', 10);
    await act(async () => {});
    expect(showError).toHaveBeenCalledExactlyOnceWith('2 of 2 objects not moved: "Name x", "Name y". It is no longer in the scene.', expect.anything());
  });

  it('shows no place over the moved objects, and drops nothing there', () => {
    render(<SceneHierarchy />);
    drag('dragStart', 'c');
    drag('dragOver', 'b', 19);
    expect(line()).not.toBeNull();
    drag('dragOver', 'c1', 10);
    expect(line()).toBeNull();
    drag('drop', 'c1');
    expect(sent).not.toHaveBeenCalled();
  });
});

describe('moving with the keyboard', () => {
  const press = async (id: string, key: string) => {
    act(() => row(id).focus());
    await act(async () => {
      expect(fireEvent.keyDown(row(id), { key, altKey: true })).toBe(false);
    });
    return screen.getByRole('status').textContent;
  };

  it('moves up and down, and says the new place', async () => {
    render(<SceneHierarchy />);
    expect(await press('c', 'ArrowUp')).toBe('Name c moved. Now in Name p, place 2 of 4.');
    expect(childrenOf('p')).toEqual(['a', 'c', 'b', 'd']);
    expect(await press('c', 'ArrowDown')).toBe('Name c moved. Now in Name p, place 3 of 4.');
    expect(childrenOf('p')).toEqual(['a', 'b', 'c', 'd']);
  });

  it('moves up and down at the top level', async () => {
    render(<SceneHierarchy />);
    expect(await press('q', 'ArrowUp')).toBe('Name q moved. Now at the top level, place 1 of 2.');
    expect(useEditorStore.getState().sceneGraph.rootIds).toEqual(['q', 'p']);
    await press('q', 'ArrowDown');
    expect(useEditorStore.getState().sceneGraph.rootIds).toEqual(['p', 'q']);
  });

  it('moves into the object before it, and out again behind it, and keeps the focus', async () => {
    render(<SceneHierarchy />);
    expect(await press('b', 'ArrowRight')).toBe('Name b moved. Now in Name a, place 1 of 1.');
    expect(childrenOf('a')).toEqual(['b']);
    expect(row('b')).toHaveFocus();
    expect(await press('b', 'ArrowLeft')).toBe('Name b moved. Now in Name p, place 2 of 4.');
    expect(childrenOf('p')).toEqual(['a', 'b', 'c', 'd']);
    expect(row('b')).toHaveFocus();
  });

  it('opens a closed object that it moves something into', async () => {
    render(<SceneHierarchy />);
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Name c' }));
    await press('d', 'ArrowRight');
    expect(childrenOf('c')).toEqual(['c1', 'd']);
    expect(row('d')).toHaveFocus();
  });

  it('moves the selection that the object is part of', async () => {
    useEditorStore.setState({ selectedIds: new Set(['a', 'b']) });
    render(<SceneHierarchy />);
    expect(await press('b', 'ArrowDown')).toBe('2 objects moved. Now in Name p, place 2 of 4.');
    expect(childrenOf('p')).toEqual(['c', 'a', 'b', 'd']);
  });

  it.each([
    ['a', 'ArrowUp', 'Name a not moved. It is the first one already.'],
    ['d', 'ArrowDown', 'Name d not moved. It is the last one already.'],
    ['a', 'ArrowRight', 'Name a not moved. There is no object before it to put it into.'],
    ['p', 'ArrowLeft', 'Name p not moved. It is at the top level already.'],
    ['q', 'ArrowDown', 'Name q not moved. It is the last one already.'],
  ])('says why %s cannot move with %s', async (id, key, message) => {
    render(<SceneHierarchy />);
    expect(await press(id, key)).toBe(message);
    expect(sent).not.toHaveBeenCalled();
  });

  it('shows on the screen why there is no such move, until something else is done', async () => {
    render(<SceneHierarchy />);
    const status = screen.getByRole('status');
    await press('a', 'ArrowUp');
    expect(status).not.toHaveClass('sr-only');
    fireEvent.keyDown(row('a'), { key: 'ArrowDown' });
    expect(status).toHaveClass('sr-only');
    await press('b', 'ArrowDown');
    expect(status).toHaveClass('sr-only');
    expect(status).toHaveTextContent('Name b moved.');
  });

  it('says the same sentence again when the key is pressed again', async () => {
    render(<SceneHierarchy />);
    await press('a', 'ArrowUp');
    const said = screen.getByRole('status').firstElementChild;
    expect(await press('a', 'ArrowUp')).toBe('Name a not moved. It is the first one already.');
    expect(screen.getByRole('status').firstElementChild).not.toBe(said);
  });

  it('says the reason of the engine', async () => {
    refusal = 'The editor camera cannot be put into an object';
    render(<SceneHierarchy />);
    expect(await press('b', 'ArrowRight')).toBe('"Name b" not moved. The editor camera cannot be put into an object.');
  });

  it('says once which of several objects did not move', async () => {
    refusal = 'It is no longer in the scene';
    refused = ['b'];
    useEditorStore.setState({ selectedIds: new Set(['a', 'b', 'c']) });
    render(<SceneHierarchy />);
    const text = '1 of 3 objects not moved: "Name b". It is no longer in the scene.';
    expect(await press('b', 'ArrowDown')).toBe(text);
    expect(showError).toHaveBeenCalledExactlyOnceWith(text, expect.anything());
  });

  it('does not say that an unanswered move is done, or that it failed', async () => {
    vi.useFakeTimers();
    answers = false;
    render(<SceneHierarchy />);
    act(() => row('b').focus());
    fireEvent.keyDown(row('b'), { key: 'ArrowDown', altKey: true });
    expect(screen.getByRole('status')).toHaveTextContent(/^$/);
    await act(() => vi.advanceTimersByTimeAsync(REPARENT_ANSWER_TIMEOUT_MS));
    expect(screen.getByRole('status')).toHaveTextContent('The engine has not confirmed the move yet.');
    vi.useRealTimers();
  });

  it('says that a move waits for Stop while the game runs', async () => {
    useEditorStore.setState({ engineMode: 'play' });
    render(<SceneHierarchy />);
    expect(await press('b', 'ArrowDown')).toContain('when you press Stop');
    expect(sent).toHaveBeenCalledOnce();
  });

  it('leaves Alt and an arrow to the text while an object is renamed', () => {
    render(<SceneHierarchy />);
    act(() => row('b').focus());
    fireEvent.keyDown(row('b'), { key: 'F2' });
    const name = screen.getByDisplayValue('Name b');
    expect(fireEvent.keyDown(name, { key: 'ArrowLeft', altKey: true })).toBe(true);
    // The field keeps its keys to itself. A row that gets the key must not move anything either.
    expect(fireEvent.keyDown(row('c'), { key: 'ArrowUp', altKey: true })).toBe(true);
    expect(sent).not.toHaveBeenCalled();
  });
});
