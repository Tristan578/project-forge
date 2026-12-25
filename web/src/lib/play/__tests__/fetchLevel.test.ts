import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PLAY_GAME_FETCH_TIMEOUT_MS } from '@/lib/config/timeouts';
import { fetchLevel } from '../fetchLevel';

const GAME = { userId: 'u/1', slug: 'my-game', version: 4 };
const get = (response: Response | Error, signal = new AbortController().signal) => {
  vi.mocked(fetch).mockImplementation(async () => { if (response instanceof Error) throw response; return response; });
  return fetchLevel(GAME, 'cave', signal);
};
beforeEach(() => vi.stubGlobal('fetch', vi.fn()));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('asks for the scene of the version that is played', async () => {
  expect(await get(Response.json({ scene: { entities: [] } }))).toEqual({ scene: { entities: [] } });
  expect(vi.mocked(fetch).mock.calls[0][0]).toBe('/api/play/u%2F1/my-game/levels/cave?version=4');
});

it.each([
  ['the game was published again', new Response(null, { status: 409 }), 'changed'],
  ['the game was taken down', new Response(null, { status: 404 }), 'changed'],
  ['there were too many requests', new Response(null, { status: 429 }), 'failed'],
  ['the line is lost', new TypeError('offline'), 'failed'],
  ['the answer is no JSON', new Response('<html>'), 'failed'],
  ['the answer has no scene', Response.json({}), 'failed'],
])('says what is wrong when %s', async (_name, response, problem) => {
  expect(await get(response)).toEqual({ problem });
});

it('gives up when nothing comes any more, and when the page goes away', async () => {
  vi.useFakeTimers();
  const never = (_address: unknown, init?: RequestInit) => new Promise<Response>((_, reject) => { init!.signal!.addEventListener('abort', () => reject(new Error('aborted'))); });
  vi.mocked(fetch).mockImplementation(never);
  const settled = vi.fn();
  void fetchLevel(GAME, 'cave', new AbortController().signal).then(settled);
  await vi.advanceTimersByTimeAsync(PLAY_GAME_FETCH_TIMEOUT_MS - 1);
  expect(settled).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(settled).toHaveBeenCalledWith({ problem: 'failed' });
  const gone = new AbortController();
  const answer = fetchLevel(GAME, 'cave', gone.signal);
  gone.abort();
  expect(await answer).toEqual({ problem: 'failed' });
});
