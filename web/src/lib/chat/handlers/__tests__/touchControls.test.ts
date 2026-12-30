// @vitest-environment jsdom
/** The assistant chooses the controls on a phone, through the real executor and the real store (#10632). */
import { beforeEach, expect, it, vi } from 'vitest';
import { executeToolCall } from '@/lib/chat/executor';
import { DEFAULT_TOUCH_CONFIG } from '@/lib/play/touchLayout';
import { setCommandDispatcher, useEditorStore } from '@/stores/editorStore';

const config = () => useEditorStore.getState().mobileTouchConfig;
const call = (args: Record<string, unknown>) => executeToolCall('set_touch_controls', args, useEditorStore.getState());
const digital = (actionName: string, player?: number) => ({ actionName, actionType: 'digital' as const, sources: ['KeyE'], player });

beforeEach(() => {
  setCommandDispatcher(vi.fn(() => ({ success: true })));
  useEditorStore.setState({ mobileTouchConfig: DEFAULT_TOUCH_CONFIG, inputBindings: [digital('jump'), digital('fire'), digital('second', 1)], sceneModified: false });
});

it('changes only what it is given, as the panel does', async () => {
  const answer = await call({ stick: 'right', buttons: ['fire', 'jump'], size: 80 });
  expect(answer).toMatchObject({ success: true, result: { enabled: true, stick: 'right', buttons: ['fire', 'jump'], size: 80, opacity: 1 } });
  expect(config()).toEqual({ ...DEFAULT_TOUCH_CONFIG, stick: 'right', buttons: ['fire', 'jump'], size: 80 });
  expect(useEditorStore.getState().sceneModified).toBe(true);
  await call({ automaticButtons: true, enabled: false });
  expect(config()).toEqual({ ...DEFAULT_TOUCH_CONFIG, enabled: false, stick: 'right', size: 80 });
});

it('reports the controls without a change', async () => {
  expect(await call({})).toMatchObject({ success: true, result: { enabled: true, stick: 'left', buttons: 'automatic', size: 64 } });
  expect(useEditorStore.getState().sceneModified).toBe(false);
});

it.each([
  ['an action that no key is bound to', { buttons: ['jump', 'fly'] }, /"fly".*Bound actions: jump, fire\./],
  ['an action of the second player', { buttons: ['second'] }, /"second"/],
  ['two answers to one question', { buttons: ['jump'], automaticButtons: true }, /not both/],
  ['a button that a thumb misses', { size: 20 }, /size/],
])('refuses %s, and changes nothing', async (_what, args, reason) => {
  const answer = await call({ enabled: false, ...args });
  expect(answer.success).toBe(false);
  expect(answer.error).toMatch(reason);
  expect(config()).toEqual(DEFAULT_TOUCH_CONFIG);
});
