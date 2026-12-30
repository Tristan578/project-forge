/**
 * spawnforge/no-fresh-store-selector — a store selector must not return a new
 * object, list or function on every call.
 *
 *     useEditorStore((s) => s.items.filter(isVisible))
 *
 * React asks a store for its value again after each render. A new list is never
 * equal to the last one, so the component renders again, without end ("Maximum
 * update depth exceeded"), and the panel cannot be opened (#10751).
 * `useShallow` compares the contents, so a wrapped selector is fine.
 *
 * NOT reported: a value that the selector only builds in a variable or in
 * another function, and `.slice()` / `.concat()`, which text has as well.
 * Tests: `src/stores/__tests__/noFreshStoreSelector.test.ts`.
 */

const LIST_METHODS = new Set(['filter', 'map', 'flatMap', 'toSorted', 'toReversed', 'toSpliced']);
const BUILDERS = {
  Object: new Set(['keys', 'values', 'entries', 'fromEntries']),
  Array: new Set(['from', 'of']),
};

/** Whether `node` can evaluate to something made by this very evaluation. */
function isFresh(node) {
  switch (node?.type) {
    case 'ObjectExpression':
    case 'ArrayExpression':
    case 'NewExpression':
    case 'ArrowFunctionExpression':
    case 'FunctionExpression':
      return true;
    case 'LogicalExpression':
      return isFresh(node.left) || isFresh(node.right);
    case 'ConditionalExpression':
      return isFresh(node.consequent) || isFresh(node.alternate);
    case 'ChainExpression':
    case 'TSAsExpression':
    case 'TSSatisfiesExpression':
    case 'TSNonNullExpression':
      return isFresh(node.expression);
    case 'CallExpression': {
      const { callee } = node;
      if (callee.type !== 'MemberExpression' || callee.computed) return false;
      const builder = callee.object.type === 'Identifier' && Object.hasOwn(BUILDERS, callee.object.name)
        ? BUILDERS[callee.object.name]
        : LIST_METHODS;
      return builder.has(callee.property.name);
    }
    default:
      return false;
  }
}

function isStoreSelector(fn) {
  const call = fn.parent;
  return call.type === 'CallExpression'
    && call.arguments[0] === fn
    && call.callee.type === 'Identifier'
    && /^use\w*Store$/.test(call.callee.name)
    // React's own hook: its first argument is `subscribe`, not a selector.
    && call.callee.name !== 'useSyncExternalStore';
}

const rule = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow store selectors that return a new object or list on every call' },
    schema: [],
    messages: {
      fresh:
        'This store selector returns a new object, list or function on every call, so the component can render without end. Wrap the selector in useShallow(...), select the stored value and derive from it in useMemo, or use a constant outside the component as the fallback (#10751).',
    },
  },
  create(context) {
    function check(fn, returned) {
      if (isStoreSelector(fn) && isFresh(returned)) context.report({ node: returned, messageId: 'fresh' });
    }
    return {
      'ArrowFunctionExpression[body.type!="BlockStatement"]': (node) => check(node, node.body),
      ReturnStatement(node) {
        const fn = context.sourceCode.getAncestors(node).findLast((a) => /Function/.test(a.type));
        if (fn) check(fn, node.argument);
      },
    };
  },
};

export default rule;
