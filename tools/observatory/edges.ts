/**
 * How the parts of the repository use each other (#9752): the routes, commands, events and
 * tables that the source names, who serves them, and who calls, emits, consumes or stores
 * them. Read from the text of the source, so a name that is put together while the program
 * runs is reported as `dynamic`, and not guessed.
 */

/** `serves` and `emits` offer a name; the others use one. */
export type EdgeKind = 'serves' | 'calls' | 'emits' | 'consumes' | 'persists';
export type Contract = 'route' | 'command' | 'event' | 'table';

export interface Edge {
  contract: Contract;
  kind: EdgeKind;
  name: string;
  /** The files that hold the evidence. */
  files: string[];
  /** `inferred`: the name stands in the text, and the other side of the contract does not have it. */
  status: 'verified' | 'inferred';
}

/** A name that one side of a contract uses, and the other does not have. */
export interface LinkGap {
  type: 'call-without-route' | 'command-without-handler' | 'event-without-listener' | 'listener-without-event';
  name: string;
  files: string[];
}

export interface EdgeResult {
  edges: Edge[];
  gaps: LinkGap[];
  /** Files with a use whose name cannot be read from the text. */
  dynamic: string[];
}

const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const isTest = (file: string) => /(^|\/)(__tests__|__integration__|test)\/|\.(test|spec)\.\w+$|_tests?\.rs$/.test(file);
const isWeb = (file: string) => /^(web\/src|packages\/ui\/src)\/.*\.(ts|tsx)$/.test(file) && !isTest(file);
const isEngine = (file: string) => /^engine\/src\/.*\.rs$/.test(file) && !isTest(file);

/** @returns Whether {@link extractEdges} reads this file. */
export const isEdgeSource = (file: string): boolean => file === MANIFEST || isWeb(file) || isEngine(file);

/** `web/src/app/api/jobs/[id]/route.ts` serves `/api/jobs/[]`. */
function routeOf(file: string): string | null {
  const path = /^web\/src\/app(\/api\/.*)\/route\.ts$/.exec(file)?.[1];
  return path?.replace(/\[[^/]*\]/g, '[]') ?? null;
}

/**
 * Comments name routes and commands without using them. Only those that begin a line are
 * taken out: `'/api/generate/*'` begins none.
 */
const withoutComments = (source: string) => source.replace(/^\s*\/\*[\s\S]*?\*\//gm, '').replace(/^\s*\/\/.*$/gm, '');

/** The assistant's tools, and a script's commands, are lists of names that something has to answer. */
const MANIFEST = 'mcp-server/manifest/commands.json';
const SCRIPT_COMMANDS = 'web/src/lib/scripting/scriptAllowlist.ts';
/** Answers script commands without the engine. */
const LOCAL_COMMANDS = 'web/src/lib/scripting/localScriptCommands.ts';

/**
 * @param sources The text of every file for which {@link isEdgeSource} holds.
 * @throws When the list of commands cannot be read.
 */
export function extractEdges(sources: ReadonlyMap<string, string>): EdgeResult {
  const found = new Map<string, Omit<Edge, 'files' | 'status'> & { files: Set<string> }>();
  const dynamic = new Set<string>();
  const add = (contract: Contract, kind: EdgeKind, name: string, file: string) => {
    const key = `${contract} ${name} ${kind}`;
    const edge = found.get(key) ?? { contract, kind, name, files: new Set() };
    found.set(key, edge);
    edge.files.add(file);
  };

  const text = new Map([...sources.keys()].sort(byString).map((file) => [file, withoutComments(sources.get(file)!)]));
  const tables = new Map<string, string>();
  for (const source of text.values()) {
    for (const [, variable, table] of source.matchAll(/export const (\w+) = pgTable\(\s*'(\w+)'/g)) tables.set(variable, table);
  }

  for (const [file, source] of text) {
    const each = (pattern: RegExp, use: (name: string) => void) => {
      for (const [, name] of source.matchAll(pattern)) use(name);
    };
    if (file === MANIFEST) {
      const { commands } = JSON.parse(sources.get(file)!) as { commands: { name: string }[] };
      for (const { name } of commands) add('command', 'calls', name, file);
    } else if (isEngine(file)) {
      if (file.startsWith('engine/src/core/commands/')) {
        // "a" | "b" => ...
        each(/^\s*((?:"[a-z0-9_]+"\s*\|?\s*)+)=>/gm, (arms) => arms.match(/\w+/g)?.forEach((name) => add('command', 'serves', name, file)));
      }
      each(/(?:emit_event\w*\(\s*|_EVENT: &str = )"([A-Z0-9_]+)"/g, (name) => add('event', 'emits', name, file));
    } else {
      const route = routeOf(file);
      if (route) add('route', 'serves', route, file);
      // A route names itself in its reports.
      else each(/['"`](\/api\/(?:\$\{[^}]*\}|[\w/[\]-])+)(?=['"`?])/g, (address) => add('route', 'calls', address.replace(/\$\{[^}]*\}|\[[^\]]*\]/g, '[]'), file));

      each(/\.(?:insert|update|delete)\((\w+)\)/g, (name) => { if (tables.has(name)) add('table', 'persists', tables.get(name)!, file); });

      each(/\bdispatch(?:Scene)?Command\(\s*(?:\w+\s*,\s*)?'([a-z0-9_]+)'/g, (name) => add('command', 'calls', name, file));
      each(/\bcmd: '([a-z0-9_]+)'/g, (name) => add('command', 'calls', name, file));
      if (file === SCRIPT_COMMANDS) each(/'([a-z0-9_]+)'/g, (name) => add('command', 'calls', name, file));
      if (file === LOCAL_COMMANDS) each(/case '([a-z0-9_]+)'/g, (name) => add('command', 'serves', name, file));
      if (file.startsWith('web/src/lib/chat/handlers/')) each(/^ {2}'?([a-z0-9_]+)'?: (?:(?:async )?\(|handle\w+,)/gm, (name) => add('command', 'serves', name, file));
      if (/\bdispatchCommand\((?!\s*['):])/.test(source)) dynamic.add(file);

      // The handlers of the engine's events, and whatever else compares with such a name.
      each(file.startsWith('web/src/hooks/events/') ? /case '([A-Z][A-Z0-9_]+)'/g : /['"`]([A-Z][A-Z0-9]*_[A-Z0-9_]+)['"`]/g, (name) => add('event', 'consumes', name, file));
    }
  }

  const names = (contract: Contract, ...kinds: EdgeKind[]) =>
    [...found.values()].filter((edge) => edge.contract === contract && kinds.includes(edge.kind)).map(({ name }) => name);
  const routes = names('route', 'serves').map((route) => ({ route, pattern: new RegExp(`^${route.replaceAll('[]', '[^/]+')}$`) }));
  // An address can also be the start of others, as in the lists of the proxy.
  const isServed = (address: string) =>
    routes.some(({ route, pattern }) => pattern.test(address) || route.startsWith(`${address}/`));
  const commands = new Set(names('command', 'serves'));
  const emitted = new Set(names('event', 'emits'));
  const consumed = new Set(names('event', 'consumes'));

  const edges: Edge[] = [];
  const gaps: LinkGap[] = [];
  for (const { files: from, ...edge } of found.values()) {
    const files = [...from].sort(byString);
    const { contract, kind, name } = edge;
    let missing: LinkGap['type'] | null = null;
    if (contract === 'route' && kind === 'calls' && !isServed(name)) missing = 'call-without-route';
    if (contract === 'command' && kind === 'calls' && !commands.has(name)) missing = 'command-without-handler';
    if (kind === 'emits' && !consumed.has(name)) missing = 'event-without-listener';
    if (kind === 'consumes' && !emitted.has(name)) {
      // Any other constant looks the same.
      if (!files.some((file) => file.startsWith('web/src/hooks/events/'))) continue;
      missing = 'listener-without-event';
    }
    edges.push({ ...edge, files, status: missing ? 'inferred' : 'verified' });
    if (missing) gaps.push({ type: missing, name, files });
  }
  const key = ({ contract, name, kind }: Edge) => `${contract} ${name} ${kind}`;
  return {
    edges: edges.sort((a, b) => byString(key(a), key(b))),
    gaps: gaps.sort((a, b) => byString(`${a.type} ${a.name}`, `${b.type} ${b.name}`)),
    dynamic: [...dynamic].sort(byString),
  };
}
