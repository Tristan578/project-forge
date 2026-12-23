/** One game from Play to Stop, with the real script runner and stand-ins for the worker and the engine. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWidget } from '@/stores/uiBuilderPresets';
import type { UIScreen } from '@/stores/uiBuilderTypes';
import { createGameSession, MAX_QUICK_RESTARTS, RESTART_TIMEOUT_MS, type GameSessionHost, type SessionScripts } from '../gameSession';

type Posted = Record<string, unknown> & { type: string };

const screen = (id: string, extra: Partial<UIScreen> = {}): UIScreen => ({
  id, name: id, widgets: [], visible: false, showOnStart: false, showOnKey: null,
  transition: { type: 'none', durationMs: 0, easing: 'linear' }, zIndex: 0, backgroundColor: 'transparent',
  blockInput: false, sceneIds: null, ...extra,
});
const HUD = screen('HUD', { showOnStart: true, widgets: [createWidget('text', { id: 'score', config: { content: '{{score}}' } })] });
const MENU = screen('Menu');
const BUY = { type: 'call_function', functionName: 'buy' };
const frame = { entities: {}, entityInfos: {}, inputState: {} };

function setUp({ scripts = true, ...changes }: Partial<Omit<GameSessionHost, 'scripts'>> & { scripts?: boolean } = {}) {
  const workers: { posted: Posted[]; say: (message: object) => void; terminate: ReturnType<typeof vi.fn> }[] = [];
  const createWorker = () => {
    const worker = {
      onmessage: null as ((event: MessageEvent) => void) | null,
      posted: [] as Posted[],
      postMessage: (message: unknown) => { worker.posted.push(structuredClone(message) as Posted); },
      terminate: vi.fn(),
      say: (message: object) => worker.onmessage?.({ data: message } as MessageEvent),
    };
    workers.push(worker);
    return worker;
  };
  const game: SessionScripts = {
    engine: {}, createWorker, channels: () => ({}),
    game: {
      scripts: () => [{ entityId: 'a', source: '', enabled: true }], entities: () => [], scenes: () => ({ current: 'Main', all: ['Main'] }),
      localization: () => ({ locales: {}, sourceLocale: 'en', previewLocale: null }),
      skeletons2d: () => ({}), tilemaps: () => ({}), physics2d: () => ({}),
    },
    output: { log: vi.fn(), localCommand: () => false, hud: vi.fn(), camera: vi.fn(), cameraShake: vi.fn(), loadScene: vi.fn(), score: vi.fn() },
  };
  const host = {
    send: vi.fn((_command: string, _payload: unknown): unknown => ({ success: true })),
    ui: () => ({ ui: { screens: [HUD, MENU] }, sceneId: 'main' }),
    begin: vi.fn(), won: vi.fn(), frame: vi.fn(), report: vi.fn(), failed: vi.fn(), leave: vi.fn(),
    ...changes,
    scripts: () => (scripts ? game : null),
  } satisfies GameSessionHost;
  const session = createGameSession(host);
  const commands = () => vi.mocked(host.send).mock.calls.map(([command]) => command);
  /** The engine does what it was told, and reports it. */
  const engineDoes = async (mode: 'edit' | 'play') => {
    const mine = session.engineMode(mode);
    await vi.advanceTimersByTimeAsync(0);
    return mine;
  };
  const worker = () => workers.at(-1)!;
  const posted = (type: string) => worker().posted.filter((message) => message.type === type);
  const open = () => session.ui()?.screens.open().map(({ id }) => id);
  return { session, host, commands, engineDoes, workers, worker, posted, open };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a game', () => {
  it('without scripts shows its screens and takes what the visitor does, and starts no worker', () => {
    const { session, host, workers, open } = setUp({ scripts: false });
    expect([session.ui(), session.write('score', 1)]).toEqual([null, false]);
    session.engineMode('play');
    expect(open()).toEqual(['HUD']);
    expect(session.write('score', 7)).toBe(true);
    expect(session.ui()!.state.get('score')).toBe(7);
    session.tick(frame);
    expect(host.frame).toHaveBeenCalledOnce();
    expect(workers).toHaveLength(0);
    session.press(BUY);
    session.press(BUY);
    expect(host.report).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('"buy"'));
  });

  it('gives its scripts the screens and the names that these use, and carries out what they ask', () => {
    const { session, worker, posted, open, host } = setUp();
    const changed = vi.fn();
    session.onChange(changed);
    session.engineMode('play');
    expect(posted('init')[0].ui).toMatchObject({ keys: ['score'], sceneId: 'main', visible: { HUD: true, Menu: false } });
    changed.mockClear();
    worker().say({ type: 'ui_state', changed: [['score', 3], ['other', 1]], seen: 0 });
    expect(session.ui()!.state.get('score')).toBe(3);
    expect(session.ui()!.state.get('other')).toBeUndefined();
    worker().say({ type: 'ui_screen', action: 'show', target: 'Menu', count: 1 });
    expect(open()).toEqual(['HUD', 'Menu']);
    expect(changed).toHaveBeenCalledTimes(2);
    session.tick(frame);
    session.tick(frame);
    // Once for each change, and with the number of the last request that is done.
    expect(posted('UI_SCREENS')).toEqual([{ type: 'UI_SCREENS', visible: { HUD: true, Menu: true }, seen: 1 }]);
    worker().say({ type: 'ui_screen', action: 'show', target: 'Mnu', count: 2 });
    expect(host.report).toHaveBeenCalledWith(expect.stringContaining('"Mnu"'));
  });

  it('is won once, whoever says it first', () => {
    const { session, host, worker, posted } = setUp();
    session.engineMode('play');
    const event = { eventName: 'game_win', sourceEntityId: null, targetEntityId: null };
    worker().say({ type: 'game_win' });
    session.gameEvent(event);
    expect(host.won).toHaveBeenCalledOnce();
    expect(posted('GAME_EVENT')).toHaveLength(1);
  });

  it('takes nothing from the visitor while it is paused', () => {
    const { session } = setUp();
    session.engineMode('play');
    session.engineMode('paused');
    expect([session.write('score', 1), session.press(BUY)]).toEqual([false, false]);
    session.engineMode('play');
    expect(session.write('score', 1)).toBe(true);
  });
});

describe('what a visitor does', () => {
  it('goes to the scripts with a number, and an older frame does not undo it', () => {
    const { session, worker, posted } = setUp();
    session.engineMode('play');
    session.write('score', 50);
    session.press(BUY);
    expect(posted('UI_WRITE')).toEqual([{ type: 'UI_WRITE', key: 'score', value: 50, count: 1 }]);
    expect(posted('UI_BUTTON')).toEqual([{ type: 'UI_BUTTON', functionName: 'buy', count: 2 }]);
    const score = () => session.ui()!.state.get('score');
    worker().say({ type: 'ui_state', changed: [['score', 10]], seen: 0 });
    expect(score()).toBe(50);
    worker().say({ type: 'ui_state', changed: [['score', 60]], seen: 1 });
    expect(score()).toBe(60);
  });

  it('is refused when 100 things wait for a busy worker', () => {
    const { session, worker } = setUp();
    session.engineMode('play');
    for (let i = 1; i <= 100; i += 1) expect(session.write('score', i)).toBe(true);
    expect([session.write('score', 101), session.press(BUY)]).toEqual([false, false]);
    expect(session.ui()!.state.get('score')).toBe(100);
    // A number that was never given out is not believed.
    worker().say({ type: 'ui_state', changed: [], seen: 1e9 });
    expect(session.write('score', 1)).toBe(true);
    for (let i = 0; i < 99; i += 1) session.write('score', i);
    expect(session.write('score', 5)).toBe(false);
  });
});

describe('starting again', () => {
  it('goes through Edit without being a Stop, and everything is as at the start', async () => {
    const { session, host, commands, engineDoes, open, workers } = setUp();
    session.engineMode('play');
    session.write('score', 9);
    workers[0].say({ type: 'ui_screen', action: 'show', target: 'Menu', count: 1 });
    session.restart();
    expect(session.isRestarting()).toBe(true);
    // What the old worker had not taken goes with it.
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    expect([session.write('score', 1), commands()]).toEqual([false, ['stop']]);
    expect(await engineDoes('edit')).toBe(true);
    expect(commands()).toEqual(['stop', 'play']);
    expect(await engineDoes('play')).toBe(true);
    expect(session.isRestarting()).toBe(false);
    expect(vi.mocked(host.begin).mock.calls).toEqual([[false], [true]]);
    expect(open()).toEqual(['HUD']);
    expect(session.ui()!.state.get('score')).toBeUndefined();
    expect(workers).toHaveLength(2);
    expect(await engineDoes('edit')).toBe(false);
    expect([host.failed, host.leave].map((call) => vi.mocked(call).mock.calls)).toEqual([[], []]);
  });

  it.each(['stop', 'play'])('is a Stop with a message when the engine does not answer %s', async (command) => {
    const { session, host, engineDoes, commands } = setUp();
    session.engineMode('play');
    session.restart();
    if (command === 'play') await engineDoes('edit');
    await vi.advanceTimersByTimeAsync(RESTART_TIMEOUT_MS - 1);
    expect(host.failed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(host.failed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ reason: 'start' }));
    expect(session.isRestarting()).toBe(false);
    // The engine is in Edit already and will not say it again.
    await vi.advanceTimersByTimeAsync(1);
    if (command === 'play') expect(host.leave).toHaveBeenCalledOnce();
    else expect(commands()).toEqual(['stop', 'stop']);
  });

  it.each([() => ({ success: false, error: 'no' }), () => { throw new Error('no'); }])('is a Stop with a message when the engine refuses', async (answer) => {
    const { session, host, engineDoes } = setUp();
    session.engineMode('play');
    session.restart();
    vi.mocked(host.send).mockImplementation(answer);
    await engineDoes('edit');
    expect(host.failed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ reason: 'start' }));
    expect(host.leave).toHaveBeenCalledOnce();
  });

  it('ends when the person presses Stop meanwhile', async () => {
    const { session, host, engineDoes, commands } = setUp();
    session.engineMode('play');
    session.restart();
    session.engineMode('edit');
    session.stop();
    expect(host.leave).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(RESTART_TIMEOUT_MS * 2);
    expect(commands()).toEqual(['stop']);
    expect(host.failed).not.toHaveBeenCalled();
    expect(await engineDoes('edit')).toBe(false);
  });

  async function restartOften(ask: 'script' | 'person', apartMs: number) {
    const game = setUp();
    game.session.engineMode('play');
    for (let i = 0; i < 10; i += 1) {
      await vi.advanceTimersByTimeAsync(apartMs);
      if (ask === 'person') game.session.restart();
      else game.worker().say({ type: 'scene_restart' });
      if (!game.session.isRestarting()) break;
      await game.engineDoes('edit');
      await game.engineDoes('play');
    }
    return game;
  }
  it('ends the game when scripts do it again and again at once', async () => {
    const { host, commands, workers } = await restartOften('script', 10);
    expect(host.failed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ reason: 'restarts' }));
    expect(workers).toHaveLength(MAX_QUICK_RESTARTS);
    await vi.advanceTimersByTimeAsync(1);
    expect(commands().at(-1)).toBe('stop');
  });
  it.each([['script', 1001], ['person', 10]] as const)('goes on when a %s does it every %i ms', async (ask, apartMs) => {
    const { host, workers } = await restartOften(ask, apartMs);
    expect(host.failed).not.toHaveBeenCalled();
    expect(workers).toHaveLength(11);
  });
});

describe('scripts that cannot go on', () => {
  it('end the game, and the engine is stopped', async () => {
    const { session, host, commands, worker } = setUp();
    session.engineMode('play');
    session.tick(frame);
    await vi.advanceTimersByTimeAsync(5000);
    expect(host.failed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ reason: 'timeout' }));
    await vi.advanceTimersByTimeAsync(1);
    expect(commands()).toEqual(['stop']);
    expect(worker().terminate).toHaveBeenCalled();
    expect(session.ui()).toBeNull();
    // It can be played again.
    session.engineMode('edit');
    session.engineMode('play');
    expect(session.ui()).not.toBeNull();
  });
});
