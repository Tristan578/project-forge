/** One game from Play to Stop, with the real script runner and stand-ins for the worker and the engine. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGameDialogue } from '@/lib/dialogue/gameDialogue';
import { createWidget } from '@/stores/uiBuilderPresets';
import type { UIScreen } from '@/stores/uiBuilderTypes';
import { winsOncePerGame } from '@/lib/scripting/__tests__/winOnceContract';
import { WATCHDOG_TIMEOUT_MS } from '@/lib/scripting/scriptRunner';
import { setPlayerHealth } from '../playerHealth';
import { createGameSession, LEVEL_TIMEOUT_MS, MAX_QUICK_RESTARTS, RESTART_TIMEOUT_MS, SHOW_WIN_AFTER_MS, HEALTH_DUE_MS, FRAMES_WITHOUT_HEALTH, type GameLevel, type GameSession, type GameSessionHost, type SessionScripts } from '../gameSession';

type Posted = Record<string, unknown> & { type: string };

const screen = (id: string, extra: Partial<UIScreen> = {}): UIScreen => ({
  id, name: id, widgets: [], visible: false, showOnStart: false, showOnKey: null,
  transition: { type: 'none', durationMs: 0, easing: 'linear' }, zIndex: 0, backgroundColor: 'transparent',
  blockInput: false, sceneIds: null, ...extra,
});
const HUD = screen('HUD', { showOnStart: true, widgets: [createWidget('text', { id: 'score', config: { content: '{{score}}' } })] });
const MENU = screen('Menu');
const LEVEL_2: GameLevel = { name: 'Two', scene: { entities: [] } };
const toLevel = (sceneName: string, state = '{}') => ({ type: 'scene_load', sceneName, transition: {}, state });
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
    engine: {}, createWorker, channels: () => ({}), hasEnded: () => false,
    game: {
      scripts: () => [{ entityId: 'a', source: '', enabled: true }], entities: () => [], scenes: () => ({ current: 'Main', all: ['Main'] }),
      localization: () => ({ locales: {}, sourceLocale: 'en', previewLocale: null }),
      skeletons2d: () => ({}), tilemaps: () => ({}), physics2d: () => ({}),
    },
    output: { log: vi.fn(), localCommand: () => false, hud: vi.fn(), camera: vi.fn(), cameraShake: vi.fn(), score: vi.fn(), scriptsStopped: vi.fn() },
  };
  const host = {
    send: vi.fn((_command: string, _payload: unknown): unknown => ({ success: true })),
    ui: () => ({ ui: { screens: [HUD, MENU] }, sceneId: 'main' }),
    levels: {
      find: (name: string) => (name === 'Two' ? { level: LEVEL_2 } : name === 'main' ? { level: null } : `There is no scene "${name}".`),
      enter: vi.fn(),
      refused: vi.fn(),
      cover: vi.fn(() => Promise.resolve()),
    },
    begin: vi.fn(), valueOfCollectible: (id: string) => (id === 'gem' ? 5 : 1), won: vi.fn(), frame: vi.fn(), report: vi.fn(), failed: vi.fn(), leave: vi.fn(),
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

describe('another scene as a level', () => {
  const levelsPlayed = (host: GameSessionHost) =>
    vi.mocked(host.send).mock.calls.filter(([command]) => command === 'play').map(([, payload]) => (payload as { level?: string }).level ?? null);

  it('starts with the score and forge.state of the last one, and restarts as itself', async () => {
    const { session, host, engineDoes, worker, posted, workers } = setUp();
    session.engineMode('play');
    worker().say({ type: 'game_set_score', score: 7 });
    vi.advanceTimersByTime(2000);
    worker().say(toLevel('Two', '{"lives":2}'));
    await vi.advanceTimersByTimeAsync(0);
    expect(session.isRestarting()).toBe(true);
    await engineDoes('edit');
    expect(host.levels!.enter).toHaveBeenLastCalledWith(LEVEL_2);
    await engineDoes('play');
    expect(levelsPlayed(host)).toEqual([JSON.stringify(LEVEL_2.scene)]);
    expect(host.begin).toHaveBeenLastCalledWith(true, 7);
    expect(session.ui()!.state.get('score')).toBe(7);
    expect([workers.length, posted('init')[0].state]).toEqual([2, '{"lives":2}']);

    vi.advanceTimersByTime(2000);
    worker().say({ type: 'scene_restart' });
    await engineDoes('edit');
    await engineDoes('play');
    expect(levelsPlayed(host)).toHaveLength(2);
    expect(levelsPlayed(host)[1]).toBe(levelsPlayed(host)[0]);
    expect(host.begin).toHaveBeenLastCalledWith(true, 0);
    expect(posted('init')[0].state).toBeUndefined();
  });

  it('ends the conversation of the last one, and keeps the variables until the game starts again', async () => {
    const tree = { id: 'talk', name: 'Talk', startNodeId: 'n', variables: { gold: 1 }, nodes: [{ id: 'n', type: 'text', speaker: 'Guard', text: 'Halt!', next: null }] };
    const dialogue = createGameDialogue(JSON.stringify({ version: 1, trees: { talk: tree } }), vi.fn());
    const { session, engineDoes, worker, posted } = setUp({ dialogue });
    session.engineMode('play');
    worker().say({ type: 'dialogue_set_variable', treeId: 'talk', key: 'gold', value: 5 });
    worker().say({ type: 'dialogue_start', treeId: 'talk' });
    expect(session.conversation()).toBe(dialogue);
    vi.advanceTimersByTime(2000);
    worker().say(toLevel('Two'));
    await vi.advanceTimersByTimeAsync(0);
    expect(session.conversation()).toBeNull();
    // The engine reports one more trigger of the scene that has ended.
    dialogue.triggerDialogue('talk');
    await engineDoes('edit');
    await engineDoes('play');
    expect(session.conversation()).toBeNull();
    expect(JSON.stringify(posted('init')[0])).toContain('"gold":5');

    vi.advanceTimersByTime(2000);
    worker().say({ type: 'scene_restart' });
    await engineDoes('edit');
    await engineDoes('play');
    expect(JSON.stringify(posted('init')[0])).toContain('"gold":1');
  });

  it.each(['the person', 'a script that names the first scene'])('gives way to the first scene for %s', async (who) => {
    const { session, host, engineDoes, worker } = setUp();
    session.engineMode('play');
    worker().say(toLevel('Two'));
    await vi.advanceTimersByTimeAsync(0);
    await engineDoes('edit');
    await engineDoes('play');
    if (who === 'the person') session.restart();
    else worker().say(toLevel('main'));
    await vi.advanceTimersByTimeAsync(0);
    await engineDoes('edit');
    await engineDoes('play');
    expect(levelsPlayed(host)).toEqual([expect.any(String), null]);
    expect(host.levels!.enter).toHaveBeenLastCalledWith(null);
  });

  it('is forgotten at Stop', async () => {
    const { session, host, engineDoes, worker } = setUp();
    session.engineMode('play');
    worker().say(toLevel('Two', '{"lives":2}'));
    await vi.advanceTimersByTimeAsync(0);
    await engineDoes('edit');
    await engineDoes('play');
    session.engineMode('edit');
    expect(host.levels!.enter).toHaveBeenLastCalledWith(null);
    session.engineMode('play');
    expect(host.begin).toHaveBeenLastCalledWith(false, 0);
  });

  it('that does not exist, or that the engine refuses, is named once, and the game goes on', () => {
    const { session, host, commands, worker } = setUp({
      send: vi.fn((command: string): unknown => (command === 'validate_scene' ? { success: false, error: 'No entities' } : { success: true })),
    });
    session.engineMode('play');
    for (let i = 0; i < 3; i += 1) {
      worker().say(toLevel('Tow'));
      worker().say(toLevel('Two'));
    }
    expect(vi.mocked(host.report).mock.calls).toEqual([['There is no scene "Tow".'], ['The scene "Two" cannot be played: No entities']]);
    expect(vi.mocked(host.levels!.refused).mock.calls).toEqual(vi.mocked(host.report).mock.calls);
    expect(commands()).toEqual(['validate_scene']);
    expect(session.isRestarting()).toBe(false);
  });

  describe('that is still on its way', () => {
    /** The host answers when the test says so. */
    const setUpWaiting = (changes: Parameters<typeof setUp>[0] = {}) => {
      const game = setUp(changes);
      let come: (found: { level: typeof LEVEL_2 } | string) => void = () => {};
      let fail: (error: Error) => void = () => {};
      const find = vi.fn((_name: string) => new Promise<{ level: typeof LEVEL_2 } | string>((resolve, reject) => { come = resolve; fail = reject; }));
      Object.assign(game.host.levels!, { find });
      game.session.engineMode('play');
      const answer = async (act: () => void) => {
        act();
        await vi.advanceTimersByTimeAsync(0);
      };
      return { ...game, find, come: (found: Parameters<typeof come>[0]) => answer(() => come(found)), fail: () => answer(() => fail(new Error('offline'))) };
    };

    it('holds the game, takes no other wish, and then plays with the score of the call', async () => {
      const { session, host, worker, commands, find, come, engineDoes, posted } = setUpWaiting();
      session.gameEvent({ eventName: 'collectible_collected', sourceEntityId: 'gem', targetEntityId: null });
      worker().say(toLevel('Two', '{"lives":2}'));
      // Before and after the engine has said that it stands still.
      for (const wish of [toLevel('Three'), { type: 'scene_restart' }]) worker().say(wish);
      expect(commands()).toEqual(['pause']);
      session.engineMode('paused');
      for (const wish of [toLevel('Three'), { type: 'scene_restart' }]) worker().say(wish);
      expect(find).toHaveBeenCalledOnce();
      await come({ level: LEVEL_2 });
      expect(commands()).toEqual(['pause', 'validate_scene', 'stop']);
      await engineDoes('edit');
      await engineDoes('play');
      expect(host.begin).toHaveBeenLastCalledWith(true, 5);
      expect(posted('init')[0].state).toBe('{"lives":2}');
    });

    it('lets the game go on when it does not come, and can be asked for again', async () => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { session, host, worker, commands, find, fail, come } = setUpWaiting();
      for (const time of [1, 2]) {
        worker().say(toLevel('Two'));
        session.engineMode('paused');
        await fail();
        expect(host.levels!.refused).toHaveBeenCalledTimes(time);
        session.engineMode('play');
      }
      expect(host.levels!.refused).toHaveBeenLastCalledWith('The scene "Two" could not be loaded.');
      expect(commands()).toEqual(['pause', 'resume', 'pause', 'resume']);
      // One that the game does not have is refused for good.
      worker().say(toLevel('Tow'));
      session.engineMode('paused');
      await come('There is no scene "Tow".');
      session.engineMode('play');
      worker().say(toLevel('Tow'));
      expect(find).toHaveBeenCalledTimes(3);
      expect(commands().slice(-2)).toEqual(['pause', 'resume']);
      log.mockRestore();
    });

    it.each(['Stop', 'a restart'])('does nothing after %s', async (what) => {
      const { session, worker, commands, come } = setUpWaiting();
      worker().say(toLevel('Two'));
      if (what === 'Stop') session.stop();
      else session.restart();
      const before = commands();
      await come({ level: LEVEL_2 });
      expect(commands()).toEqual(before);
      expect(before).not.toContain('validate_scene');
    });

    it('leaves the pause of a menu alone', async () => {
      const pausing = screen('Pausing', { pausesGame: true, blockInput: true });
      const { session, worker, commands, fail } = setUpWaiting({ ui: () => ({ ui: { screens: [HUD, pausing] }, sceneId: 'main' }) });
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      session.press({ type: 'show_screen', screenId: 'Pausing' });
      await vi.advanceTimersByTimeAsync(1);
      session.engineMode('paused');
      worker().say(toLevel('Two'));
      await fail();
      expect(commands()).toEqual(['pause']);
      log.mockRestore();
    });
  });

  it('comes when the game is covered, once, and not after Stop', async () => {
    let covered = () => {};
    const { session, host, commands, worker } = setUp();
    const cover = vi.spyOn(host.levels!, 'cover').mockImplementation(() => new Promise<void>((resolve) => { covered = resolve; }));
    session.engineMode('play');
    worker().say(toLevel('Two'));
    worker().say(toLevel('Two'));
    worker().say({ type: 'scene_restart' });
    expect([cover.mock.calls.length, commands()]).toEqual([1, ['validate_scene']]);
    covered();
    await vi.advanceTimersByTimeAsync(0);
    expect(commands()).toEqual(['validate_scene', 'stop']);
    session.engineMode('edit');
    session.stop();

    session.engineMode('play');
    worker().say(toLevel('Two'));
    session.engineMode('edit');
    covered();
    await vi.advanceTimersByTimeAsync(0);
    const sent = commands();
    expect(sent.slice(sent.lastIndexOf('validate_scene') + 1), 'nothing after Stop').toEqual([]);
    expect(session.isRestarting()).toBe(false);
  });

  it('ends the game when two of them load each other without end', async () => {
    const { session, host, engineDoes, worker } = setUp();
    session.engineMode('play');
    for (let i = 1; i < MAX_QUICK_RESTARTS; i += 1) {
      worker().say(toLevel(i % 2 ? 'Two' : 'main'));
      await vi.advanceTimersByTimeAsync(0);
      await engineDoes('edit');
      await engineDoes('play');
    }
    worker().say(toLevel('Two'));
    expect(host.failed).toHaveBeenCalledWith(expect.objectContaining({ reason: 'restarts' }));
  });

  it('is named when the engine does not start it', async () => {
    const { session, host, engineDoes, worker } = setUp();
    session.engineMode('play');
    worker().say(toLevel('Two'));
    await vi.advanceTimersByTimeAsync(0);
    await engineDoes('edit');
    await vi.advanceTimersByTimeAsync(LEVEL_TIMEOUT_MS - 1);
    expect(host.failed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(host.failed).toHaveBeenCalledWith(expect.objectContaining({ reason: 'start', notice: expect.stringContaining('"Two"') }));
  });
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
    expect(posted('UI_SCREENS')).toEqual([{ type: 'UI_SCREENS', visible: { HUD: true, Menu: true }, seen: 1, provided: { score: 0 } }]);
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

describe('the announcement of a win', () => {
  const END = screen('End', { blockInput: true });
  const win = (game: ReturnType<typeof setUp>) => game.session.gameEvent({ eventName: 'game_win', sourceEntityId: null, targetEntityId: null });
  const start = () => {
    const game = setUp({ ui: () => ({ ui: { screens: [HUD, END] }, sceneId: 'main' }) });
    game.session.engineMode('play');
    return game;
  };

  it('comes a moment after the win, and goes with the game', async () => {
    const game = start();
    const changed = vi.fn();
    game.session.onChange(changed);
    win(game);
    expect(game.session.showsWin()).toBe(false);
    vi.advanceTimersByTime(SHOW_WIN_AFTER_MS);
    expect(game.session.showsWin()).toBe(true);
    expect(changed).toHaveBeenCalled();
    game.session.restart();
    expect(game.session.showsWin()).toBe(false);
    await game.engineDoes('edit');
    await game.engineDoes('play');
    vi.advanceTimersByTime(SHOW_WIN_AFTER_MS);
    expect(game.session.showsWin()).toBe(false);
  });

  it.each([['at once', 0], ['later', SHOW_WIN_AFTER_MS + 100]])('leaves the place to a menu that opens %s, for good', (_when, wait) => {
    const game = start();
    win(game);
    vi.advanceTimersByTime(wait);
    game.session.press({ type: 'show_screen', screenId: 'End' });
    vi.advanceTimersByTime(SHOW_WIN_AFTER_MS);
    expect(game.session.showsWin()).toBe(false);
    game.session.press({ type: 'hide_screen', screenId: 'End' });
    vi.advanceTimersByTime(SHOW_WIN_AFTER_MS);
    expect(game.session.showsWin()).toBe(false);
  });
});

describe('a win while a menu is open', () => {
  it('is announced when that menu closes, unless the end screen opens after it', () => {
    for (const hasOwn of [false, true]) {
      const game = setUp({ ui: () => ({ ui: { screens: [HUD, screen('Bag', { blockInput: true }), screen('End', { blockInput: true })] }, sceneId: 'main' }) });
      const { session } = game;
      session.engineMode('play');
      session.press({ type: 'show_screen', screenId: 'Bag' });
      session.gameEvent({ eventName: 'game_win', sourceEntityId: null, targetEntityId: null });
      if (hasOwn) session.press({ type: 'show_screen', screenId: 'End' });
      vi.advanceTimersByTime(SHOW_WIN_AFTER_MS);
      expect(session.showsWin()).toBe(false);
      session.press({ type: 'hide_screen', screenId: 'End' });
      session.press({ type: 'hide_screen', screenId: 'Bag' });
      expect(session.showsWin()).toBe(!hasOwn);
      session.stop();
    }
  });
});

describe('a health bar', () => {
  it('without any health is explained to the author once, and not when there is some', () => {
    const bar = createWidget('progress_bar', { config: { valueBinding: { stateKey: 'health', direction: 'read', transform: null } } });
    const start = () => {
      const game = setUp({ scripts: false, ui: () => ({ ui: { screens: [screen('HUD', { showOnStart: true, widgets: [bar] })] }, sceneId: 'main' }) });
      game.session.engineMode('play');
      return game;
    };
    const { host } = start();
    vi.advanceTimersByTime(HEALTH_DUE_MS);
    expect(host.report).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Add a Health component'));
    const other = start();
    setPlayerHealth({ current: 5, max: 5 });
    vi.advanceTimersByTime(HEALTH_DUE_MS);
    expect(other.host.report).not.toHaveBeenCalled();
    setPlayerHealth({});
  });
});

describe('end screens that the author has chosen', () => {
  const won = { eventName: 'game_win', sourceEntityId: null, targetEntityId: null };
  const screens = [HUD, screen('Victory', { showOnWin: true, blockInput: true }), screen('Lost', { showOnNoHealth: true, blockInput: true }), screen('Far', { showOnWin: true, showOnNoHealth: true, sceneIds: ['other'] })];
  const start = (scripts = false) => {
    const game = setUp({ scripts, ui: () => ({ ui: { screens }, sceneId: 'main' }) });
    game.session.engineMode('play');
    const open = () => game.session.ui()!.screens.open().map(({ name }) => name).filter((name) => name !== 'HUD');
    const frames = (count: number) => { for (let i = 0; i < count; i += 1) game.session.tick(frame); };
    return { ...game, open, frames };
  };
  afterEach(() => setPlayerHealth({}));

  it('open on a win, in place of the message, also one that is no menu', () => {
    const { session, open } = start();
    session.gameEvent(won);
    expect(open()).toEqual(['Victory']);
    session.press({ type: 'hide_screen', screenId: 'Victory' });
    vi.advanceTimersByTime(SHOW_WIN_AFTER_MS);
    expect(session.showsWin()).toBe(false);
    const plain = setUp({ scripts: false, ui: () => ({ ui: { screens: [screen('Banner', { showOnWin: true })] }, sceneId: 'main' }) }).session;
    plain.engineMode('play');
    plain.gameEvent(won);
    vi.advanceTimersByTime(SHOW_WIN_AFTER_MS);
    expect(plain.showsWin()).toBe(false);
  });

  it('open when the health of the player is gone, once, and again in the next game', async () => {
    const { session, open, frames, engineDoes } = start();
    // Without health at all nobody has lost it.
    frames(5);
    setPlayerHealth({ current: 5, max: 5 });
    frames(1);
    setPlayerHealth({ current: 0, max: 5 });
    frames(FRAMES_WITHOUT_HEALTH - 1);
    expect(open()).toEqual([]);
    frames(1);
    expect(open()).toEqual(['Lost']);
    session.press({ type: 'hide_screen', screenId: 'Lost' });
    frames(5);
    expect(open()).toEqual([]);
    session.restart();
    await engineDoes('edit');
    setPlayerHealth({ current: 5, max: 5 });
    await engineDoes('play');
    frames(1);
    setPlayerHealth({ current: 0, max: 5 });
    frames(FRAMES_WITHOUT_HEALTH);
    expect(open()).toEqual(['Lost']);
  });

  it('do not open for a player who respawns, or after the game was won', () => {
    const { session, open, frames } = start();
    for (let death = 0; death < 5; death += 1) {
      setPlayerHealth({ current: 5, max: 5 });
      frames(1);
      setPlayerHealth({ current: 0, max: 5 });
      frames(1);
    }
    expect(open()).toEqual([]);
    setPlayerHealth({ current: 5, max: 5 });
    frames(1);
    session.gameEvent(won);
    setPlayerHealth({ current: 0, max: 5 });
    frames(FRAMES_WITHOUT_HEALTH);
    expect(open()).toEqual(['Victory']);
  });

  it.each([[true, ['Lost']], [false, ['Victory']]])('for a win after the health was gone (with a Game Over screen: %s)', (hasLostScreen, expected) => {
    const { session } = setUp({ scripts: false, ui: () => ({ ui: { screens: screens.filter(({ name }) => hasLostScreen || name !== 'Lost') }, sceneId: 'main' }) });
    const open = () => session.ui()!.screens.open().map(({ name }) => name).filter((name) => name !== 'HUD');
    session.engineMode('play');
    setPlayerHealth({ current: 5, max: 5 });
    session.tick(frame);
    setPlayerHealth({ current: 0, max: 5 });
    for (let i = 0; i < FRAMES_WITHOUT_HEALTH; i += 1) session.tick(frame);
    session.gameEvent(won);
    expect(open()).toEqual(expected);
    session.press({ type: 'hide_screen', screenId: expected[0] });
    vi.advanceTimersByTime(SHOW_WIN_AFTER_MS);
    expect(session.showsWin()).toBe(false);
  });

  it('follow the health that a script counts, although no bar shows it', () => {
    const { worker, open, frames } = start(true);
    worker().say({ type: 'ui_state', changed: [['health', 1]], seen: 0 });
    frames(1);
    worker().say({ type: 'ui_state', changed: [['health', 0]], seen: 0 });
    frames(FRAMES_WITHOUT_HEALTH);
    expect(open()).toEqual(['Lost']);
  });
});

describe('the score', () => {
  const collect = (sourceEntityId: string) => ({ eventName: 'collectible_collected', sourceEntityId, targetEntityId: null });
  const score = (session: GameSession) => session.ui()!.state.get('score');

  it('counts what the player collects, without a script, and starts at 0 in each game', async () => {
    const { session, engineDoes } = setUp({ scripts: false });
    session.engineMode('play');
    expect(score(session)).toBe(0);
    session.gameEvent(collect('coin'));
    session.gameEvent(collect('gem'));
    expect(score(session)).toBe(6);
    session.restart();
    await engineDoes('edit');
    await engineDoes('play');
    expect(score(session)).toBe(0);
  });

  it('is the one of the scripts when they set one, and they see what the visitor sees', () => {
    const { session, worker, posted } = setUp();
    session.engineMode('play');
    session.gameEvent(collect('coin'));
    session.tick(frame);
    expect(posted('UI_SCREENS').at(-1)).toMatchObject({ provided: { score: 1 } });
    worker().say({ type: 'game_set_score', score: 40 });
    expect(score(session)).toBe(40);
    worker().say({ type: 'ui_state', changed: [['score', 'High']], seen: 0 });
    expect(score(session)).toBe('High');
  });
});

describe('the health of the player', () => {
  const at = (session: GameSession, key: string) => session.ui()!.state.get(key);

  it('is there without a script, also when it was reported before the game began', () => {
    setPlayerHealth({ current: 50, max: 50 });
    const { session } = setUp({ scripts: false });
    const changed = vi.fn();
    session.onChange(changed);
    session.engineMode('play');
    expect([at(session, 'health'), at(session, 'maxHealth')]).toEqual([50, 50]);
    changed.mockClear();
    // Damage over time leaves fractions.
    setPlayerHealth({ current: 12.2, max: 50 });
    expect(at(session, 'health')).toBe(13);
    expect(changed).toHaveBeenCalledOnce();
    setPlayerHealth({ current: null, max: null });
    expect(at(session, 'health')).toBeUndefined();
    session.stop();
    changed.mockClear();
    setPlayerHealth({ current: 1, max: 1 });
    expect(changed).not.toHaveBeenCalled();
    setPlayerHealth({});
  });

  it('is the one of the scripts when they set one, and they see what the visitor sees', () => {
    setPlayerHealth({ current: 20, max: 40 });
    const bar = createWidget('progress_bar', { id: 'bar', config: { valueBinding: { stateKey: 'health', direction: 'read', transform: null } } });
    const { session, worker, posted } = setUp({ ui: () => ({ ui: { screens: [screen('HUD', { showOnStart: true, widgets: [bar] })] }, sceneId: 'main' }) });
    session.engineMode('play');
    setPlayerHealth({ current: 10, max: 40 });
    session.tick(frame);
    expect(posted('UI_SCREENS').at(-1)).toMatchObject({ provided: { score: 0, health: 10, maxHealth: 40 } });
    worker().say({ type: 'ui_state', changed: [['health', 3]], seen: 0 });
    // The highest health of the engine does not belong to it.
    expect([at(session, 'health'), at(session, 'maxHealth')]).toEqual([3, undefined]);
    setPlayerHealth({});
  });
});

describe('a menu that pauses the game', () => {
  const PAUSE = screen('Pause', { pausesGame: true, blockInput: true });
  const setUpPause = () => {
    const game = setUp({ scripts: false, ui: () => ({ ui: { screens: [HUD, PAUSE] }, sceneId: 'main' }) });
    game.session.engineMode('play');
    const press = async (type: 'show_screen' | 'hide_screen') => {
      const done = game.session.press({ type, screenId: 'Pause' });
      await vi.advanceTimersByTimeAsync(1);
      return done;
    };
    return { ...game, press };
  };

  it('holds the engine while it is open, and still takes presses', async () => {
    const { session, commands, press } = setUpPause();
    await press('show_screen');
    expect(commands()).toEqual(['pause']);
    session.engineMode('paused');
    expect(session.write('score', 1)).toBe(true);
    expect(await press('hide_screen')).toBe(true);
    expect(commands()).toEqual(['pause', 'resume']);
  });

  it('leaves the pause of the person alone, and their resume', async () => {
    const { session, commands, press } = setUpPause();
    await press('show_screen');
    session.engineMode('paused');
    session.engineMode('play');
    session.write('score', 2);
    await vi.advanceTimersByTimeAsync(1);
    expect(commands()).toEqual(['pause']);
    await press('hide_screen');
    session.engineMode('paused');
    expect(await press('show_screen')).toBe(false);
  });

  it('leaves alone a pause that the person made after resuming', async () => {
    const { session, commands, press } = setUpPause();
    await press('show_screen');
    session.engineMode('paused');
    expect(session.isPausedByMenu()).toBe(true);
    session.engineMode('play');
    session.engineMode('paused');
    expect(session.isPausedByMenu()).toBe(false);
    session.ui()!.screens.act('hide', 'Pause');
    await vi.advanceTimersByTimeAsync(1);
    expect(commands()).toEqual(['pause']);
  });

  it('does not pause suddenly when a script opened it during a pause of the person', async () => {
    const { session, commands, press } = setUpPause();
    session.engineMode('paused');
    session.ui()!.screens.act('show', 'Pause');
    await vi.advanceTimersByTimeAsync(1);
    session.engineMode('play');
    session.write('score', 1);
    await vi.advanceTimersByTimeAsync(1);
    expect(commands()).toEqual([]);
    // The next time it opens is another matter.
    await press('hide_screen');
    await press('show_screen');
    expect(commands()).toEqual(['pause']);
  });

  it('takes the answer to its own resume for no wish of the person', async () => {
    const { session, commands, press } = setUpPause();
    await press('show_screen');
    session.engineMode('paused');
    await press('hide_screen');
    await press('show_screen');
    session.engineMode('play');
    session.engineMode('paused');
    await press('hide_screen');
    expect(commands()).toEqual(['pause', 'resume', 'pause', 'resume']);
  });

  it('tells the scripts which screens are open before a button runs one of them', async () => {
    const { session, posted, worker } = setUp({ ui: () => ({ ui: { screens: [HUD, PAUSE] }, sceneId: 'main' }) });
    session.engineMode('play');
    session.press({ type: 'show_screen', screenId: 'Pause' });
    session.press(BUY);
    expect(posted('UI_SCREENS').at(-1)).toMatchObject({ visible: { Pause: true } });
    expect(worker().posted.slice(-2).map(({ type }) => type)).toEqual(['UI_SCREENS', 'UI_BUTTON']);
  });

  it('can start the game again', async () => {
    const { session, commands, press, engineDoes } = setUpPause();
    await press('show_screen');
    session.engineMode('paused');
    session.press({ type: 'scene_reset' });
    await engineDoes('edit');
    await engineDoes('play');
    await vi.advanceTimersByTimeAsync(1);
    expect(commands()).toEqual(['pause', 'stop', 'play']);
  });
});

describe('forge.game.onWin', () => {
  winsOncePerGame(() => {
    const { session, worker, posted, engineDoes } = setUp();
    session.engineMode('play');
    return {
      engineWins: () => session.gameEvent({ eventName: 'game_win', sourceEntityId: null, targetEntityId: null }),
      scriptWins: () => worker().say({ type: 'game_win' }),
      playAgain: async () => {
        session.restart();
        await engineDoes('edit');
        await engineDoes('play');
      },
      timesHeard: () => posted('GAME_EVENT').length,
    };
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
    expect(vi.mocked(host.begin).mock.calls).toEqual([[false, 0], [true, 0]]);
    expect(open()).toEqual(['HUD']);
    expect(session.ui()!.state.get('score')).toBe(0);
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

  // An editor that shows Edit while the engine plays loses work (#10615).
  it.each([() => ({ success: false, error: 'no' }), () => { throw new Error('no'); }])('leaves the editor in Play when a script hangs and the engine does not stop', async (answer) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { session, host, commands } = setUp({ send: vi.fn(answer) });
    session.engineMode('play');
    session.tick(frame);
    await vi.advanceTimersByTimeAsync(WATCHDOG_TIMEOUT_MS + 1);
    expect(host.failed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ reason: 'timeout' }));
    expect(commands()).toEqual(['stop']);
    expect(host.leave).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it('says so before the engine leaves the game', () => {
    const order: string[] = [];
    const { session } = setUp({ restarting: () => order.push('told'), send: (command) => { order.push(command); return { success: true }; } });
    session.engineMode('play');
    session.restart();
    expect(order).toEqual(['told', 'stop']);
  });

  it('does not happen when the person has paused the game since the script asked', () => {
    const { session, worker } = setUp();
    session.engineMode('play');
    session.engineMode('paused');
    worker().say({ type: 'scene_restart' });
    expect(session.isRestarting()).toBe(false);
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
