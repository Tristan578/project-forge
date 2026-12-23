/**
 * Moving objects in the hierarchy with the real rows, store and drag events (#10648).
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, createEvent, fireEvent, render, screen } from '@/test/utils/componentTestUtils';
import { settleReparent } from '@/lib/engine/reparentResults';
import { useEditorStore } from '@/stores/editorStore';
import { SceneHierarchy } from '../SceneHierarchy';

const before = useEditorStore.getState();
const sent = vi.fn();
let refusal: string | null;

const node = (entityId: string, parentId: string | null, children: string[] = []) =>
  ({ entityId, name: `Name ${entityId}`, parentId, children, components: [], visible: true });

/** What `core/reparent.rs` does: take the object out, then count the place without it. */
function engineMove(entityId: string, newParentId: string | null, insertIndex: number | undefined) {
  sent(entityId, newParentId, insertIndex);
  if (refusal) return settleReparent(entityId, false, refusal);
  const graph = structuredClone(useEditorStore.getState().sceneGraph);
  const old = graph.nodes[entityId].parentId;
  const from = old === null ? graph.rootIds : graph.nodes[old].children;
  from.splice(from.indexOf(entityId), 1);
  graph.nodes[entityId].parentId = newParentId;
  if (newParentId === null) graph.rootIds.push(entityId);
  else graph.nodes[newParentId].children.splice(insertIndex ?? Infinity, 0, entityId);
  useEditorStore.setState({ sceneGraph: graph });
  settleReparent(entityId, true, null);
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
  Element.prototype.scrollIntoView = vi.fn();
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ top: 0, height: 20 } as DOMRect);
  useEditorStore.setState({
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

  it('shows the top level as one place, and none for an object that is there already', () => {
    render(<SceneHierarchy />);
    expect(dragTo('x', 'q', 1)).toEqual([null, 'root']);
    expect(sent.mock.calls).toEqual([['x', null, undefined]]);
    sent.mockClear();
    expect(dragTo('p', 'q', 1)).toBeNull();
    expect(sent).not.toHaveBeenCalled();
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
    ['q', 'ArrowUp', 'Name q not moved. Objects at the top level cannot change their order yet.'],
  ])('says why %s cannot move with %s', async (id, key, message) => {
    render(<SceneHierarchy />);
    expect(await press(id, key)).toBe(message);
    expect(sent).not.toHaveBeenCalled();
  });

  it('says the reason of the engine', async () => {
    refusal = 'The editor camera cannot be put into an object';
    render(<SceneHierarchy />);
    expect(await press('b', 'ArrowRight')).toBe('Name b not moved. The editor camera cannot be put into an object.');
  });
});
