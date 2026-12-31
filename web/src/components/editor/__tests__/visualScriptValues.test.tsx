/**
 * Typing the values of a block, with the real graph library, compiler and block list.
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@/test/utils/componentTestUtils';
import { compileGraph } from '@/lib/scripting/graphCompiler';
import type { VisualScriptGraph } from '@/lib/scripting/visualScriptTypes';
import { useEditorStore } from '@/stores/editorStore';
import { VisualScriptEditor } from '../VisualScriptEditor';

const at = { x: 0, y: 0 };
/** On Start, then `type`, with the values that `data` has. */
const graphOf = (type: string, data: Record<string, unknown> = {}): VisualScriptGraph => ({
  nodes: [{ id: 'start', type: 'OnStart', position: at, data: {} }, { id: 'block', type, position: at, data }],
  edges: [{ id: 'e', source: 'start', sourceHandle: 'exec_out', target: 'block', targetHandle: 'exec_in' }],
});

describe('the values of a visual script block', () => {
  let code = '';

  beforeEach(() => {
    code = '';
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    useEditorStore.setState({
      sceneGraph: {
        nodes: { door: { entityId: 'door', name: 'Door', parentId: null, children: [], components: [], visible: true } },
        rootIds: ['door'],
      },
    });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const open = (graph: VisualScriptGraph) => {
    const { container } = render(<VisualScriptEditor graph={graph} onCompile={(edited) => { code = compileGraph(edited).code; }} />);
    const select = (id: string) => fireEvent.keyDown(container.querySelector(`[data-id="${id}"]`)!, { key: 'Enter' });
    select('block');
    return select;
  };
  const type = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
  const compiled = () => {
    fireEvent.click(screen.getByText('Compile'));
    return code;
  };

  it('goes into the script, for the object that is chosen', () => {
    open(graphOf('Translate'));
    type('DX', '-2.5');
    expect(compiled()).toContain('forge.translate(entityId, -2.5, 0, 0)');
    fireEvent.change(screen.getByLabelText('Entity'), { target: { value: 'door' } });
    expect(compiled()).toContain('forge.translate("door", -2.5, 0, 0)');
    fireEvent.change(screen.getByLabelText('Entity'), { target: { value: '' } });
    expect(compiled()).toContain('forge.translate(entityId, -2.5, 0, 0)');
  });

  it('sets a position with three numbers', () => {
    open(graphOf('SetPosition'));
    type('Position Y', '3');
    type('Position Z', '-1');
    expect(compiled()).toContain('forge.setPosition(entityId, [0, 3, -1][0]');
  });

  it('keeps a number a number in an input that takes anything', () => {
    open(graphOf('SetVariable', { key: 'score' }));
    type('Value', '10');
    expect(compiled()).toContain('forge.state.set("score", 10)');
    type('Value', 'ten');
    expect(compiled()).toContain('forge.state.set("score", "ten")');
  });

  it('shows the values of the block that is selected, and no field for a connected input', () => {
    const graph = graphOf('Translate', { dx: 7 });
    graph.nodes.push({ id: 'other', type: 'Translate', position: at, data: { dx: 9 } }, { id: 'sum', type: 'Add', position: at, data: {} });
    graph.edges.push({ id: 'd', source: 'sum', sourceHandle: 'result', target: 'block', targetHandle: 'dy' });
    const select = open(graph);
    expect(screen.getByLabelText('DX')).toHaveProperty('value', '7');
    expect(screen.queryByLabelText('DY')).toBeNull();
    select('other');
    expect(screen.getByLabelText('DX')).toHaveProperty('value', '9');
    expect(screen.getByLabelText('DY')).toHaveProperty('value', '0');
  });
});
