/**
 * Keeps the blocks of a visual script with the code that is made from them (#10678).
 *
 * They are the last line of the script, as a comment. So they are saved, copied and undone
 * with it, and the graph editor and the assistant read the same ones.
 */
import { z } from 'zod';
import type { VisualScriptGraph } from './visualScriptTypes';

const MARK = '// @visual-script ';

/** The shape that the compiler and the graph editor rely on. A node without a place gets one. */
export const zVisualScriptGraph = z.object({
  nodes: z.array(z.object({
    id: z.string().min(1),
    type: z.string().min(1),
    position: z.object({ x: z.number(), y: z.number() }).optional(),
    data: z.record(z.string(), z.unknown()).default({}),
  })).transform((nodes) => nodes.map((node, i) => ({ ...node, position: node.position ?? { x: i * 240, y: 0 } }))),
  edges: z.array(z.object({
    id: z.string().min(1).optional(),
    source: z.string(),
    sourceHandle: z.string(),
    target: z.string(),
    targetHandle: z.string(),
  })).default([]).transform((edges) => edges.map((edge, i) => ({ ...edge, id: edge.id ?? `edge_${i}` }))),
});

/** The compiled code, with its blocks. */
export function withBlocks(code: string, { nodes, edges }: VisualScriptGraph): string {
  // These two end a line in JavaScript, and JSON leaves them as they are.
  const json = JSON.stringify({ nodes, edges }).replace(/[\u2028\u2029]/g, (c) => (c === '\u2028' ? '\\u2028' : '\\u2029'));
  return `${code}\n\n${MARK}${json}`;
}

/** The blocks that a script was made from, or `null` when it was written as code. */
export function readBlocks(source: string): VisualScriptGraph | null {
  const lastLine = source.slice(source.lastIndexOf('\n') + 1);
  if (!lastLine.startsWith(MARK)) return null;
  try {
    return zVisualScriptGraph.parse(JSON.parse(lastLine.slice(MARK.length)));
  } catch {
    return null;
  }
}
