import type { useEditorStore } from '@/stores/editorStore';
import type { useChatStore } from '@/stores/chatStore';
import { test, expect } from '../fixtures/editor.fixture';
import { E2E_TIMEOUT_INTERACTION_MS } from '../constants';

type Store = typeof useEditorStore;
type Probe = { sources: AudioBufferSourceNode[]; stops: AudioBufferSourceNode[]; ended: AudioBufferSourceNode[] };
type ProbeWindow = Window & { __audioLifecycleProbe?: Probe };
const soon = { timeout: E2E_TIMEOUT_INTERACTION_MS };

// A quarter-second isolated PCM test signal, not a media asset or song. Use
// real WAV decoding and a looping source so natural completion cannot pass Stop.
function testSignal(): string {
  const rate = 8000, frames = 2000;
  const bytes = Buffer.alloc(44 + frames * 2);
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVE', 8);
  bytes.write('fmt ', 12); bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22); bytes.writeUInt32LE(rate, 24); bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(frames * 2, 40);
  for (let i = 0; i < frames; i++) bytes.writeInt16LE(Math.round(160 * Math.sin(2 * Math.PI * 160 * i / rate)), 44 + 2 * i);
  return bytes.toString('base64');
}

test('real autoplay audio survives Pause/Resume and ends on Stop without selection @engine-smoke', async ({ page, editor }) => {
  await page.addInitScript(() => {
    const probe: Probe = { sources: [], stops: [], ended: [] };
    (window as ProbeWindow).__audioLifecycleProbe = probe;
    const isSignal = (source: AudioBufferSourceNode) => source.loop && Math.abs((source.buffer?.duration ?? 0) - 0.25) < 0.001;
    const nativeStart = AudioBufferSourceNode.prototype.start;
    const nativeStop = AudioBufferSourceNode.prototype.stop;
    AudioBufferSourceNode.prototype.start = function(this: AudioBufferSourceNode, ...args: Parameters<AudioBufferSourceNode['start']>) {
      // The native methods still execute against the real Web Audio graph.
      nativeStart.apply(this, args);
      if (isSignal(this)) {
        probe.sources.push(this);
        this.addEventListener('ended', () => { probe.ended.push(this); }, { once: true });
      }
    };
    AudioBufferSourceNode.prototype.stop = function(this: AudioBufferSourceNode, ...args: Parameters<AudioBufferSourceNode['stop']>) {
      nativeStop.apply(this, args);
      if (isSignal(this)) probe.stops.push(this);
    };
  });
  await editor.load();
  const assetName = 'lifecycle-probe.wav';
  const entityId = await page.evaluate(({ name, wav }) => {
    const store = (window.__EDITOR_STORE as Store).getState();
    if (!store.setCompletionMode('sandbox').ok) throw new Error('The scene did not become a sandbox');
    const id = store.spawnEntity('cube', 'Autoplay probe', [0, 2, 0]);
    if (!id) throw new Error('The engine did not spawn the probe');
    store.importAudio(wav, name);
    return id;
  }, { name: assetName, wav: testSignal() });
  const imported = () => page.evaluate(name => Object.values((window.__EDITOR_STORE as Store).getState().assetRegistry)
    .find(asset => asset.kind === 'audio' && asset.name === name)?.id ?? null, assetName);
  await expect.poll(imported, soon).not.toBeNull();
  const assetId = (await imported())!;
  await expect.poll(() => page.evaluate(id => Object.hasOwn((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes, id), entityId), soon).toBe(true);
  await page.evaluate(({ id, asset }) => {
    const store = (window.__EDITOR_STORE as Store).getState();
    store.setAudio(id, { assetId: asset, volume: 0.2, pitch: 1, loopAudio: true, spatial: false,
      maxDistance: 50, refDistance: 1, rolloffFactor: 1, autoplay: true });
    store.clearSelection();
  }, { id: entityId, asset: assetId });
  await expect.poll(() => page.evaluate(id => {
    const store = (window.__EDITOR_STORE as Store).getState();
    return { autoplay: store.entityAudio[id]?.autoplay, selected: store.primaryId };
  }, entityId), soon).toEqual({ autoplay: true, selected: null });

  const snapshot = () => page.evaluate(() => {
    const probe = (window as ProbeWindow).__audioLifecycleProbe;
    if (!probe) throw new Error('Native audio probe was not initialized');
    const context = probe.sources.at(-1)?.context;
    return { starts: probe.sources.length, stops: probe.stops.length, ended: probe.ended.length,
      context: context?.state ?? null, time: context?.currentTime ?? 0,
      rate: probe.sources.at(-1)?.playbackRate.value ?? null };
  });
  const mode = () => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().engineMode);
  const play = page.getByTestId('play-controls-play');
  const controls = play.locator('xpath=..');
  const pause = controls.getByRole('button', { name: 'Pause', exact: true });
  const stop = controls.getByRole('button', { name: 'Stop', exact: true });
  expect((await snapshot()).starts).toBe(0);

  await play.click();
  await expect.poll(mode, soon).toBe('play');
  await expect.poll(async () => (await snapshot()).starts, soon).toBe(1);
  await expect.poll(async () => (await snapshot()).context, soon).toBe('running');
  const playingTime = (await snapshot()).time;
  await expect.poll(async () => (await snapshot()).time, soon).toBeGreaterThan(playingTime);

  // The same set_audio command used by forge.audio.setVolume/setPitch must
  // deliver a real engine AUDIO_CHANGED for an unselected entity, without
  // recreating its native WebAudio source or stopping the authored loop.
  await page.evaluate(id => (window.__EDITOR_STORE as Store).getState().setAudio(id, { volume: 0.05, pitch: 1.5 }), entityId);
  const audioLevels = () => page.evaluate(id => {
    const store = (window.__EDITOR_STORE as Store).getState();
    return { volume: store.entityAudio[id]?.volume, pitch: store.entityAudio[id]?.pitch, selected: store.primaryId };
  }, entityId);
  await expect.poll(audioLevels, soon).toMatchObject({ pitch: 1.5, selected: null });
  expect((await audioLevels()).volume).toBeCloseTo(0.05, 5);
  await expect.poll(async () => (await snapshot()).rate, soon).toBe(1.5);
  expect((await snapshot()).starts).toBe(1);
  expect((await snapshot()).stops).toBe(0);

  await pause.click();
  await expect.poll(mode, soon).toBe('paused');
  await expect.poll(async () => (await snapshot()).context, soon).toBe('suspended');
  const held = await snapshot();
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))));
  expect(await snapshot()).toEqual(held);
  expect({ starts: held.starts, stops: held.stops, ended: held.ended }).toEqual({ starts: 1, stops: 0, ended: 0 });

  await play.click(); // real Resume control
  await expect.poll(mode, soon).toBe('play');
  await expect.poll(async () => (await snapshot()).context, soon).toBe('running');
  await expect.poll(async () => (await snapshot()).time, soon).toBeGreaterThan(held.time);
  expect((await snapshot()).starts).toBe(1);
  expect((await snapshot()).stops).toBe(0);

  await stop.click();
  await expect.poll(mode, soon).toBe('edit');
  await expect.poll(async () => (await snapshot()).stops, soon).toBe(1);
  await expect.poll(async () => (await snapshot()).ended, soon).toBe(1);
  expect((await snapshot()).starts).toBe(1);
  await expect.poll(audioLevels, soon).toMatchObject({ pitch: 1, selected: null });
  expect((await audioLevels()).volume).toBeCloseTo(0.2, 5);

  await play.click();
  await expect.poll(mode, soon).toBe('play');
  await expect.poll(async () => (await snapshot()).starts, soon).toBe(2);
  expect((await snapshot()).rate).toBe(1);
  await stop.click();
  await expect.poll(mode, soon).toBe('edit');
  await expect.poll(async () => (await snapshot()).ended, soon).toBe(2);
  expect((await snapshot()).stops).toBe(2);

  // A real author scene replacement ends the old session before the engine's
  // asynchronous Stop acknowledgement. No selection or manual Stop here.
  await play.click();
  await expect.poll(mode, soon).toBe('play');
  await expect.poll(async () => (await snapshot()).starts, soon).toBe(3);
  const priorScene = await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().sceneLoadCount);
  expect(await page.evaluate(() => (window.__EDITOR_STORE as Store).getState().newScene({ completionMode: 'sandbox' }))).toBe(true);
  await expect.poll(() => page.evaluate(() => (window.__EDITOR_STORE as Store).getState().sceneLoadCount), soon).toBeGreaterThan(priorScene);
  await expect.poll(mode, soon).toBe('edit');
  await expect.poll(async () => (await snapshot()).ended, soon).toBe(3);
  expect((await snapshot()).stops).toBe(3);

  // new_scene clears the engine asset registry; import an independent signal
  // under a new name rather than assume the previous asset remains registered.
  const nextName = 'replacement-lifecycle-probe.wav';
  const nextId = await page.evaluate(({ name, wav }) => {
    const store = (window.__EDITOR_STORE as Store).getState();
    const id = store.spawnEntity('cube', 'New scene autoplay probe', [0, 2, 0]);
    if (!id) throw new Error('The replacement scene did not spawn an entity');
    store.importAudio(wav, name);
    return id;
  }, { name: nextName, wav: testSignal() });
  const nextAsset = () => page.evaluate(name => Object.values((window.__EDITOR_STORE as Store).getState().assetRegistry)
    .find(asset => asset.kind === 'audio' && asset.name === name)?.id ?? null, nextName);
  await expect.poll(nextAsset, soon).not.toBeNull();
  const nextAssetId = (await nextAsset())!;
  await expect.poll(() => page.evaluate(id => Object.hasOwn((window.__EDITOR_STORE as Store).getState().sceneGraph.nodes, id), nextId), soon).toBe(true);
  await page.evaluate(({ id, asset }) => {
    const store = (window.__EDITOR_STORE as Store).getState();
    store.setAudio(id, { assetId: asset, volume: 0.2, pitch: 1, loopAudio: true,
      spatial: false, maxDistance: 50, refDistance: 1, rolloffFactor: 1, autoplay: true });
    store.clearSelection();
  }, { id: nextId, asset: nextAssetId });
  await expect.poll(() => page.evaluate(id => {
    const store = (window.__EDITOR_STORE as Store).getState();
    return store.entityAudio[id]?.autoplay === true && Object.hasOwn(store.sceneGraph.nodes, id);
  }, nextId), soon).toBe(true);
  await play.click();
  await expect.poll(mode, soon).toBe('play');
  await expect.poll(async () => (await snapshot()).starts, soon).toBe(4);

  // Exercise a genuine Next client-side router transition, not page.goto or a
  // full reload (which would discard the WebAudio context independently).
  // Opening the token dialog is a local fixture; no account or payment call.
  await page.evaluate(() => (window.__CHAT_STORE as typeof useChatStore).getState().setShowTokenDepletedModal(true));
  await page.getByTestId('upgrade-plan-button').click();
  await expect(page).toHaveURL(/\/pricing(?:\?|$)/);
  await expect.poll(async () => (await snapshot()).ended, soon).toBe(4);
  expect((await snapshot()).starts).toBe(4);
  expect((await snapshot()).stops).toBe(4);
});
