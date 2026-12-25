import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createLevels, TRY_AGAIN_AFTER_MS, type LoadedLevel } from '../levels';

const list = [{ id: 'a', name: 'Meadow' }, { id: 'b', name: 'Cave' }, { id: 'Cave', name: 'Sky' }];
const load = vi.fn<(id: string) => Promise<LoadedLevel>>();
beforeEach(() => {
  vi.useFakeTimers();
  load.mockReset().mockImplementation(async (id) => ({ scene: { sceneId: id } }));
});
afterEach(() => vi.useRealTimers());

it('are found by name and then by id, and loaded once', async () => {
  const { find } = createLevels({ list, load });
  expect(find('Meadow')).toEqual({ level: null });
  expect(find('a')).toEqual({ level: null });
  expect(find('Moon')).toBe('This game has no scene "Moon".');
  const cave = { level: { name: 'Cave', scene: { sceneId: 'b' } } };
  expect(await Promise.all([find('Cave'), find('b'), find('Cave')])).toEqual([cave, cave, cave]);
  expect(load.mock.calls).toEqual([['b']]);
});

it('are tried again before the game is told, and from the beginning when it asks again', async () => {
  load.mockRejectedValue(new Error('offline'));
  const { find } = createLevels({ list, load });
  const told = vi.fn();
  void (find('Cave') as Promise<unknown>).catch(told);
  for (const wait of TRY_AGAIN_AFTER_MS) {
    expect(told).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(wait);
  }
  expect(told).toHaveBeenCalledOnce();
  expect(load).toHaveBeenCalledTimes(3);
  load.mockResolvedValue('This game has been updated.');
  expect(await find('Cave')).toBe('This game has been updated.');
});

it('are loaded early when a script names them, never the first, and a failure is no unhandled error', async () => {
  const { prepare, find } = createLevels({ list, load });
  prepare(['load("Meadow"); load(`Cave`)', 'log("the Sky")']);
  expect(load.mock.calls).toEqual([['b']]);
  await find('Cave');
  prepare(["'Cave'"]);
  expect(load).toHaveBeenCalledOnce();
  load.mockRejectedValue(new Error('offline'));
  prepare(["'Sky'"]);
  await vi.advanceTimersByTimeAsync(5000);
  expect(load).toHaveBeenCalledTimes(4);
});
