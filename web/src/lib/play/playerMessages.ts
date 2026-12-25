/**
 * The messages between the `/play` page and the player's frame, which is on another
 * origin. Both sides import this file, and nothing else passes between them.
 *
 * Each side checks where a message comes from before it reads it, and reads only the
 * fields named here, so either side may add fields without breaking the other. Raise
 * {@link PROTOCOL_VERSION} for a change that the other side has to know about: a page and a
 * player of different versions ask for a reload. The frame sends codes, not text to show.
 */
export const PROTOCOL_VERSION = 1;

export type PlayerState = 'waiting' | 'loading' | 'playing' | 'ended';

/** What failed: loading the engine, opening the scene, or starting to play. */
const FAILURES = ['engine', 'scene', 'start'] as const;
export type PlayerFailure = (typeof FAILURES)[number];

/** From the page to the frame. */
export type PageMessage =
  /** `scripts`: whether the scene's scripts may run. */
  | {
    type: 'start'; title: string; scene: unknown; engineRoot: string | null; scripts: boolean;
    /** The game has parts that the scene was sent without. */
    missing: boolean;
  }
  /** The edges of the frame that a notch or a rounded corner covers, in pixels. The frame cannot measure them. */
  | { type: 'insets'; top: number; right: number; bottom: number; left: number }
  | { type: 'stop' };

/** From the frame to the page. */
export type FrameMessage =
  /** The frame listens. The page answers with `start`, once. */
  | { type: 'ready'; version: number }
  | { type: 'status'; state: PlayerState }
  | { type: 'failed'; reason: PlayerFailure }
  /** The engine's `RENDER_ERROR` payload, which `parseRenderErrorReport` checks. */
  | { type: 'render-error'; payload: Record<string, unknown> }
  /** Which engine build is running, and where it came from. */
  | { type: 'engine'; backend: EngineBackend; fromCdn: boolean }
  /** An engine address failed, and the next one is tried. */
  | { type: 'origin-skipped' }
  /** The engine refused a command that the game can do without. */
  | { type: 'refused'; command: OptionalCommand }
  /** The scripts cannot go on, so the player has stopped the game and says so itself. */
  | { type: 'scripts-stopped'; reason: ScriptFailure };

const STATES = ['waiting', 'loading', 'playing', 'ended'] as const satisfies readonly PlayerState[];
const BACKENDS = ['webgpu', 'webgl2', 'unknown'] as const;
export type EngineBackend = (typeof BACKENDS)[number];
/** The commands that the player sends and a game can do without. */
const OPTIONAL_COMMANDS = ['set_quality'] as const;
export type OptionalCommand = (typeof OPTIONAL_COMMANDS)[number];

/**
 * What a game's own scripts did. `timeout`: they did not answer. `flood`: they sent messages
 * without end. `restarts`: they started the game again and again.
 */
export const GAME_FAULTS = ['timeout', 'flood', 'restarts'] as const;
/**
 * The others are not the game's fault. `worker`: the worker was not loaded. `unprotected`:
 * it came without the policy that keeps it off the network, so nothing was run in it.
 * `start`: the game or its scripts could not be started.
 */
const SCRIPT_FAILURES = [...GAME_FAULTS, 'worker', 'unprotected', 'start'] as const;
export type ScriptFailure = (typeof SCRIPT_FAILURES)[number];

const MAX_TITLE = 500;
/** Far more than any screen covers. */
const MAX_INSET = 200;
const MAX_DETAIL = 2000;

type Fields = Record<string, unknown>;

/** Marks our messages, because browser extensions and tools post to windows as well. */
const CHANNEL = 'spawnforge-player';

const fieldsOf = (data: unknown): Fields | null =>
  (typeof data === 'object' && data !== null && (data as Fields).channel === CHANNEL ? data as Fields : null);
const isOneOf = <T extends string>(values: readonly T[], value: unknown): value is T =>
  (values as readonly unknown[]).includes(value);

/** What is posted for a message. */
export const envelope = (message: PageMessage | FrameMessage): object => ({ ...message, channel: CHANNEL });

/** @returns The message, or `null` for anything that is not one the frame may get. */
export function readPageMessage(data: unknown): PageMessage | null {
  const fields = fieldsOf(data);
  if (fields?.type === 'stop') return { type: 'stop' };
  if (fields?.type === 'insets') {
    const edge = (value: unknown) => (typeof value === 'number' && value > 0 ? Math.min(value, MAX_INSET) : 0);
    return { type: 'insets', top: edge(fields.top), right: edge(fields.right), bottom: edge(fields.bottom), left: edge(fields.left) };
  }
  if (fields?.type !== 'start' || typeof fields.scene !== 'object' || fields.scene === null) return null;
  return {
    type: 'start',
    title: typeof fields.title === 'string' ? fields.title.slice(0, MAX_TITLE) : '',
    scene: fields.scene,
    engineRoot: typeof fields.engineRoot === 'string' ? fields.engineRoot : null,
    scripts: fields.scripts === true,
    missing: fields.missing === true,
  };
}

/** @returns The message, or `null` for anything that is not one the page may get. */
export function readFrameMessage(data: unknown): FrameMessage | null {
  const fields = fieldsOf(data);
  switch (fields?.type) {
    case 'ready':
      return { type: 'ready', version: typeof fields.version === 'number' ? fields.version : 0 };
    case 'status':
      return isOneOf(STATES, fields.state) ? { type: 'status', state: fields.state } : null;
    case 'failed':
      return isOneOf(FAILURES, fields.reason) ? { type: 'failed', reason: fields.reason } : null;
    case 'render-error': {
      if (typeof fields.payload !== 'object' || fields.payload === null) return null;
      const { errorClass, outcome, detail, occurrence } = fields.payload as Fields;
      return {
        type: 'render-error',
        payload: { errorClass, outcome, detail: typeof detail === 'string' ? detail.slice(0, MAX_DETAIL) : detail, occurrence },
      };
    }
    case 'engine':
      return isOneOf(BACKENDS, fields.backend) ? { type: 'engine', backend: fields.backend, fromCdn: fields.fromCdn === true } : null;
    case 'origin-skipped':
      return { type: 'origin-skipped' };
    case 'refused':
      return isOneOf(OPTIONAL_COMMANDS, fields.command) ? { type: 'refused', command: fields.command } : null;
    case 'scripts-stopped':
      return isOneOf(SCRIPT_FAILURES, fields.reason) ? { type: 'scripts-stopped', reason: fields.reason } : null;
    default:
      return null;
  }
}
