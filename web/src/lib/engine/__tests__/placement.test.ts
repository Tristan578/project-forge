// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NOT_CONFIRMED, place, settlePlacement } from '../placement';

const accepted = () => ({ success: true });

describe('place', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('answers by the id that went with the file', async () => {
    const ids: string[] = [];
    const send = (id: string) => { ids.push(id); return { success: true }; };
    const [first, second] = [place(send), place(send, 'mine')];
    expect(ids[1]).toBe('mine');
    settlePlacement('mine', 'no material');
    settlePlacement(ids[0]!);
    expect(await second).toEqual({ autoPlaced: false, placementError: 'no material' });
    expect(await first).toEqual({ autoPlaced: true });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not wait for a file that was refused at once', async () => {
    expect(await place(() => ({ success: false, error: 'KTX2' }))).toEqual({ autoPlaced: false, placementError: 'KTX2' });
  });

  it('gives up when nothing is heard', async () => {
    const outcome = place(accepted);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await outcome).toEqual({ autoPlaced: false, placementError: NOT_CONFIRMED });
  });

  it('does not count the time in a hidden tab, where the engine stands still', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    const outcome = place(accepted, 'model');
    await vi.advanceTimersByTimeAsync(600_000);
    hidden.mockReturnValue(false);
    await vi.advanceTimersByTimeAsync(5_000);
    settlePlacement('model');
    expect(await outcome).toEqual({ autoPlaced: true });
  });
});
