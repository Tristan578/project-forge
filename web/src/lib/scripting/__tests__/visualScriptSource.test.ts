/** @vitest-environment node */
import { describe, expect, it } from 'vitest';
import { compileGraph } from '../graphCompiler';
import { readBlocks, withBlocks, zVisualScriptGraph } from '../visualScriptSource';

const graph = {
  nodes: [
    { id: 's', type: 'OnStart', position: { x: 0, y: 0 }, data: {} },
    // The last two characters end a line in JavaScript.
    { id: 'p', type: 'PlaySound', position: { x: 200, y: 5 }, data: { entity: 'a\nb\u2028c\u2029d */ throw 1' } },
  ],
  edges: [{ id: 'e', source: 's', sourceHandle: 'exec_out', target: 'p', targetHandle: 'exec_in' }],
};

describe('the blocks of a visual script (#10678)', () => {
  it('come back from its script as they were', () => {
    expect(readBlocks(withBlocks(compileGraph(graph).code, graph))).toEqual(graph);
  });

  it('stay one comment, whatever a value holds, so that none of it runs', () => {
    const [comment, ...rest] = withBlocks('', graph).trimStart().split(/[\n\r\u2028\u2029]/);
    expect(comment).toMatch(/^\/\/ /);
    expect(rest).toEqual([]);
  });

  it.each([
    ['code', 'forge.log("x");'],
    ['an empty script', ''],
    ['broken blocks', '// @visual-script {"nodes":'],
    ['blocks of another shape', '// @visual-script {"nodes":[{"id":1}]}'],
    ['blocks with code after them', `${withBlocks('', graph)}\nmore();`],
  ])('are not found in %s', (_, source) => {
    expect(readBlocks(source)).toBeNull();
  });

  it('get a place and an id when the assistant leaves them out', () => {
    const parsed = zVisualScriptGraph.parse({
      nodes: [{ id: 'a', type: 'OnStart' }, { id: 'b', type: 'PlaySound' }],
      edges: [{ source: 'a', sourceHandle: 'exec_out', target: 'b', targetHandle: 'exec_in' }],
    });
    expect(parsed.nodes.map(({ position }) => position)).toEqual([{ x: 0, y: 0 }, { x: 240, y: 0 }]);
    expect(parsed.edges[0].id).toBe('edge_0');
    expect(zVisualScriptGraph.parse({ nodes: [] })).toEqual({ nodes: [], edges: [] });
  });
});
