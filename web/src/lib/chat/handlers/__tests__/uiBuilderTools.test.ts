/** What the assistant builds with its tools, in the real store, read the way that Play reads it. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import { widgetValue } from '@/lib/gameUi/widgetValues';
import type { StateValue } from '@/lib/gameUi/values';
import type { ToolCallContext } from '../types';
import { gameplayHandlers } from '../gameplayHandlers';
import { uiBuilderHandlers } from '../uiBuilderHandlers';

const ctx = { store: { scenes: [] } } as unknown as ToolCallContext;
const call = async (tool: string, args: Record<string, unknown>) => uiBuilderHandlers[tool](args, ctx) as Promise<{ success: boolean; error?: string; result?: Record<string, string> }>;
const widget = () => useUIBuilderStore.getState().screens[0].widgets.at(-1)!;
const values: Record<string, StateValue> = { health: 30, on: true, coins: 7 };
const lookup = (key: string) => values[key];

beforeEach(async () => {
  useUIBuilderStore.getState().loadScreens(null);
  await call('create_ui_screen', { name: 'HUD' });
});

describe('set_ui_binding', () => {
  it.each([
    ['progress_bar', 'value', 'health', 30], ['slider', 'value', 'health', 30], ['toggle', 'checked', 'on', true], ['text', 'content', 'coins', '7'], ['button', 'label', 'coins', '7'],
  ])('makes a %s follow a value that is bound to "%s"', async (type, property, stateKey, shown) => {
    // By the names that the assistant has given, not only by their ids.
    await call('add_ui_widget', { screenId: 'HUD', type, name: 'it' });
    expect(await call('set_ui_binding', { screenId: 'HUD', widgetId: 'it', property, stateKey })).toMatchObject({ success: true });
    expect(widgetValue(widget(), lookup)).toBe(shown);
    await call('remove_ui_binding', { screenId: 'HUD', widgetId: 'it', property });
    expect(widgetValue(widget(), lookup)).not.toBe(shown);
  });

  it('binds the entries of a grid, and lets a slider change its value', async () => {
    await call('add_ui_widget', { screenId: 'HUD', type: 'grid', name: 'bag' });
    await call('set_ui_binding', { screenId: 'HUD', widgetId: 'bag', property: 'items', stateKey: 'items' });
    expect(widget().config).toMatchObject({ itemBinding: { stateKey: 'items', direction: 'read' } });
    await call('add_ui_widget', { screenId: 'HUD', type: 'slider', name: 'volume' });
    await call('set_ui_binding', { screenId: 'HUD', widgetId: 'volume', property: 'value', stateKey: 'volume' });
    expect(widget().config).toMatchObject({ valueBinding: { direction: 'read_write' } });
  });

  it('says what is wrong instead of reporting success for nothing', async () => {
    await call('add_ui_widget', { screenId: 'HUD', type: 'panel', name: 'back' });
    for (const [args, words] of [
      [{ screenId: 'Nope', widgetId: 'back', property: 'value' }, 'Screen not found'], [{ screenId: 'HUD', widgetId: 'nope', property: 'value' }, 'Widget not found'],
      [{ screenId: 'HUD', widgetId: 'back', property: 'value' }, 'A panel cannot follow'],
    ] as const) expect(await call('set_ui_binding', { ...args, stateKey: 'x' })).toMatchObject({ success: false, error: expect.stringContaining(words) });
  });
});

describe('the other tools', () => {
  it('ask for the id when several screens or widgets have the name', async () => {
    await call('create_ui_screen', { name: 'HUD' });
    const [first, second] = useUIBuilderStore.getState().screens;
    for (const id of [first.id, second.id]) {
      await call('add_ui_widget', { screenId: id, type: 'text', name: 'same' });
      await call('add_ui_widget', { screenId: id, type: 'text', name: 'same' });
    }
    const before = structuredClone(useUIBuilderStore.getState().screens);
    const place = { property: 'value', stateKey: 'x' };
    for (const [tool, args] of [['get_ui_screen', {}], ['update_ui_screen', { name: 'New' }], ['delete_ui_screen', {}], ['duplicate_ui_screen', {}], ['add_ui_widget', { type: 'text' }]] as const) {
      expect(await call(tool, { ...args, screenId: 'HUD' }), tool).toMatchObject({ success: false, error: expect.stringContaining(`2 screens are named "HUD". Use the id of the one you mean: ${first.id}, ${second.id}.`) });
    }
    for (const [tool, args] of [['get_ui_widget', {}], ['update_ui_widget', { x: 1 }], ['remove_ui_widget', {}], ['duplicate_ui_widget', {}], ['reorder_ui_widget', { direction: 'up' }], ['set_ui_binding', place], ['remove_ui_binding', place]] as const) {
      expect(await call(tool, { ...args, screenId: second.id, widgetId: 'same' }), tool).toMatchObject({ success: false, error: expect.stringContaining('2 widgets are named "same"') });
    }
    expect(useUIBuilderStore.getState().screens).toEqual(before);
    expect(await call('get_ui_screen', { screenId: second.id })).toMatchObject({ success: true, result: { id: second.id } });
  });

  it('let new health of the player end the game once there is a screen for that, and that of an enemy come back', async () => {
    const addGameComponent = vi.fn();
    const store = { addGameComponent, allGameComponents: { hero: [{ type: 'characterController' }] }, activeSceneId: 'one' };
    const add = (properties?: object, entityId = 'hero') => gameplayHandlers.add_game_component({ entityId, componentType: 'health', properties }, { store } as unknown as ToolCallContext);
    await add();
    await call('create_ui_screen', { name: 'Lost', preset: 'game_over' });
    await add({ maxHp: 5 });
    await add({ respawnOnDeath: true });
    await add({}, 'enemy');
    expect(addGameComponent.mock.calls.map(([, { health }]) => health.respawnOnDeath)).toEqual([true, false, true, true]);
  });

  it('make end screens that open on their own', async () => {
    await call('create_ui_screen', { name: 'Won', preset: 'victory' });
    await call('create_ui_screen', { name: 'Lost', preset: 'game_over' });
    await call('create_ui_screen', { name: 'Own', showOnWin: true });
    await call('update_ui_screen', { screenId: 'Lost', showOnNoHealth: false });
    expect(useUIBuilderStore.getState().screens.slice(1)).toMatchObject([{ showOnWin: true, blockInput: true }, { showOnNoHealth: false }, { showOnWin: true }]);
  });

  it('find screens and widgets by name, and keep the settings that are not named', async () => {
    await call('add_ui_widget', { screenId: 'HUD', type: 'button', name: 'buy', config: { label: 'Buy' } });
    expect(widget().config).toMatchObject({ label: 'Buy', action: { type: 'none' }, hoverStyle: { opacity: 0.8 } });
    await call('update_ui_widget', { screenId: 'HUD', widgetId: 'buy', config: { action: { type: 'call_function', functionName: 'buy' } } });
    expect(widget().config).toMatchObject({ label: 'Buy', action: { type: 'call_function', functionName: 'buy' } });
    await call('update_ui_screen', { screenId: 'HUD', pausesGame: true, blockInput: true });
    expect(useUIBuilderStore.getState().screens[0]).toMatchObject({ pausesGame: true, blockInput: true });
    for (const [tool, args] of [['add_ui_widget', { type: 'text' }], ['update_ui_widget', { widgetId: 'buy' }], ['update_ui_screen', {}],
      ['delete_ui_screen', {}], ['remove_ui_widget', { widgetId: 'buy' }], ['duplicate_ui_screen', {}], ['duplicate_ui_widget', { widgetId: 'buy' }], ['reorder_ui_widget', { widgetId: 'buy', direction: 'up' }]] as const) {
      expect(await call(tool, { ...args, screenId: 'Nope' })).toMatchObject({ success: false });
    }
    expect(await call('remove_ui_widget', { screenId: 'HUD', widgetId: 'nope' })).toMatchObject({ success: false });
    expect(await call('remove_ui_widget', { screenId: 'HUD', widgetId: 'buy' })).toMatchObject({ success: true });
    expect(useUIBuilderStore.getState().screens[0].widgets).toEqual([]);
    expect(await call('delete_ui_screen', { screenId: 'HUD' })).toMatchObject({ success: true });
    expect(useUIBuilderStore.getState().screens).toEqual([]);
  });
});
