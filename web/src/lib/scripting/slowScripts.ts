/**
 * When a script is too slow to go on (#10645). One rule about time, for updates and callbacks:
 *
 * - A script is stopped when, over five seconds of play, it took nearly all of the time itself
 *   and the game managed fewer than four updates a second.
 * - One that is only a burden is reported once, and goes on.
 * - Scripts that are a burden only together are reported once too, the slowest first.
 *
 * What is not play does not count: a pause, a tab in the background and a computer that sleeps
 * are at most one long update, and one is never enough. A script that never answers is for the
 * runner's own limit, because nothing in here runs then.
 */

/** How much play is judged at once. */
export const SLOW_WINDOW_MS = 5000;
/** One update counts as no longer than this. So at least three have to be slow. */
export const LONGEST_UPDATE_MS = 2000;
/** The share of the time that is nearly all of it. */
export const STOP_SHARE = 0.8;
export const MIN_UPDATES_PER_SECOND = 4;
/** The share at which the author hears of it. */
export const WARN_SHARE = 0.5;

/** Scripts are slow together only when the game shows it. */
export const SMOOTH_UPDATES_PER_SECOND = 30;
/** How many of the scripts that are slow together are named. */
export const NAMED_TOGETHER = 3;

export interface SlowScript {
  entityId: string;
  /** The next slowest, when no script is slow alone. */
  others?: string[];
  isStopped: boolean;
  /** The updates that the game managed in a second. */
  updatesPerSecond: number;
}

export interface SlowScripts {
  /** A script ran for this long, in an update or a callback. */
  ran: (entityId: string, ms: number) => void;
  /** The next update begins. Returns what is to be said, or done, about the time before it. */
  tick: (now: number) => SlowScript[];
  /** Another game begins. */
  reset: () => void;
}

export function createSlowScripts(): SlowScripts {
  let lastTick: number | null = null;
  let played = 0;
  let updates = 0;
  /** Since the last update. */
  let running = new Map<string, number>();
  /** In all of the time that is judged next. */
  let taken = new Map<string, number>();
  const reported = new Set<string>();
  let isSumReported = false;

  const startWindow = () => {
    played = updates = 0;
    taken = new Map();
  };
  return {
    ran: (entityId, ms) => { running.set(entityId, (running.get(entityId) ?? 0) + ms); },
    tick: (now) => {
      const before = lastTick;
      lastTick = now;
      const ran = running;
      running = new Map();
      if (before === null) return [];
      const span = Math.min(now - before, LONGEST_UPDATE_MS);
      played += span;
      updates += 1;
      for (const [entityId, ms] of ran) taken.set(entityId, (taken.get(entityId) ?? 0) + Math.min(ms, span));
      if (played < SLOW_WINDOW_MS) return [];

      const updatesPerSecond = updates / (played / 1000);
      const found = [...taken].flatMap(([entityId, ms]): SlowScript[] => {
        const share = ms / played;
        if (share >= STOP_SHARE && updatesPerSecond < MIN_UPDATES_PER_SECOND) return [{ entityId, isStopped: true, updatesPerSecond }];
        if (share < WARN_SHARE || reported.has(entityId)) return [];
        reported.add(entityId);
        return [{ entityId, isStopped: false, updatesPerSecond }];
      });
      const slowest = [...taken].sort((a, b) => b[1] - a[1]);
      const sum = slowest.reduce((all, [, ms]) => all + ms, 0);
      if (!isSumReported && updatesPerSecond < SMOOTH_UPDATES_PER_SECOND && sum >= WARN_SHARE * played && slowest[0][1] < WARN_SHARE * played) {
        isSumReported = true;
        const [first, ...others] = slowest.slice(0, NAMED_TOGETHER).map(([entityId]) => entityId);
        found.push({ entityId: first, others, isStopped: false, updatesPerSecond });
      }
      startWindow();
      return found;
    },
    reset: () => {
      lastTick = null;
      running = new Map();
      reported.clear();
      isSumReported = false;
      startWindow();
    },
  };
}
