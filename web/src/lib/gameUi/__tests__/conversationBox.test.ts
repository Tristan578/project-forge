// @vitest-environment jsdom
/** A conversation over the screens of a real session, in a page without layout. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGameDialogue } from '@/lib/dialogue/gameDialogue';
import type { DialogueRuntime } from '@/lib/dialogue/runtime';
import type { DialogueTree } from '@/lib/dialogue/trees';
import { createGameSession, type GameSession } from '@/lib/gameSession/gameSession';
import { createWidget } from '@/stores/uiBuilderPresets';
import type { UIScreen } from '@/stores/uiBuilderTypes';
import { MAX_DRAWN_CHOICES } from '../conversationBox';
import { MENU_WAIT_MS } from '../menuInput';
import { createUiRenderer, type UiRenderer } from '../uiRenderer';

const TALK = {
  id: 'talk', name: 'Talk', startNodeId: 'a', variables: { gold: 1 },
  nodes: [
    { id: 'a', type: 'text', speaker: 'Guard', text: 'Halt!', next: 'b' },
    { id: 'b', type: 'text', speaker: 'Guard', text: 'Who goes there?', next: 'c' },
    { id: 'c', type: 'choice', text: 'Your name?', choices: [
      { id: 'rich', text: 'A lord', nextNodeId: null, condition: { type: 'greater', variable: 'gold', value: 5 } },
      { id: 'yes', text: 'A friend', nextNodeId: 'd' }, { id: 'no', text: 'Nobody', nextNodeId: null },
    ] },
    { id: 'd', type: 'text', speaker: 'Guard', text: 'Pass.', next: null },
  ],
} as unknown as DialogueTree;

let root: HTMLElement;
let game: HTMLCanvasElement;
let session: GameSession;
let dialogue: DialogueRuntime;
let renderer: UiRenderer;
let pausedSent: string[];
const report = vi.fn();
const escape = vi.fn(() => true);

const next = () => vi.advanceTimersByTime(20);
const wait = () => vi.advanceTimersByTime(MENU_WAIT_MS + 20);
const at = () => (dialogue.get().runtime.isActive ? dialogue.get().runtime.currentNodeId : null);
const box = () => root.querySelector<HTMLElement>('[role="dialog"][aria-label="Conversation"]');
const button = (name: string) => [...root.querySelectorAll('button')].find(({ textContent }) => textContent!.includes(name))!;
const spoken = () => root.querySelector('[aria-live]')!.textContent;
const down = (key: string, extra: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent('keydown', { key, code: key === ' ' ? 'Space' : key, bubbles: true, cancelable: true, ...extra });
  document.activeElement!.dispatchEvent(event);
  return event;
};
const up = (key: string) => document.activeElement!.dispatchEvent(new KeyboardEvent('keyup', { key, code: key === ' ' ? 'Space' : key, bubbles: true }));
const press = (key: string) => { down(key); up(key); };
const tap = (element: Element) => {
  element.dispatchEvent(Object.assign(new Event('pointerdown', { bubbles: true }), { pointerId: 1 }));
  element.dispatchEvent(Object.assign(new Event('pointerup', { bubbles: true }), { pointerId: 1 }));
  element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
};
const start = (id = 'talk') => { dialogue.startDialogue(id); next(); };
const toChoices = () => {
  start();
  wait();
  for (let i = 0; i < 4; i += 1) tap(box()!);
  next();
  expect(at()).toBe('c');
};
const screen = (id: string, extra: Partial<UIScreen>): UIScreen => ({
  id, name: id, widgets: [], visible: false, showOnStart: false, showOnKey: null, transition: { type: 'none', durationMs: 0, easing: 'linear' },
  zIndex: 0, backgroundColor: 'transparent', blockInput: false, sceneIds: null, ...extra,
});

function play(trees: Record<string, DialogueTree> = { talk: TALK }, screens: UIScreen[] = []) {
  dialogue = createGameDialogue(JSON.stringify({ version: 1, trees }), report);
  pausedSent = [];
  session = createGameSession({
    send: (command) => { pausedSent.push(command); return { success: true }; },
    ui: () => ({ ui: { screens }, sceneId: null }), scripts: () => null, dialogue,
    begin: vi.fn(), valueOfCollectible: () => 1, won: vi.fn(), frame: vi.fn(), report, failed: vi.fn(), leave: vi.fn(),
  });
  session.engineMode('play');
  renderer = createUiRenderer({ root, game, session, escape });
  next();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('CSS', { supports: () => true });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  document.body.innerHTML = '<input><canvas tabindex="0"></canvas><div id="root"></div>';
  root = document.getElementById('root')!;
  game = document.querySelector('canvas')!;
  game.focus();
});
afterEach(() => {
  renderer.destroy();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('a line', () => {
  it('appears letter by letter, and is said once and whole with its speaker', () => {
    play();
    start();
    const line = box()!.querySelectorAll('p')[1];
    expect(line.firstElementChild!.textContent).toBe('');
    // The rest keeps its place.
    expect(line.textContent).toBe('Halt!');
    vi.advanceTimersByTime(65);
    expect(line.firstElementChild!.textContent).toBe('Ha');
    expect(spoken()).toBe('Guard: Halt!');
    expect(line.getAttribute('aria-hidden')).toBe('true');
    vi.advanceTimersByTime(200);
    expect(line.firstElementChild!.textContent).toBe('Halt!');
    expect(dialogue.get().runtime.typewriterComplete).toBe(true);
    expect(spoken()).toBe('Guard: Halt!');
  });

  it('is complete after a tap, and goes on after the next, also when both are quick', () => {
    play();
    start();
    wait();
    // Long enough to be complete by now.
    tap(box()!);
    expect(at()).toBe('b');
    tap(box()!);
    expect([at(), dialogue.get().runtime.typewriterComplete]).toEqual(['b', true]);
    next();
    expect(spoken()).toBe('Guard: Who goes there?');
    tap(button('Continue'));
    expect(at()).toBe('c');
    // A third in the same moment, before the choices are drawn.
    tap(box()!);
    next();
    tap(button('A friend'));
    expect(at()).toBe('c');
  });

  it('does not react to a tap in the moment in which it opens', () => {
    play();
    start();
    tap(box()!);
    expect([at(), dialogue.get().runtime.typewriterComplete]).toEqual(['a', false]);
  });

  it('is whole at once for someone who wants no movement', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    play();
    start();
    next();
    expect(box()!.querySelectorAll('p')[1].firstElementChild!.textContent).toBe('Halt!');
  });

  it('goes on with Enter and Space, and never for a key that is held', () => {
    play();
    down(' ');
    start();
    expect(document.activeElement).toBe(box());
    vi.advanceTimersByTime(600);
    expect(down(' ', { repeat: true }).defaultPrevented).toBe(true);
    expect(at()).toBe('a');
    up(' ');
    wait();
    press(' ');
    expect(at()).toBe('b');
    down('Enter');
    down('Enter', { repeat: true });
    expect([at(), dialogue.get().runtime.typewriterComplete]).toEqual(['b', true]);
  });

  it('is text, whoever wrote it', () => {
    play({ talk: { ...TALK, nodes: [{ id: 'a', type: 'text', speaker: '<b>x</b>', text: '<img src=x onerror=alert(1)>', next: null }] } });
    start();
    expect(root.querySelector('img, b')).toBeNull();
    expect(box()!.textContent).toContain('<img src=x onerror=alert(1)>');
  });
});

describe('choices', () => {
  it('are buttons in a group named after the question, which gets the focus', () => {
    play();
    toChoices();
    const group = root.querySelector('[role="group"][aria-label="Your name?"]')!;
    expect(document.activeElement).toBe(group);
    expect([...group.querySelectorAll('button')].map(({ textContent }) => textContent)).toEqual(['1. A friend', '2. Nobody']);
    // The group says it.
    expect(spoken()).toBe('');
  });

  it.each([
    ['a tap', () => tap(button('A friend'))],
    ['its number', () => press('1')],
    ['Tab and Enter', () => {
      press('Tab');
      expect(document.activeElement).toBe(button('A friend'));
      expect(down('Enter').defaultPrevented).toBe(false);
      (document.activeElement as HTMLElement).click();
    }],
  ])('are taken with %s, and the focus stays in the box', (_name, choose) => {
    play();
    toChoices();
    wait();
    choose();
    expect(at()).toBe('d');
    // The press is not one for the next line as well.
    expect(dialogue.get().runtime.typewriterComplete).toBe(false);
    next();
    expect(spoken()).toBe('Guard: Pass.');
    expect(document.activeElement).toBe(box());
  });

  it('wait until everything was lifted, and a moment longer', () => {
    play();
    start();
    wait();
    tap(box()!);
    tap(box()!);
    down(' ');
    next();
    expect(at()).toBe('c');
    press('1');
    down(' ', { repeat: true });
    vi.advanceTimersByTime(500);
    down('1', { repeat: true });
    expect(at()).toBe('c');
    up(' ');
    press('1');
    expect(at()).toBe('c');
    wait();
    press('1');
    expect(at()).toBe('d');
  });

  it('are drawn up to a limit, which is reported', () => {
    const choices = Array.from({ length: MAX_DRAWN_CHOICES + 5 }, (_, index) => ({ id: `c${index}`, text: `C${index}`, nextNodeId: null }));
    play({ talk: { ...TALK, nodes: [{ id: 'a', type: 'choice', choices }] } });
    start();
    expect(root.querySelectorAll('[role="group"] button')).toHaveLength(MAX_DRAWN_CHOICES);
    expect(report).toHaveBeenCalledOnce();
  });
});

describe('the end', () => {
  it('comes with Escape or Close, and gives the game its keys again', () => {
    play();
    start();
    press('Escape');
    next();
    expect([at(), box(), document.activeElement]).toEqual([null, null, game]);
    expect(escape).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    start();
    wait();
    tap(button('Close'));
    next();
    expect([at(), document.activeElement]).toEqual([null, game]);
  });

  it('the next Escape is for the game, also when a script starts the conversation again', () => {
    play();
    start();
    press('Escape');
    start();
    down('Escape', { repeat: true });
    expect([at(), escape.mock.calls.length]).toEqual(['a', 0]);
    press('Escape');
    expect([at(), escape.mock.calls.length]).toEqual(['a', 1]);
  });

  it('comes with the game, and the next one has the variables of its author again', () => {
    play();
    start();
    dialogue.setRuntimeVariable('talk', 'gold', 10);
    session.stop();
    next();
    expect([box(), at(), dialogue.get().runtimeVariables]).toEqual([null, null, {}]);
  });

  it('is not needed for a pause, which hides the box until the game goes on', () => {
    play();
    start();
    session.engineMode('paused');
    next();
    expect([box(), at()]).toEqual([null, 'a']);
    session.engineMode('play');
    next();
    expect(box()).not.toBeNull();
  });
});

describe('with other things on the page', () => {
  const MENU = screen('Menu', { blockInput: true, showOnStart: true, widgets: [createWidget('button', { id: 'one', config: { label: 'One' } }), createWidget('button', { id: 'two', config: { label: 'Two' } })] });

  it('has the keys above a menu, also above one that opens later, and gives them back to it', () => {
    play(undefined, [MENU, screen('Later', { blockInput: true, widgets: [createWidget('button', { id: 'three' })] })]);
    wait();
    const [, second] = root.querySelectorAll('button');
    second.focus();
    start();
    expect(document.activeElement).toBe(box());
    expect(second.closest('[inert]')).not.toBeNull();
    session.ui()!.screens.act('show', 'Later');
    next();
    expect(document.activeElement).toBe(box());
    session.ui()!.screens.act('hide', 'Later');
    next();
    press('Escape');
    next();
    expect(second.closest('[inert]')).toBeNull();
    expect(document.activeElement).toBe(second);
  });

  it('leaves someone alone who types beside the game', () => {
    play();
    const field = document.querySelector('input')!;
    field.focus();
    start();
    expect(document.activeElement).toBe(field);
    expect(down(' ').defaultPrevented).toBe(false);
    expect(at()).toBe('a');
    // A press on the box is a wish for its keys.
    wait();
    tap(box()!);
    expect(document.activeElement).toBe(box());
    field.focus();
    dialogue.endDialogue();
    next();
    expect(document.activeElement).toBe(field);
  });
});

it('shows the history when it is asked for', () => {
  play();
  start();
  wait();
  press('h');
  expect(button('History').getAttribute('aria-expanded')).toBe('true');
  const read = [...box()!.querySelectorAll('p')].find(({ textContent }) => textContent === 'Guard: Halt!')!;
  // The line is complete, so a tap beside it would go on.
  tap(read);
  expect(at()).toBe('a');
  tap(box()!);
  next();
  expect(box()!.textContent).toContain('Guard: Halt!Guard: Who goes there?');
});

it('ends a conversation that goes round without anything to show, and the game goes on', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  play({ talk: { ...TALK, nodes: [{ id: 'a', type: 'action', actions: [], next: 'a' }] } });
  start();
  expect([at(), box()]).toEqual([null, null]);
  expect(report).toHaveBeenCalledWith(expect.stringContaining('"Talk" stopped'));
  expect(session.ui()).not.toBeNull();
  vi.restoreAllMocks();
});
