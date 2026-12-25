/**
 * Which scenes of a project belong to a game: the one it starts with, and those that its scripts
 * can open with `forge.scene.load` (specs/2026-12-25-published-levels.md). Publishing makes them
 * readable for everybody, so a scene that no script can open stays out.
 */
import { parse, type AnyNode } from 'acorn';
import { readSceneScripts } from '@/lib/scripting/sceneScripts';

export interface ProjectScene {
  id: string;
  name: string;
  /** `null` when the scene file does not say it. */
  projectType: '2d' | '3d' | null;
  /** The scripts that are on. `null` for a scene that is empty, or cannot be read. */
  scripts: readonly string[] | null;
}

export interface ReachableScenes {
  /** The start scene first, then in the order in which they were found. */
  ids: string[];
  /** A script works out which scene it opens, so it can be any. */
  isAnyPossible: boolean;
  /** What scripts ask for that no scene can answer. */
  unknown: string[];
  empty: string[];
  /** Names of scenes that are 2D in a 3D game, or the other way round. A game cannot change between them. */
  otherDimension: string[];
}

/** @param data The scene file, or `null` for a scene that is empty. It can hold anything. */
export function toProjectScene(id: string, name: string, data: unknown): ProjectScene {
  const metadata: unknown = typeof data === 'object' && data !== null ? (data as { metadata?: unknown }).metadata : null;
  const type: unknown = typeof metadata === 'object' && metadata !== null ? (metadata as { projectType?: unknown }).projectType : null;
  return {
    id, name,
    projectType: type === '2d' || type === '3d' ? type : null,
    scripts: typeof data === 'object' && data !== null ? readSceneScripts(data).scripts.map(({ source }) => source) : null,
  };
}

/** What the creator should know of the scenes that a script opens and the game does not have. */
export function describeLeftOut({ unknown, empty, otherDimension }: ReachableScenes): string[] {
  const quoted = (names: readonly string[]) => names.slice(0, 5).map((name) => `"${name.slice(0, 60)}"`).join(', ') + (names.length > 5 ? ` and ${names.length - 5} more` : '');
  return [
    ...(unknown.length > 0 ? [`Scripts open scenes that this project does not have: ${quoted(unknown)}.`] : []),
    ...(empty.length > 0 ? [`Scenes that are empty: ${quoted(empty)}.`] : []),
    ...(otherDimension.length > 0 ? [`Scenes that are 2D in a 3D game, or 3D in a 2D game: ${quoted(otherDimension)}.`] : []),
  ];
}

/** The names that a script opens, or `any` when it works one out. */
export type OpenedScenes = ReadonlySet<string> | 'any';

/** Reading more code than this takes too long in a request. Then any scene is possible. */
const MAX_CODE_READ = 2_000_000;

/** A text that is written out. `null` for one that is worked out. */
function textOf(node: AnyNode | undefined): string | null {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0].value.cooked ?? null;
  return null;
}
/** The path from `forge`, as `['scene', 'load']` for `forge.scene['load']`. `null` for anything else. */
function pathFromForge(node: AnyNode): string[] | null {
  if (node.type === 'Identifier') return node.name === 'forge' ? [] : null;
  if (node.type === 'ChainExpression') return pathFromForge(node.expression);
  if (node.type !== 'MemberExpression') return null;
  const path = pathFromForge(node.object);
  const name = node.computed ? textOf(node.property) : node.property.type === 'Identifier' ? node.property.name : null;
  return path && name !== null ? [...path, name] : null;
}
const isNode = (value: unknown): value is AnyNode => typeof value === 'object' && value !== null && typeof (value as AnyNode).type === 'string';

/**
 * Which scenes a script opens. It understands `forge.scene.load("Name")` as it is written there,
 * and answers `any` for all that could be a way around it, such as `const s = forge.scene`.
 */
export function scenesOpenedBy(source: string): OpenedScenes {
  if (!source.includes('scene') || !source.includes('load')) return new Set();
  const names = new Set<string>();
  let waiting: AnyNode[];
  try {
    waiting = [parse(source, { ecmaVersion: 'latest', allowReturnOutsideFunction: true })];
  } catch (error) {
    // It does not run either.
    return error instanceof SyntaxError ? names : 'any';
  }
  for (let node = waiting.pop(); node; node = waiting.pop()) {
    if (node.type === 'CallExpression') {
      const path = pathFromForge(node.callee);
      if (path?.join('.') === 'scene.load') {
        const name = textOf(node.arguments[0]);
        if (name === null) return 'any';
        names.add(name);
        waiting.push(...node.arguments);
        continue;
      }
    }
    const path = pathFromForge(node);
    if (path) {
      // `forge.log` and `forge.scene.restart` open nothing. `forge`, `forge.scene` and a
      // `forge.scene.load` that is not called are on their way to somewhere else.
      if (path.length === 0 || (path[0] === 'scene' && (path.length === 1 || path[1] === 'load'))) return 'any';
      continue;
    }
    // The names of properties are not variables.
    const skipped = (node.type === 'MemberExpression' && !node.computed && node.property)
      || ((node.type === 'Property' || node.type === 'MethodDefinition' || node.type === 'PropertyDefinition') && !node.computed && node.key);
    for (const value of Object.values(node) as unknown[]) {
      for (const child of Array.isArray(value) ? value : [value]) {
        if (isNode(child) && child !== skipped) waiting.push(child);
      }
    }
    if (node.type === 'Property' && node.shorthand && isNode(node.value)) waiting.push(node.value);
  }
  return names;
}

/**
 * @param startId The scene that the game starts with.
 * @param scenes All scenes of the project, in their order.
 */
export function reachableScenes(startId: string, scenes: readonly ProjectScene[]): ReachableScenes {
  const start = scenes.find(({ id }) => id === startId);
  const found: ReachableScenes = { ids: [startId], isAnyPossible: false, unknown: [], empty: [], otherDimension: [] };
  if (!start) return found;
  const type = start.projectType ?? '3d';
  const seen = new Set([startId]);
  const waiting = [start];
  let read = 0;

  const open = (scene: ProjectScene) => {
    if (seen.has(scene.id)) return;
    seen.add(scene.id);
    if (scene.scripts === null) found.empty.push(scene.name);
    else if ((scene.projectType ?? '3d') !== type) found.otherDimension.push(scene.name);
    else {
      found.ids.push(scene.id);
      waiting.push(scene);
    }
  };
  for (let scene = waiting.shift(); scene; scene = waiting.shift()) {
    for (const source of scene.scripts ?? []) {
      if (found.isAnyPossible) return found;
      read += source.length;
      const opened = read > MAX_CODE_READ ? 'any' : scenesOpenedBy(source);
      if (opened === 'any') {
        found.isAnyPossible = true;
        scenes.forEach(open);
        continue;
      }
      for (const name of opened) {
        // As in Play: by name first, and then by id.
        const wanted = scenes.find((each) => each.name === name) ?? scenes.find((each) => each.id === name);
        if (wanted) open(wanted);
        else if (!found.unknown.includes(name)) found.unknown.push(name);
      }
    }
  }
  return found;
}
