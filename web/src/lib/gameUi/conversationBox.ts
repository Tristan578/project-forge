/**
 * The box in which a conversation is held, over the menus and HUDs of a running game. Plain
 * DOM calls, for the editor's Play and for published games.
 *
 * The words come from a stranger, and scripts can change the conversation many times in a
 * frame. So they are only ever set as text, and drawn once for each frame of the browser.
 */
import type { DialogueRuntime } from '@/lib/dialogue/runtime';
import { getTree, type DialogueNode } from '@/lib/dialogue/trees';
import type { GameSession } from '@/lib/gameSession/gameSession';
import { createMenuInput } from './menuInput';
import { fill } from './uiViews';
import { MAX_DRAWN_TEXT } from './values';

const LETTER_MS = 30;
/** A longer line shows more letters at a time, so that none takes much more than this many steps. */
const MAX_STEPS = 200;
/** More answers than this are left out. */
export const MAX_DRAWN_CHOICES = 100;
/** How long after Escape has closed a conversation the next Escape is for the game. */
export const ESCAPE_AGAIN_MS = 1000;

export interface ConversationBoxHost {
  /** An element that covers the game. The box is its last child. */
  root: HTMLElement;
  /** What the game is drawn on. */
  game: HTMLElement;
  session: Pick<GameSession, 'conversation' | 'onChange' | 'report'>;
  /** Escape, soon after another one has closed a conversation. A script can start it again each time. */
  escape: () => boolean;
  /** It opens, and the menus below get no keys. */
  opened: () => void;
  /** It has closed, and the game has the focus. */
  closed: () => void;
}

export interface ConversationBox {
  isOpen: () => boolean;
  setInsets: (insets: { top: number; right: number; bottom: number; left: number }) => void;
  destroy: () => void;
}

export function createConversationBox({ root, game, session, escape, opened, closed }: ConversationBoxHost): ConversationBox {
  const page = root.ownerDocument;
  const view = page.defaultView!;
  const make = (tag: string, css: Partial<CSSStyleDeclaration> = {}, ...children: Node[]): HTMLElement => {
    const element = page.createElement(tag);
    Object.assign(element.style, css);
    element.append(...children);
    return element;
  };
  const button = (label: string, press: ((event: MouseEvent) => void) | null, css: Partial<CSSStyleDeclaration> = {}) => {
    const element = make('button', {
      minHeight: '44px', padding: '0 12px', border: '1px solid #52525b', borderRadius: '6px', background: '#27272a', color: '#fafafa',
      font: 'inherit', cursor: 'pointer', touchAction: 'manipulation', outlineOffset: '2px', ...css,
    }) as HTMLButtonElement;
    element.type = 'button';
    element.textContent = label;
    element.addEventListener('focus', () => { element.style.outline = element.matches(':focus-visible') ? '2px solid #a78bfa' : 'none'; });
    element.addEventListener('blur', () => { element.style.outline = 'none'; });
    if (press) {
      element.addEventListener('click', (event) => {
        // A press beside the buttons goes on with the conversation.
        event.stopPropagation();
        if (input.accepts()) press(event);
      });
    }
    return element;
  };

  // --- The elements ----------------------------------------------------------

  const speaker = make('p', { margin: '0 0 4px', color: '#93c5fd', fontWeight: '600', overflowWrap: 'anywhere' });
  const shown = make('span');
  /** The rest of the line keeps its place, so that nothing moves while the letters appear. */
  const rest = make('span', { visibility: 'hidden' });
  const line = make('p', { margin: '0', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }, shown, rest);
  const choices = make('div', { display: 'none', flexDirection: 'column', gap: '8px', marginTop: '8px', outline: 'none' });
  choices.setAttribute('role', 'group');
  choices.tabIndex = -1;
  const history = make('div', { display: 'none', marginBottom: '8px', paddingBottom: '8px', borderBottom: '1px solid #3f3f46', color: '#d4d4d8' });
  // Whoever reads it, or scrolls with a tap, does not go on.
  history.addEventListener('click', (event) => event.stopPropagation());
  const words = make('div', { overflowY: 'auto', minHeight: '0', padding: '12px 16px' }, history, speaker, line, choices);
  // Screen readers hear these from `spoken` and from the name of the group: once, and whole.
  for (const element of [speaker, line]) element.setAttribute('aria-hidden', 'true');

  const onHistory = () => {
    const isShown = history.style.display === 'none';
    history.style.display = isShown ? 'block' : 'none';
    historyButton.setAttribute('aria-expanded', String(isShown));
    if (isShown) fillHistory();
  };
  const historyButton = button('History', onHistory);
  historyButton.setAttribute('aria-expanded', 'false');
  const closeButton = button('Close', () => session.conversation()?.endDialogue());
  // Its press goes on, as one anywhere else does.
  const continueButton = button('Continue', null, { marginLeft: 'auto', borderColor: '#60a5fa' });
  const box = make(
    'div',
    {
      position: 'absolute', left: '0', right: '0', bottom: '16px', margin: '0 auto', width: 'min(600px, calc(100% - 16px))', maxHeight: 'calc(100% - 32px)',
      boxSizing: 'border-box', display: 'flex', flexDirection: 'column', border: '1px solid #52525b', borderRadius: '8px',
      background: 'rgba(24, 24, 27, 0.96)', color: '#fafafa', font: '16px/1.5 system-ui, sans-serif', textAlign: 'left', outline: 'none',
    },
    words,
    make('div', { display: 'flex', flexShrink: '0', gap: '8px', padding: '8px 16px', borderTop: '1px solid #3f3f46' }, historyButton, closeButton, continueButton),
  );
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-label', 'Conversation');
  box.tabIndex = -1;
  // Always there, because a screen reader says only what comes into a part that it knows.
  const spoken = make('div', { position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clipPath: 'inset(50%)' });
  spoken.setAttribute('aria-live', 'polite');
  const safe = make('div', { ...fill });
  /** It covers the game while the box is open, so that a tap anywhere goes on. */
  const layer = make('div', { ...fill, pointerEvents: 'none', userSelect: 'none', touchAction: 'manipulation' }, spoken, safe);
  layer.dataset.conversation = '';
  root.append(layer);

  // --- The state of the box --------------------------------------------------

  let isOpen = false;
  /** What the runtime has made for the line or the choices that are shown. */
  let step: unknown = null;
  let isChoice = false;
  let letters: string[] = [];
  let visible = 0;
  let typing: ReturnType<typeof setInterval> | undefined;
  let frame = 0;
  let closedByEscape = -Infinity;

  const nodeOf = (talk: DialogueRuntime): DialogueNode | undefined => {
    const { runtime: { activeTreeId, currentNodeId }, dialogueTrees } = talk.get();
    return activeTreeId === null ? undefined : getTree(dialogueTrees, activeTreeId)?.nodes.find(({ id }) => id === currentNodeId);
  };
  const scrolls = () => words.scrollHeight > words.clientHeight;
  const input = createMenuInput({
    root: layer, game,
    menu: () => (isOpen ? box : null),
    controls: () => [
      ...(words.tabIndex === 0 ? [words] : []), ...choices.querySelectorAll('button'), historyButton, closeButton, ...(isChoice ? [] : [continueButton]),
    ],
    startAt: () => (isChoice ? choices : box),
    mayTakeFocusFrom: (element) => root.contains(element),
    escape: () => {
      if (performance.now() - closedByEscape < ESCAPE_AGAIN_MS) return escape();
      closedByEscape = performance.now();
      session.conversation()?.endDialogue();
      return true;
    },
  });

  /** Complete the line, or go on when it is. */
  const goOn = () => {
    const talk = session.conversation();
    if (!talk || !isOpen || !input.accepts() || nodeOf(talk)?.type !== 'text') return;
    if (talk.get().runtime.typewriterComplete) talk.advanceDialogue();
    else talk.skipTypewriter();
  };
  layer.addEventListener('click', goOn);
  // From a field beside the game, or when the game was not on show as the box opened.
  layer.addEventListener('pointerdown', () => {
    if (isOpen && !box.contains(page.activeElement)) (isChoice ? choices : box).focus({ preventScroll: true });
  });
  layer.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
    const isButton = (event.target as Element).closest('button') !== null;
    if ((event.key === 'Enter' || event.key === ' ') && !isButton) {
      event.preventDefault();
      if (!event.repeat) goOn();
    } else if (!event.repeat && event.key.toLowerCase() === 'h') onHistory();
    else if (!event.repeat && isChoice && /^[1-9]$/.test(event.key)) choices.querySelectorAll('button')[Number(event.key) - 1]?.click();
  });

  // --- Drawing ---------------------------------------------------------------

  const cut = (text: unknown) => (typeof text === 'string' ? text.slice(0, MAX_DRAWN_TEXT) : '');
  const say = (text: string) => spoken.replaceChildren(...(text === '' ? [] : [make('p', {}, page.createTextNode(text))]));

  function fillHistory() {
    const lines = session.conversation()?.get().runtime.history ?? [];
    let left = MAX_DRAWN_TEXT;
    const made: Node[] = [];
    // The last ones, when they are too long to show them all.
    for (const entry of [...lines].reverse()) {
      const text = `${cut(entry.speaker)}: ${cut(entry.text)}`;
      left -= text.length;
      if (left < 0 && made.length > 0) break;
      made.unshift(make('p', { margin: '0 0 4px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }, page.createTextNode(text)));
    }
    history.replaceChildren(...made);
  }

  const stopTyping = () => {
    clearInterval(typing);
    typing = undefined;
  };
  const showLetters = (count: number) => {
    visible = Math.min(count, letters.length);
    shown.textContent = letters.slice(0, visible).join('');
    rest.textContent = letters.slice(visible).join('');
  };
  const type = () => {
    if (view.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return void session.conversation()?.skipTypewriter();
    typing ??= setInterval(() => {
      showLetters(visible + Math.ceil(letters.length / MAX_STEPS));
      if (visible < letters.length) return;
      stopTyping();
      session.conversation()?.skipTypewriter();
    }, LETTER_MS);
  };

  const showStep = (talk: DialogueRuntime, node: DialogueNode | undefined) => {
    const { runtime } = talk.get();
    stopTyping();
    isChoice = node?.type === 'choice';
    const last = runtime.history.at(-1);
    const name = cut(node?.type === 'text' ? last?.speaker : node?.type === 'choice' ? node.speaker : '');
    const text = node?.type === 'text' ? cut(last?.text) : node?.type === 'choice' ? cut(node.text) : "This conversation can't continue. Close it to go on with the game.";
    const whole = [name, text].filter((part) => part !== '').join(': ');
    speaker.textContent = name;
    speaker.style.display = name === '' ? 'none' : 'block';
    line.style.display = text === '' ? 'none' : 'block';
    letters = Array.from(text);
    showLetters(node?.type === 'text' ? 0 : letters.length);
    continueButton.style.display = node?.type === 'text' ? 'block' : 'none';
    choices.style.display = isChoice ? 'flex' : 'none';
    const answers = isChoice ? runtime.currentChoices : [];
    if (answers.length > MAX_DRAWN_CHOICES) session.report(`A conversation shows up to ${MAX_DRAWN_CHOICES} choices at once. The others are left out.`);
    // One of these had it, and goes away.
    if (choices.contains(page.activeElement)) box.focus({ preventScroll: true });
    choices.replaceChildren(...answers.slice(0, MAX_DRAWN_CHOICES).map(({ id, text: answer }, index) => button(
      `${index < 9 ? `${index + 1}. ` : ''}${cut(answer)}`,
      () => session.conversation()?.selectChoice(id),
      { padding: '8px 12px', textAlign: 'left', flexShrink: '0', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' },
    )));
    choices.setAttribute('aria-label', whole === '' ? 'Your answer' : whole);
    // The focus goes to the group, which says its name.
    say(isChoice ? '' : whole);
    if (history.style.display !== 'none') fillHistory();
    words.scrollTop = 0;
  };

  function draw() {
    frame = 0;
    const talk = session.conversation();
    if (!talk) {
      if (!isOpen) return;
      isOpen = false;
      stopTyping();
      box.remove();
      layer.style.pointerEvents = 'none';
      say('');
      input.menuChanged(false);
      closed();
      return;
    }
    const node = nodeOf(talk);
    const { runtime } = talk.get();
    // The runtime makes new ones for each line and each question, also for one that comes again.
    const next = node?.type === 'choice' ? runtime.currentChoices : runtime.history;
    const isNew = next !== step;
    const opens = !isOpen;
    if (opens) {
      opened();
      isOpen = true;
      safe.append(box);
      layer.style.pointerEvents = 'auto';
    }
    if (isNew) {
      step = next;
      showStep(talk, node);
    }
    // The words first, because the focus goes to what is shown.
    if (opens || (isNew && isChoice)) input.menuChanged(false);
    words.tabIndex = scrolls() ? 0 : -1;
    if (node?.type !== 'text') return;
    if (runtime.typewriterComplete) {
      stopTyping();
      showLetters(letters.length);
    } else type();
  }
  const request = () => {
    if (frame === 0) frame = view.requestAnimationFrame(draw);
  };
  const stopListening = session.onChange(request);
  request();

  return {
    isOpen: () => isOpen,
    setInsets: ({ top, right, bottom, left }) => { safe.style.inset = `${top}px ${right}px ${bottom}px ${left}px`; safe.style.width = safe.style.height = 'auto'; },
    destroy: () => {
      stopListening();
      stopTyping();
      view.cancelAnimationFrame(frame);
      input.destroy();
      layer.remove();
    },
  };
}
