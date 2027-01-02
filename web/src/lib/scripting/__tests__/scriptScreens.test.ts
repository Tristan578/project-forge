/** `forge.ui` and `forge.state` in the real worker module, up to the messages it posts. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { describeScreens, keysOfScreens } from '@/lib/gameUi/widgetValues';
import { createWidget } from '@/stores/uiBuilderPresets';
import type { UIScreen } from '@/stores/uiBuilderTypes';

type Message = Record<string, unknown> & { type: string };

const read = (stateKey: string) => ({ stateKey, direction: 'read_write', transform: null });
const SCREENS = [
  { id: 'hud', name: 'HUD', sceneIds: null, visible: true, widgets: [
    createWidget('text', { id: 't', name: 'title', config: { content: 'Score: {{score}}' } }),
    createWidget('slider', { id: 's', name: 'volume', config: { valueBinding: read('volume'), min: 0, max: 10 } }),
    createWidget('grid', { id: 'g', name: 'bag', config: { itemBinding: read('items') } }),
  ] },
  { id: 'menu', name: 'Menu', sceneIds: null, visible: false, widgets: [] },
] as unknown as UIScreen[];

let posted: Message[];
let worker: { onmessage: (event: { data: object }) => void };
const send = (data: object) => worker.onmessage({ data });
const tick = () => send({ type: 'tick', dt: 0.016, elapsed: 1, entities: {} });
const of = (type: string) => posted.filter((message) => message.type === type);
const states = () => of('ui_state').map(({ changed, seen }) => [changed, seen]);
const logs = () => of('log').map(({ message }) => message);
function start(...sources: string[]) {
  send({
    type: 'init', scripts: sources.map((source, index) => ({ entityId: `e${index}`, source, enabled: true })), entities: {}, entityInfos: {},
    ui: { keys: keysOfScreens(SCREENS), screens: describeScreens(SCREENS), sceneId: 'main', visible: { hud: true, menu: false }, provided: {} },
  });
}

beforeEach(async () => {
  posted = [];
  worker = { postMessage: (message: Message) => { posted.push(structuredClone(message)); } } as never;
  vi.stubGlobal('self', worker);
  vi.resetModules();
  await import('../scriptWorker');
});
afterEach(() => vi.unstubAllGlobals());

describe('forge.state', () => {
  it('sends the values that screens use, once for each change, also a list that is changed in place', () => {
    start(`let items = ["a"]; let n = 0;
      function onStart() { forge.state.set("score", 1); forge.state.set("items", items); forge.state.set("secret", 1); }
      function onUpdate() { n += 1; if (n === 2) items.push("b"); }`);
    expect(states()).toEqual([[[['score', 1], ['items', ['a']]], 0]]);
    tick();
    tick();
    tick();
    expect(states().slice(1)).toEqual([[[['items', ['a', 'b']]], 0]]);
  });

  it('says once that a value cannot be shown, and takes it as not set', () => {
    start('function onStart() { forge.state.set("score", 1); } function onUpdate() { forge.state.set("score", { a: 1 }); }');
    tick();
    tick();
    expect(states().at(-1)).toEqual([[['score', null]], 0]);
    expect(logs()).toEqual([expect.stringContaining('"score"')]);
  });

  it('survives a value that throws when it is read', () => {
    start('function onStart() { forge.state.set("items", [{ get a() { throw new Error("no"); } }]); }');
    expect(of('init_done')).toHaveLength(1);
    expect(logs()).toHaveLength(1);
  });

  it('takes what the visitor changed, says so, and does not send it back', () => {
    start('function onUpdate() { if (forge.state.get("volume") === 7) forge.state.set("score", "heard"); }');
    send({ type: 'UI_WRITE', key: 'volume', value: 7, count: 3 });
    expect(states()).toEqual([[[], 3]]);
    tick();
    expect(states().at(-1)).toEqual([[['score', 'heard']], 3]);
  });

  it('keeps what is too much for one frame for the next', () => {
    const list = 'Array.from({ length: 20 }, () => "x".repeat(900))';
    start(`function onUpdate() { for (const key of ["score", "volume", "items"]) forge.state.set(key, ${list}); }`);
    tick();
    const names = () => of('ui_state').map(({ changed }) => (changed as [string][]).map(([name]) => name));
    expect(names()).toEqual([['score', 'volume']]);
    tick();
    expect(names()[1]).toEqual(['items']);
  });
});

describe('forge.ui', () => {
  it('answers with what the visitor sees, and with its own changes at once', () => {
    start(`function onUpdate() {
      const ui = forge.ui;
      forge.log([ui.isScreenVisible("Menu"), ui.isScreenVisible("nobody"), ui.getWidgetValue("HUD", "title"), ui.getWidgetValue("hud", "volume")].join());
      forge.state.set("score", 5); forge.state.set("volume", 99); ui.showScreen("Menu"); ui.setWidgetText("HUD", "bag", "x");
      forge.log([ui.isScreenVisible("menu"), ui.getWidgetValue("HUD", "title"), ui.getWidgetValue("HUD", "volume"), ui.getWidgetValue("HUD", "bag")].join());
      ui.setWidgetText("HUD", "title", "Own {{score}}"); forge.log(ui.getWidgetValue("HUD", "title"));
    }`);
    tick();
    expect(logs()).toEqual(['false,false,Score: ,0', 'true,Score: 5,10,', 'Own {{score}}']);
  });

  it('believes its own change until the page has seen it', () => {
    start('function onStart() { forge.ui.showScreen("Menu"); } function onUpdate() { forge.log(String(forge.ui.isScreenVisible("Menu"))); }');
    const asked = of('ui_screen')[0].count;
    send({ type: 'UI_SCREENS', visible: { hud: true, menu: false }, seen: 0 });
    tick();
    // The visitor has closed it since.
    send({ type: 'UI_SCREENS', visible: { hud: true, menu: false }, seen: asked });
    tick();
    expect(logs()).toEqual(['true', 'false']);
  });

  it('knows the score of a game that sets none, and does not take it for a value of its own', () => {
    start('function onUpdate() { forge.log([forge.ui.getWidgetValue("HUD", "title"), forge.state.get("score")].join()); }');
    send({ type: 'UI_SCREENS', visible: {}, seen: 0, provided: { score: 12 } });
    tick();
    expect(logs()).toEqual(['Score: 12,']);
    expect(states()).toEqual([]);
  });

  it('runs the callbacks of a button, one for each script, in the order of the scene', () => {
    start(
      'function onStart() { forge.ui.onButton("buy", () => forge.log("old")); forge.ui.onButton("buy", () => { forge.log("first"); forge.state.set("score", 2); }); }',
      'function onStart() { forge.ui.onButton("buy", () => { throw new Error("oops"); }); }',
      'function onStart() { forge.ui.onButton("buy", () => forge.log("third")); }',
    );
    posted = [];
    send({ type: 'UI_BUTTON', functionName: 'buy', count: 1 });
    expect(logs()).toEqual(['first', 'third']);
    expect(of('error')).toEqual([expect.objectContaining({ entityId: 'e1', message: expect.stringContaining('oops') })]);
    expect(states()).toEqual([[[['score', 2]], 1]]);
  });

  it('says once that nobody has a callback for a button, and answers all the same', () => {
    start('');
    send({ type: 'UI_BUTTON', functionName: 'sell', count: 1 });
    send({ type: 'UI_BUTTON', functionName: 'sell', count: 2 });
    expect(logs()).toEqual([expect.stringContaining('"sell"')]);
    expect(states()).toEqual([[[], 1], [[], 2]]);
  });
});
