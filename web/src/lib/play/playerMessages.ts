/**
 * The messages between the `/play` page and the player's frame, which is on another
 * origin. Both sides import this file, and nothing else passes between them.
 *
 * Each side checks where a message comes from before it reads it, and reads only the
 * fields named here. Text from the frame is shown as text and reported, never run.
 */

export type PlayerState = 'waiting' | 'loading' | 'playing' | 'ended' | 'failed';

/** From the page to the frame. */
export type PageMessage =
  | { type: 'start'; title: string; scene: unknown; engineRoot: string | null }
  | { type: 'stop' };

/** From the frame to the page. */
export type FrameMessage =
  /** The frame listens. The page answers with `start`. */
  | { type: 'ready' }
  /** `reason` says why it failed. */
  | { type: 'status'; state: PlayerState; reason?: string }
  /** The engine's `RENDER_ERROR` payload, which `parseRenderErrorReport` checks. */
  | { type: 'render-error'; payload: unknown }
  /** Which engine build is running, and where it came from. */
  | { type: 'engine'; backend: EngineBackend; fromCdn: boolean }
  /** Something to report that did not stop the game. */
  | { type: 'problem'; kind: ProblemKind; text: string };

const STATES = ['waiting', 'loading', 'playing', 'ended', 'failed'] as const satisfies readonly PlayerState[];
const BACKENDS = ['webgpu', 'webgl2', 'unknown'] as const;
export type EngineBackend = (typeof BACKENDS)[number];
/** `origin-skipped`: an engine address failed and the next one is tried. `refused`: the engine refused a command. */
const PROBLEMS = ['origin-skipped', 'refused'] as const;
export type ProblemKind = (typeof PROBLEMS)[number];

const MAX_TEXT = 500;

type Fields = Record<string, unknown>;

/** Marks our messages, because browser extensions and tools post to windows as well. */
const CHANNEL = 'spawnforge-player/1';

const fieldsOf = (data: unknown): Fields | null =>
  (typeof data === 'object' && data !== null && (data as Fields).channel === CHANNEL ? data as Fields : null);
const isOneOf = <T extends string>(values: readonly T[], value: unknown): value is T =>
  (values as readonly unknown[]).includes(value);
const text = (value: unknown): string => (typeof value === 'string' ? value.slice(0, MAX_TEXT) : '');

/** What is posted for a message. */
export const envelope = (message: PageMessage | FrameMessage): object => ({ ...message, channel: CHANNEL });

/** @returns The message, or `null` for anything that is not one the frame may get. */
export function readPageMessage(data: unknown): PageMessage | null {
  const fields = fieldsOf(data);
  if (fields?.type === 'stop') return { type: 'stop' };
  if (fields?.type !== 'start' || typeof fields.scene !== 'object' || fields.scene === null) return null;
  return {
    type: 'start',
    title: text(fields.title),
    scene: fields.scene,
    engineRoot: typeof fields.engineRoot === 'string' ? fields.engineRoot : null,
  };
}

/** @returns The message, or `null` for anything that is not one the page may get. */
export function readFrameMessage(data: unknown): FrameMessage | null {
  const fields = fieldsOf(data);
  switch (fields?.type) {
    case 'ready':
      return { type: 'ready' };
    case 'status':
      if (!isOneOf(STATES, fields.state)) return null;
      return { type: 'status', state: fields.state, ...(fields.state === 'failed' ? { reason: text(fields.reason) } : {}) };
    case 'render-error':
      return { type: 'render-error', payload: fields.payload };
    case 'engine':
      if (!isOneOf(BACKENDS, fields.backend)) return null;
      return { type: 'engine', backend: fields.backend, fromCdn: fields.fromCdn === true };
    case 'problem':
      if (!isOneOf(PROBLEMS, fields.kind)) return null;
      return { type: 'problem', kind: fields.kind, text: text(fields.text) };
    default:
      return null;
  }
}
