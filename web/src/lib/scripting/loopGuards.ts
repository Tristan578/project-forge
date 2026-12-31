/**
 * Loop guard injection for the script sandbox (PF-511, PF-524, PF-589).
 *
 * Transforms user script source by inserting per-loop iteration counters that
 * throw an "Infinite loop detected" error when a single loop exceeds the
 * configured limit. Each loop gets its own counter variable (__lg0, __lg1, ...)
 * so unrelated loops don't interfere with each other.
 *
 * PF-589: Returns guardVarNames alongside the transformed source so callers can
 * generate a __resetGuards() function, ensuring counters are reset to 0 at each
 * script entry-point call (onStart/onUpdate/onDestroy). This prevents legitimate
 * loops with moderate iteration counts from accumulating across frames and
 * falsely triggering the guard after extended play time.
 *
 * PF-8289: Uses acorn instead of regex, so loop keywords in strings, comments
 * and template text are left alone and loops in ${...} expressions are found.
 *
 * The parser (not only the tokenizer) says where a loop and its body end. That
 * is needed for a loop that is itself the body of an `if`, an `else` or a label,
 * where a `let` in front of it is a syntax error, and for a body without braces
 * that runs over more than one line or holds more than one `;`.
 */

import { parse, type Node } from 'acorn';

const LOOP_TYPES = new Set([
  'ForStatement', 'ForInStatement', 'ForOfStatement', 'WhileStatement', 'DoWhileStatement',
]);

// A script is compiled as the body of a function, so it is read as one too:
// `return` and `new.target` may stand outside the functions of the script.
const HEAD = 'function script(){\n';
const TAIL = '\n}';

export interface LoopGuardResult {
  source: string;
  guardVarNames: string[];
}

export function injectLoopGuards(source: string): LoopGuardResult {
  const guardVarNames: string[] = [];
  // Text to insert, by position in the code. Outer loops are visited first, so
  // theirs comes first where two loops start at the same place.
  const opens = new Map<number, string>();
  const closes = new Map<number, string>();
  const insert = (at: Map<number, string>, pos: number, text: string) =>
    at.set(pos, (at.get(pos) ?? '') + text);

  // PF-524: each loop becomes `{let __lgN=0;<loop>}` and counts its own rounds.
  // `start` is where the outermost label of the loop stands, if it has one: a
  // label has to stay directly in front of its loop for `continue label`.
  const visit = (node: Node, start = node.start): void => {
    if (node.type === 'LabeledStatement') return visit((node as Node & { body: Node }).body, start);
    if (LOOP_TYPES.has(node.type)) {
      const { body } = node as Node & { body: Node };
      const gv = '__lg' + guardVarNames.length;
      guardVarNames.push(gv);
      const check = 'if(++' + gv + '>__loopLimit)throw new Error("Infinite loop detected: exceeded "+__loopLimit+" iterations");';
      insert(opens, start, '{let ' + gv + '=0;');
      insert(closes, node.end, '}');
      if (body.type === 'BlockStatement') {
        insert(opens, body.start + 1, check);
      } else {
        insert(opens, body.start, '{' + check);
        insert(closes, body.end, '}');
      }
    }
    for (const child of Object.values(node).flat()) {
      if (typeof child?.type === 'string') visit(child);
    }
  };

  const code = HEAD + source + TAIL;
  try {
    visit(parse(code, { ecmaVersion: 'latest' }).body[0]);
  } catch {
    // Syntax error — return unchanged; the sandbox will catch it at runtime
    return { source, guardVarNames: [] };
  }

  let result = '';
  let last = 0;
  for (const pos of [...new Set([...opens.keys(), ...closes.keys()])].sort((a, b) => a - b)) {
    result += code.slice(last, pos) + (closes.get(pos) ?? '') + (opens.get(pos) ?? '');
    last = pos;
  }
  return { source: (result + code.slice(last)).slice(HEAD.length, -TAIL.length), guardVarNames };
}
