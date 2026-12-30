// @vitest-environment jsdom
/** A game in Play in the language that the author has chosen, from the stores to what is drawn. */
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { extractTranslatableStrings } from '@/lib/i18n/gameLocalization';
import { localizationHandlers } from '@/lib/chat/handlers/localizationHandlers';
import { useScriptRunner } from '@/lib/scripting/useScriptRunner';
import { useDialogueStore } from '@/stores/dialogueStore';
import { useEditorStore } from '@/stores/editorStore';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import type { UIWidget, WidgetType } from '@/stores/uiBuilderTypes';
import { GameUi } from '../GameUi';

const engine = { handle_command: () => ({ success: true }) } as never;
function Editor() {
  useScriptRunner({ wasmModule: engine });
  return <><canvas id="c" tabIndex={0} /><GameUi canvasId="c" /></>;
}
const next = (ms = 20) => act(() => { vi.advanceTimersByTime(ms); });
const authored = () => JSON.stringify([useUIBuilderStore.getState().serialize(), useDialogueStore.getState().dialogueTrees]);
let talk: string;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('CSS', { supports: () => true });
  const ui = useUIBuilderStore.getState();
  ui.loadScreens(null);
  const hud = ui.createScreen('HUD');
  ui.updateScreen(hud, { showOnStart: true });
  const add = (type: WidgetType, config: object) => {
    const id = ui.addWidget(hud, type);
    const widget = useUIBuilderStore.getState().screens[0].widgets.find((made) => made.id === id)!;
    ui.updateWidget(hud, id, { config: { ...widget.config, ...config } } as Partial<UIWidget>);
  };
  add('text', { content: 'Lives' });
  add('button', { label: 'Bag' });
  add('toggle', { onLabel: 'Sound on', offLabel: 'Sound off' });
  talk = useDialogueStore.getState().addTree('Talk', 'Hello');
  const start = useDialogueStore.getState().dialogueTrees[talk].startNodeId;
  useDialogueStore.getState().addNode(talk, { id: 'ask', type: 'choice', speaker: 'Guide', text: 'Ready?', choices: [{ id: 'yes', text: 'Yes', nextNodeId: null }, { id: 'no', text: 'No', nextNodeId: null }] });
  useDialogueStore.getState().updateNode(talk, start, { speaker: 'Guide', next: 'ask' });
  useEditorStore.setState({ engineMode: 'edit', locales: {}, previewLocale: null });
});
afterEach(() => {
  act(() => useEditorStore.setState({ engineMode: 'edit', locales: {}, previewLocale: null }));
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('shows menus and conversations in the chosen language, and in the original where a translation is missing', async () => {
  const found = await localizationHandlers.extract_translatable_strings({}, { store: useEditorStore.getState(), dispatchCommand: vi.fn() });
  const { strings } = found.result as { strings: ReturnType<typeof extractTranslatableStrings> };
  // As the translation route answers, but it knows no word for "No".
  const translations = Object.fromEntries(strings.filter(({ text }) => text !== 'No').map(({ id, text }) => [id, `fr:${text}`]));
  useEditorStore.setState({ locales: { fr: { locale: 'fr', translations } }, previewLocale: 'fr' });
  const before = authored();
  render(<Editor />);
  act(() => useEditorStore.setState({ engineMode: 'play' }));
  next();
  const shown = () => screen.getByTestId('game-ui').textContent;
  expect(shown()).toContain('fr:Lives');
  expect(screen.getByRole('button', { name: 'fr:Bag' })).toBeDefined();
  expect(shown()).toContain('fr:Sound off');

  act(() => useDialogueStore.getState().startDialogue(talk));
  next(5000);
  const box = screen.getByRole('dialog', { name: 'Conversation' });
  expect(box.textContent).toContain('fr:Hello');
  expect(box.textContent).toContain('fr:Guide');
  act(() => useDialogueStore.getState().advanceDialogue());
  next();
  expect(box.textContent).toContain('fr:Ready?');
  expect([...box.querySelectorAll('[role=group] button')].map((answer) => answer.textContent)).toEqual([expect.stringContaining('fr:Yes'), expect.stringMatching(/No$/)]);
  // Nothing of it is an edit.
  expect(authored()).toBe(before);
});

it('shows the original once no language is chosen', () => {
  useEditorStore.setState({ locales: { fr: { locale: 'fr', translations: { [`dialogue.${talk}.${useDialogueStore.getState().dialogueTrees[talk].startNodeId}.text`]: 'Bonjour' } } }, previewLocale: 'fr' });
  render(<Editor />);
  act(() => useEditorStore.setState({ previewLocale: null }));
  act(() => useEditorStore.setState({ engineMode: 'play' }));
  act(() => useDialogueStore.getState().startDialogue(talk));
  next(5000);
  expect(screen.getByRole('dialog', { name: 'Conversation' }).textContent).toContain('Hello');
});
