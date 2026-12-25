/** Gets another scene of a published game for its player, which has no access to our API (#10819). */
import { PLAY_GAME_FETCH_TIMEOUT_MS } from '@/lib/config/timeouts';
import { readJson } from './readJson';
import type { LevelAnswer } from './playerMessages';

export interface LevelAddress {
  userId: string;
  slug: string;
  /** The version of the game that the visitor plays. */
  version: number;
}

/** One attempt. The player tries again by itself. Never rejects. */
export async function fetchLevel({ userId, slug, version }: LevelAddress, id: string, signal: AbortSignal): Promise<LevelAnswer> {
  const stalled = new AbortController();
  let deadline: ReturnType<typeof setTimeout> | undefined;
  /** The limit is for standing still, as for the first scene. */
  const goOn = () => {
    clearTimeout(deadline);
    deadline = setTimeout(() => stalled.abort(new Error('timeout')), PLAY_GAME_FETCH_TIMEOUT_MS);
  };
  goOn();
  try {
    const address = `/api/play/${encodeURIComponent(userId)}/${encodeURIComponent(slug)}/levels/${encodeURIComponent(id)}?version=${version}`;
    const response = await fetch(address, { signal: AbortSignal.any([signal, stalled.signal]) });
    // Published again, or taken down, since this page was opened.
    if (response.status === 409 || response.status === 404) return { problem: 'changed' };
    if (!response.ok) return { problem: 'failed' };
    const { scene } = await readJson(response, goOn) as { scene?: unknown };
    return typeof scene === 'object' && scene !== null ? { scene } : { problem: 'failed' };
  } catch {
    return { problem: 'failed' };
  } finally {
    clearTimeout(deadline);
  }
}
