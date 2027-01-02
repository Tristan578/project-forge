import type { useEditorStore } from '@/stores/editorStore';
import type { useChatStore } from '@/stores/chatStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_INTERACTION_MS } from '../constants';
import { save } from '../lib/saveScene';

test('visible Performance panel receives correlated real engine counts after edits and replacement [substituted: AI generation] @engine-smoke', {
  annotation: { type: 'substitution', description: 'AI generation' },
}, async ({ page, editor }) => {
  await editor.load();
  const count = page.getByTestId('performance-entity-count');
  await page.keyboard.press('Control+Shift+P');
  await expect(count).toBeVisible();
  const measuredCount = async () => {
    const value = (await count.textContent()) ?? '';
    return /^\d+$/.test(value) ? Number(value) : -1;
  };
  await expect.poll(measuredCount, { timeout: E2E_TIMEOUT_INTERACTION_MS }).toBeGreaterThanOrEqual(0);
  const before = await measuredCount();
  expect(await page.evaluate(() => window.__FORGE_DISPATCH?.('spawn_entity', {
    entityType: 'cube', name: 'Performance count fixture', id: 'performance_count_fixture',
  }))).toBe(true);
  expect(await page.evaluate(() => window.__FORGE_DISPATCH?.('spawn_entity', {
    entityType: 'cube', name: 'Performance count fixture 2', id: 'performance_count_fixture_2',
  }))).toBe(true);
  await expect.poll(measuredCount, { timeout: E2E_TIMEOUT_INTERACTION_MS }).toBeGreaterThanOrEqual(before + 2);
  const populated = await measuredCount();
  const saved = await save(page);
  // The native collector regression verifies the exact unavailable interval.
  // Here the real engine must eventually report a fresh count for the replacement,
  // not continue to show the outgoing measured scene.
  const accepted = await page.evaluate(() =>
    (window.__EDITOR_STORE as typeof useEditorStore).getState().newScene());
  expect(accepted).toBe(true);
  await expect.poll(() => page.evaluate(() =>
    'performance_count_fixture' in (window.__EDITOR_STORE as typeof useEditorStore).getState().sceneGraph.nodes
  )).toBe(false);
  await expect.poll(async () => {
    const current = await measuredCount();
    return current >= 0 && current < populated;
  }, { timeout: E2E_TIMEOUT_INTERACTION_MS }).toBe(true);
  const replacement = await measuredCount();
  expect(await page.evaluate(() => window.__FORGE_DISPATCH?.('spawn_entity', {
    entityType: 'cube', name: 'Fresh performance fixture', id: 'fresh_performance_fixture',
  }))).toBe(true);
  await expect.poll(measuredCount, { timeout: E2E_TIMEOUT_INTERACTION_MS }).toBeGreaterThan(replacement);
  // Load the previously exported populated scene via the ordinary store path.
  expect(await page.evaluate((json) =>
    (window.__EDITOR_STORE as typeof useEditorStore).getState().loadScene(json), saved)).toBe(true);
  await expect.poll(() => page.evaluate(() => {
    const nodes = (window.__EDITOR_STORE as typeof useEditorStore).getState().sceneGraph.nodes;
    return 'performance_count_fixture' in nodes && 'performance_count_fixture_2' in nodes
      && !('fresh_performance_fixture' in nodes);
  })).toBe(true);
  await expect.poll(measuredCount, { timeout: E2E_TIMEOUT_INTERACTION_MS }).toBe(populated);
  // Raw tracked commands bypass the ordinary scene action's operation revision.
  // The panel must still retire the populated snapshot and measure the raw replacement.
  const beforeRaw = await page.evaluate(() =>
    (window.__EDITOR_STORE as typeof useEditorStore).getState().sceneLoadCount);
  expect(await page.evaluate(() => window.__FORGE_DISPATCH?.('new_scene', {}))).toBe(true);
  await expect.poll(() => page.evaluate(() => {
    const state = (window.__EDITOR_STORE as typeof useEditorStore).getState();
    return state.sceneLoadCount;
  })).toBeGreaterThan(beforeRaw);
  await expect.poll(() => page.evaluate(() =>
    !('performance_count_fixture' in (window.__EDITOR_STORE as typeof useEditorStore).getState().sceneGraph.nodes)
  )).toBe(true);
  await expect.poll(async () => {
    const current = await measuredCount();
    return current >= 0 && current < populated;
  }, { timeout: E2E_TIMEOUT_INTERACTION_MS }).toBe(true);
  // The engine also supports the raw import_scene_json alias for load_scene.
  // It must retire the current snapshot and restore a fresh measured count.
  const beforeAlias = await page.evaluate(() =>
    (window.__EDITOR_STORE as typeof useEditorStore).getState().sceneLoadCount);
  expect(await page.evaluate(json => window.__FORGE_DISPATCH?.('import_scene_json', { json }), saved)).toBe(true);
  await expect.poll(() => page.evaluate(() =>
    (window.__EDITOR_STORE as typeof useEditorStore).getState().sceneLoadCount)).toBeGreaterThan(beforeAlias);
  await expect.poll(() => page.evaluate(() => {
    const nodes = (window.__EDITOR_STORE as typeof useEditorStore).getState().sceneGraph.nodes;
    return 'performance_count_fixture' in nodes && 'performance_count_fixture_2' in nodes;
  })).toBe(true);
  await expect.poll(measuredCount, { timeout: E2E_TIMEOUT_INTERACTION_MS }).toBe(populated);
  // Substitute only the model's proposed read-only tool call. The client
  // approval action, executor, correlation and WASM bridge all remain real.
  // The restored scene must have a positive page-aligned WASM heap reading.
  const tool = await page.evaluate(async () => {
    const chat = window.__CHAT_STORE as typeof useChatStore;
    const messageId = 'performance-heap-fixture';
    chat.setState((state) => ({
      messages: [...state.messages, {
        id: messageId,
        role: 'assistant',
        content: 'Read the current engine performance snapshot.',
        timestamp: Date.now(),
        toolCalls: [{
          id: 'performance-heap-tool',
          name: 'get_performance_stats',
          status: 'preview',
          undoable: false,
          input: {},
        }],
      }],
    }));
    await chat.getState().approveToolCalls(messageId);
    return chat.getState().messages.find((message) => message.id === messageId)?.toolCalls?.[0];
  });
  expect(tool?.status, tool?.error).toBe('success');
  const stats = (tool?.result as { stats: { wasmHeapSize: number; entityCount: number } } | undefined)?.stats;
  expect(stats?.entityCount).toBe(populated);
  expect(Number.isSafeInteger(stats?.wasmHeapSize)).toBe(true);
  expect(stats?.wasmHeapSize).toBeGreaterThanOrEqual(65536);
  expect((stats?.wasmHeapSize ?? -1) % 65536).toBe(0);
  await page.getByRole('button', { name: 'Close performance panel' }).click();
  await expect(count).not.toBeVisible();
});
