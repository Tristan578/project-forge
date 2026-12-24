/**
 * Works out, from the source of the chat handlers, which arguments each tool reads.
 *
 * `manifestToolParameters.test.ts` compares the answer with the parameter names in
 * `commands.json`. A handler can read an argument in four ways, and all four count:
 *
 * - a schema: `parseArgs(z.object({ a: ... }), args)` or `parseHandlerArgs(args, { a: ... })`,
 *   including schemas held in a constant and `.merge()` / `.extend()` chains;
 * - directly: `args.a`, `args['a']` or `const { a } = args`;
 * - through a function that receives `args` and is declared in one of the given files;
 * - forwarded: `args` is handed over whole, for example `store.updateEnvironment(args)`.
 *   Nothing here can say what the receiver reads, so `forwardedTo` names it and the
 *   test has to say which keys that receiver takes.
 *
 * What this cannot see: a value that is read and only repeated in the answer, and what a
 * receiver does with a parsed object that it gets whole (`use(p.data)`), which counts as used.
 *
 * A field that a schema accepts and the handler never touches again is reported in
 * `ignored`: the call succeeds and the value has no effect.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

export interface ToolReads {
  file: string;
  /** Argument name -> true when a schema requires it, false when it may be absent. */
  fields: Map<string, boolean>;
  /** Names inside object parameters, as `bloom.intensity` or `stems.name`, where a schema gives them. */
  nested: Set<string>;
  /** Accepted by a schema, then never used. */
  ignored: string[];
  /** Source text of the calls that receive all arguments at once. */
  forwardedTo: string[];
}

interface FileInfo {
  file: string;
  source: ts.SourceFile;
  /** Module-level `const x = <expr>` and `function x() {}`. */
  declarations: Map<string, ts.Expression | ts.FunctionDeclaration>;
}

type FunctionNode = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression | ts.MethodDeclaration;

/** Follow `(x as T)`, `x!`, `(x)` and `x satisfies T` down to `x`. */
function unwrap(node: ts.Expression): ts.Expression {
  let current = node;
  while (
    ts.isAsExpression(current) || ts.isParenthesizedExpression(current) ||
    ts.isNonNullExpression(current) || ts.isSatisfiesExpression(current)
  ) current = current.expression;
  return current;
}

/** `const _focus = args.focus ?? 'overview'`: the lint rule's mark for a value nobody uses. */
function isDiscarded(node: ts.Node): boolean {
  let current = node;
  while (ts.isExpression(current.parent)) current = current.parent;
  return ts.isVariableDeclaration(current.parent) && current.parent.name.getText().startsWith('_');
}

function propertyName(name: ts.PropertyName): string | null {
  return ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : null;
}

function loadFile(file: string, text: string): FileInfo {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const declarations: FileInfo['declarations'] = new Map();
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name) declarations.set(statement.name.text, statement);
    if (!ts.isVariableStatement(statement)) continue;
    for (const d of statement.declarationList.declarations) {
      if (ts.isIdentifier(d.name) && d.initializer) declarations.set(d.name.text, d.initializer);
    }
  }
  return { file, source, declarations };
}

class HandlerReader {
  private readonly files: FileInfo[];

  /** Filled while the schemas of one handler are read. */
  private nested = new Set<string>();

  constructor(files: FileInfo[]) {
    this.files = files;
  }

  /** The object schema inside `z.array(...)`, `.optional()` and the like, if there is one. */
  private innerObject(expr: ts.Expression, info: FileInfo, from: ts.Node): Map<string, ts.Expression> | null {
    const node = unwrap(expr);
    if (ts.isIdentifier(node)) {
      const local = this.localInitializer(node.text, from);
      if (local) return this.innerObject(local, info, local);
      const found = this.resolve(node.text, info);
      return found && !ts.isFunctionDeclaration(found.value) ? this.innerObject(found.value, found.info, found.value) : null;
    }
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return null;
    const { expression: receiver, name } = node.expression;
    if (!ts.isIdentifier(receiver) || receiver.text !== 'z') return this.innerObject(receiver, info, from);
    if (name.text === 'array') return this.innerObject(node.arguments[0], info, from);
    if (name.text === 'union' || name.text === 'discriminatedUnion') {
      const branches = unwrap(node.arguments[node.arguments.length - 1]);
      if (!ts.isArrayLiteralExpression(branches)) return null;
      const merged = new Map<string, ts.Expression>();
      for (const branch of branches.elements) this.innerObject(branch, info, from)?.forEach((value, key) => merged.set(key, value));
      return merged.size > 0 ? merged : null;
    }
    const shape = node.arguments[0] && unwrap(node.arguments[0]);
    if (!['object', 'strictObject', 'looseObject'].includes(name.text) || !shape || !ts.isObjectLiteralExpression(shape)) return null;
    const inner = new Map<string, ts.Expression>();
    for (const property of shape.properties) {
      if (ts.isPropertyAssignment(property)) inner.set(property.name.getText().replace(/['"]/g, ''), property.initializer);
      else if (ts.isShorthandPropertyAssignment(property)) inner.set(property.name.text, property.name);
    }
    return inner;
  }

  private addNested(prefix: string, expr: ts.Expression, info: FileInfo): void {
    this.innerObject(expr, info, expr)?.forEach((value, name) => {
      this.nested.add(`${prefix}.${name}`);
      this.addNested(`${prefix}.${name}`, value, info);
    });
  }

  private resolve(name: string, info: FileInfo): { value: ts.Expression | ts.FunctionDeclaration; info: FileInfo } | null {
    const own = info.declarations.get(name);
    if (own) return { value: own, info };
    for (const other of this.files) {
      const value = other.declarations.get(name);
      if (value) return { value, info: other };
    }
    return null;
  }

  private localInitializer(name: string, from: ts.Node): ts.Expression | null {
    for (let scope: ts.Node | undefined = from.parent; scope; scope = scope.parent) {
      if (!ts.isBlock(scope)) continue;
      for (const statement of scope.statements) {
        if (!ts.isVariableStatement(statement)) continue;
        for (const d of statement.declarationList.declarations) {
          if (ts.isIdentifier(d.name) && d.name.text === name && d.initializer) return d.initializer;
        }
      }
    }
    return null;
  }

  /** Does the chain that starts at this field end in `.optional()`, `.default()` or similar? */
  private acceptsAbsence(expr: ts.Expression, info: FileInfo): boolean {
    const node = unwrap(expr);
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const method = node.expression.name.text;
      if (['optional', 'default', 'nullish', 'catch'].includes(method)) return true;
      if (ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'z') {
        return method === 'preprocess' && node.arguments.length > 1 && this.acceptsAbsence(node.arguments[1], info);
      }
      return this.acceptsAbsence(node.expression.expression, info);
    }
    if (ts.isIdentifier(node)) {
      const found = this.resolve(node.text, info);
      if (found && !ts.isFunctionDeclaration(found.value)) return this.acceptsAbsence(found.value, found.info);
    }
    return false;
  }

  private objectFields(literal: ts.ObjectLiteralExpression, info: FileInfo): Map<string, boolean> {
    const fields = new Map<string, boolean>();
    for (const property of literal.properties) {
      if (ts.isSpreadAssignment(property)) {
        const spread = this.shapeFields(property.expression, info, property);
        if (!spread) throw new Error(`${info.file}: cannot read the spread \`${property.getText()}\` in a schema`);
        spread.forEach((required, name) => fields.set(name, required));
      } else if (ts.isPropertyAssignment(property)) {
        const name = propertyName(property.name);
        if (!name) continue;
        fields.set(name, !this.acceptsAbsence(property.initializer, info));
        this.addNested(name, property.initializer, info);
      } else if (ts.isShorthandPropertyAssignment(property)) {
        fields.set(property.name.text, !this.acceptsAbsence(property.name, info));
        this.addNested(property.name.text, property.name, info);
      }
    }
    return fields;
  }

  /** A plain `{ a: z.string() }` or `schema.shape`, possibly behind a constant. */
  private shapeFields(expr: ts.Expression, info: FileInfo, from: ts.Node): Map<string, boolean> | null {
    const node = unwrap(expr);
    if (ts.isObjectLiteralExpression(node)) return this.objectFields(node, info);
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'shape') {
      return this.schemaFields(node.expression, info, from);
    }
    if (ts.isIdentifier(node)) {
      const local = this.localInitializer(node.text, from);
      if (local) return this.shapeFields(local, info, local);
      const found = this.resolve(node.text, info);
      if (found && !ts.isFunctionDeclaration(found.value)) return this.shapeFields(found.value, found.info, found.value);
    }
    return null;
  }

  /** Top-level fields of a Zod object schema expression, or null when it is not one. */
  private schemaFields(expr: ts.Expression, info: FileInfo, from: ts.Node): Map<string, boolean> | null {
    const node = unwrap(expr);
    if (ts.isIdentifier(node)) {
      const local = this.localInitializer(node.text, from);
      if (local) return this.schemaFields(local, info, local);
      const found = this.resolve(node.text, info);
      if (!found || ts.isFunctionDeclaration(found.value)) return null;
      return this.schemaFields(found.value, found.info, found.value);
    }
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return null;
    const method = node.expression.name.text;
    const receiver = node.expression.expression;
    if (ts.isIdentifier(receiver) && receiver.text === 'z') {
      if (['object', 'strictObject', 'looseObject'].includes(method) && node.arguments.length > 0) {
        return this.shapeFields(node.arguments[0], info, node);
      }
      if (['union', 'discriminatedUnion'].includes(method)) {
        const list = unwrap(node.arguments[node.arguments.length - 1]);
        if (!ts.isArrayLiteralExpression(list)) return null;
        const branches = list.elements.map((e) => this.schemaFields(e, info, node));
        if (branches.some((b) => b === null)) return null;
        const merged = new Map<string, boolean>();
        for (const branch of branches as Map<string, boolean>[]) {
          branch.forEach((_required, name) => {
            merged.set(name, (branches as Map<string, boolean>[]).every((b) => b.get(name) === true));
          });
        }
        return merged;
      }
      return null;
    }
    const base = this.schemaFields(receiver, info, from);
    if (!base) return null;
    if (method === 'merge' || method === 'extend') {
      const added = method === 'merge' ? this.schemaFields(node.arguments[0], info, from) : this.shapeFields(node.arguments[0], info, from);
      if (!added) throw new Error(`${info.file}: cannot read what \`.${method}()\` adds: ${node.arguments[0].getText().slice(0, 80)}`);
      added.forEach((required, name) => base.set(name, required));
    }
    if (method === 'partial') base.forEach((_r, n) => base.set(n, false));
    return base;
  }

  /** `parseHandlerArgs(args, { a: { validate, optional } })`. */
  private ruleFields(expr: ts.Expression, info: FileInfo, from: ts.Node): Map<string, boolean> | null {
    let node = unwrap(expr);
    if (ts.isIdentifier(node)) {
      const value = this.localInitializer(node.text, from) ?? this.resolve(node.text, info)?.value;
      if (!value || ts.isFunctionDeclaration(value)) return null;
      node = unwrap(value);
    }
    if (!ts.isObjectLiteralExpression(node)) return null;
    const fields = new Map<string, boolean>();
    for (const property of node.properties) {
      if (!ts.isPropertyAssignment(property)) return null;
      const name = propertyName(property.name);
      const rule = unwrap(property.initializer);
      if (!name || !ts.isObjectLiteralExpression(rule)) return null;
      const optional = rule.properties.some((p) =>
        ts.isPropertyAssignment(p) && p.name.getText() === 'optional' && p.initializer.kind === ts.SyntaxKind.TrueKeyword);
      fields.set(name, !optional);
    }
    return fields;
  }

  /**
   * Which properties of the variable `name` does `body` use? `whole` is true when the
   * object is used in a way that is not a property read.
   */
  private uses(body: ts.Node, name: string, prefix: string[]): { keys: Set<string>; whole: ts.Node[] } {
    const keys = new Set<string>();
    const whole: ts.Node[] = [];
    const visit = (node: ts.Node): void => {
      ts.forEachChild(node, visit);
      if (!ts.isIdentifier(node) || node.text !== name) return;
      const parent = node.parent;
      if (ts.isPropertyAccessExpression(parent) && parent.name === node) return;
      if (ts.isPropertyAssignment(parent) && parent.name === node) return;
      if (ts.isBindingElement(parent) && parent.propertyName === node) return;
      if (ts.isVariableDeclaration(parent) && parent.name === node) return;
      if (ts.isParameter(parent)) return;
      let current: ts.Expression = node;
      for (const step of prefix) {
        const holder = current.parent;
        if (!ts.isPropertyAccessExpression(holder) || holder.name.text !== step) return;
        current = holder;
      }
      this.classify(current, keys, whole, body);
    };
    visit(body);
    return { keys, whole };
  }

  private classify(start: ts.Expression, keys: Set<string>, whole: ts.Node[], body: ts.Node): void {
    let current: ts.Node = start;
    while (
      ts.isAsExpression(current.parent) || ts.isParenthesizedExpression(current.parent) ||
      ts.isNonNullExpression(current.parent)
    ) current = current.parent;
    const parent = current.parent;
    if (ts.isPropertyAccessExpression(parent) && parent.expression === current) {
      if (!isDiscarded(parent)) keys.add(parent.name.text);
      return;
    }
    if (ts.isElementAccessExpression(parent) && parent.expression === current &&
        ts.isStringLiteral(parent.argumentExpression)) {
      keys.add(parent.argumentExpression.text);
      return;
    }
    if (ts.isVariableDeclaration(parent) && ts.isObjectBindingPattern(parent.name)) {
      for (const element of parent.name.elements) {
        if (element.dotDotDotToken) whole.push(parent);
        else keys.add((element.propertyName ?? element.name).getText());
      }
      return;
    }
    if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) {
      const alias = this.uses(body, parent.name.text, []);
      alias.keys.forEach((k) => keys.add(k));
      whole.push(...alias.whole);
      return;
    }
    whole.push(parent);
  }

  private read(fn: FunctionNode, info: FileInfo, argIndex: number): Omit<ToolReads, 'file' | 'nested'> {
    const fields = new Map<string, boolean>();
    const ignored = new Set<string>();
    const forwardedTo: string[] = [];
    const parameter = fn.parameters[argIndex];
    if (!parameter || !fn.body) return { fields, ignored: [], forwardedTo };
    const body = fn.body;
    if (!ts.isIdentifier(parameter.name)) throw new Error(`${info.file}: destructured handler arguments are not supported`);

    // `const all = args` gives them a second name.
    const names = new Set([parameter.name.text]);
    const findAliases = (node: ts.Node): void => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && names.has(unwrap(node.initializer).getText())) {
        names.add(node.name.text);
      }
      ts.forEachChild(node, findAliases);
    };
    findAliases(body);

    const direct = this.uses(body, parameter.name.text, []);
    direct.keys.forEach((key) => fields.set(key, false));

    for (const use of direct.whole) {
      const call = ts.isCallExpression(use) ? use : null;
      const callee = call?.expression.getText() ?? '';
      // `parse(schema, input)` is the spelling of `lib/perf/editorCapture.ts`.
      const isSchemaFirst = callee === 'parseArgs' || callee === 'parse';
      const isParse = isSchemaFirst || callee === 'parseHandlerArgs' || /\.(safeParse|parse)$/.test(callee);
      if (call && isParse) {
        let accepted: Map<string, boolean> | null;
        if (isSchemaFirst) accepted = this.schemaFields(call.arguments[0], info, call);
        else if (callee === 'parseHandlerArgs') accepted = this.ruleFields(call.arguments[1], info, call);
        else accepted = this.schemaFields((call.expression as ts.PropertyAccessExpression).expression, info, call);
        if (!accepted) throw new Error(`${info.file}: cannot read the schema in \`${call.getText().slice(0, 120)}\``);
        accepted.forEach((required, name) => fields.set(name, required));

        const target = call.parent;
        if (ts.isVariableDeclaration(target) && ts.isIdentifier(target.name)) {
          const used = this.uses(body, target.name.text, ['data']);
          if (used.whole.length === 0) {
            for (const name of accepted.keys()) {
              if (!used.keys.has(name) && !direct.keys.has(name)) ignored.add(name);
            }
          }
        }
        continue;
      }
      const helper = call && ts.isIdentifier(call.expression) ? this.resolve(call.expression.text, info) : null;
      const helperNode = helper && !ts.isFunctionDeclaration(helper.value) ? unwrap(helper.value) : helper?.value;
      if (call && helper && helperNode && (ts.isFunctionDeclaration(helperNode) || ts.isArrowFunction(helperNode))) {
        const index = call.arguments.findIndex((a) => a === call.arguments.find((b) => names.has(unwrap(b).getText())));
        if (index < 0) throw new Error(`${info.file}: cannot tell which argument of \`${call.getText().slice(0, 80)}\` holds the tool's arguments`);
        const inner = this.read(helperNode, helper.info, index);
        inner.fields.forEach((required, name) => fields.set(name, required));
        inner.ignored.forEach((name) => ignored.add(name));
        forwardedTo.push(...inner.forwardedTo);
        continue;
      }
      forwardedTo.push(use.getText().replace(/\s+/g, ' ').slice(0, 100));
    }
    return { fields, ignored: [...ignored].sort(), forwardedTo };
  }

  /** Every `<tool>: handler` in the object that a file exports as its registry. */
  readAll(): Map<string, ToolReads> {
    const tools = new Map<string, ToolReads>();
    for (const info of this.files) {
      for (const [name, value] of info.declarations) {
        if (!/handlers/i.test(name) || ts.isFunctionDeclaration(value)) continue;
        const literal = unwrap(value);
        if (!ts.isObjectLiteralExpression(literal)) continue;
        for (const property of literal.properties) {
          if (ts.isSpreadAssignment(property)) continue;
          const tool = property.name ? propertyName(property.name) : null;
          if (!tool) continue;
          let fn: ts.Node | undefined = ts.isPropertyAssignment(property) ? unwrap(property.initializer) : property;
          if (ts.isShorthandPropertyAssignment(property)) fn = info.declarations.get(tool);
          else if (fn && ts.isIdentifier(fn)) fn = info.declarations.get(fn.text);
          if (fn && !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn) || ts.isMethodDeclaration(fn) || ts.isFunctionDeclaration(fn))) {
            throw new Error(`${info.file}: cannot read the handler of ${tool}`);
          }
          if (!fn) throw new Error(`${info.file}: no function found for ${tool}`);
          this.nested = new Set();
          const reads = this.read(fn as FunctionNode, info, 0);
          tools.set(tool, { file: info.file, ...reads, nested: this.nested });
        }
      }
    }
    return tools;
  }
}

/** Read handler sources given as `file name -> text`. */
export function readToolParameters(sources: Record<string, string>): Map<string, ToolReads> {
  return new HandlerReader(Object.entries(sources).map(([file, text]) => loadFile(file, text))).readAll();
}

/** Read every handler file in `dir`, and the modules that some handlers hand their arguments to. */
export function readHandlerDirectory(dir: string, helperFiles: readonly string[] = []): Map<string, ToolReads> {
  const sources: Record<string, string> = {};
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.ts'))) {
    sources[file] = readFileSync(path.join(dir, file), 'utf8');
  }
  for (const file of helperFiles) sources[path.basename(file)] = readFileSync(file, 'utf8');
  return readToolParameters(sources);
}
