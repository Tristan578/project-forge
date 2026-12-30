import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TOUCH_CONFIG, foldTouchConfigIntoSceneJson, readTouchConfig, readTouchLayout, type MobileTouchConfig,
} from '../touchLayout';

const key = (value: string) => ({ type: 'Key', value });
const digital = (name: string, ...sources: object[]) => ({ name, actionType: { type: 'Digital' }, sources, deadZone: 0.1 });
const axis = (name: string, positive: string[], negative: string[]) =>
  ({ name, actionType: { type: 'Axis', positive: positive.map(key), negative: negative.map(key) }, sources: [], deadZone: 0.1 });

/** A part of what a new scene has (`InputMap::default` in engine/src/core/input.rs). */
const ACTIONS = {
  pause: digital('pause', key('Escape')),
  move_horizontal: axis('move_horizontal', ['KeyD', 'ArrowRight'], ['KeyA', 'ArrowLeft']),
  move_vertical: axis('move_vertical', ['KeyW', 'ArrowUp'], ['KeyS', 'ArrowDown']),
  move_left: digital('move_left', key('KeyA'), key('ArrowLeft')),
  jump: digital('jump', key('Space')),
  interact: digital('interact', key('KeyE')),
  action_primary: digital('action_primary', { type: 'MouseButton', value: 'Left' }, key('KeyJ')),
};
const scripted = (...sources: string[]) => sources.map((source, index) => ({ entityId: `e${index}`, scriptData: { source, enabled: true } }));
const scene = (entities: object[], actions: object = ACTIONS) => ({ inputBindings: { actions, preset: null }, entities });
const labels = (value: unknown) => readTouchLayout(value)?.buttons.map(({ label, key: held }) => `${label}: ${held.value}`);

describe('readTouchLayout', () => {
  it('gives a button to the actions that scripts read, in their order, and no others', () => {
    const layout = readTouchLayout(scene(scripted('if (forge.input.justPressed("interact")) go();', "forge.input.isPressed('jump'); // don't mind")));
    expect(layout).toEqual({
      stick: null,
      buttons: [{ label: 'Interact', key: key('KeyE') }, { label: 'Jump', key: key('Space') }],
      look: { stick: 'left', size: 64, opacity: 1 },
    });
  });

  it('gives a stick to directions, with one key for each that all actions share', () => {
    const { stick, buttons } = readTouchLayout(scene(scripted('forge.input.getAxis("move_horizontal"); forge.input.isPressed(`move_left`)')))!;
    expect(stick).toEqual({ up: [], down: [], left: [key('KeyA')], right: [key('KeyD')] });
    expect(buttons).toEqual([]);
  });

  it('knows that a character walks and jumps without a script', () => {
    const character = { entityId: 'hero', gameComponents: { components: [{ type: 'characterController', speed: 5 }] } };
    const layout = readTouchLayout(scene([character]))!;
    expect(layout.stick).toEqual({ up: [key('KeyW')], down: [key('KeyS')], left: [key('KeyA')], right: [key('KeyD')] });
    expect(layout.buttons).toEqual([{ label: 'Jump', key: key('Space') }]);
  });

  it('has a button for the action that opens a conversation, by the name that the engine takes', () => {
    const trigger = (interactionKey: string, autoStart: boolean) => ({
      entityId: 'npc',
      gameComponents: { components: [{ type: 'dialogueTrigger', dialogueTreeId: 'a', interactionRadius: 3, autoStart, oneShot: false, interactionKey }] },
    });
    expect(labels(scene([trigger('e', false)]))).toEqual(['Interact: KeyE']);
    expect(labels(scene([trigger('jump', false)]))).toEqual(['Jump: Space']);
    expect(readTouchLayout(scene([trigger('e', true)]))).toBeNull();
  });

  it('keeps a jump that also has W a button, and uses the mouse only without a key', () => {
    const actions = {
      jump: digital('jump', key('KeyW'), key('Space'), key('ArrowUp')),
      fire: digital('fire', { type: 'MouseButton', value: 'Left' }),
      action_primary: ACTIONS.action_primary,
      turn: axis('turn', ['KeyE'], ['KeyQ']),
    };
    expect(readTouchLayout(scene(scripted('forge.input; "jump" "fire" "action_primary" "turn"'), actions))!.stick).toBeNull();
    expect(labels(scene(scripted('forge.input; "jump" "fire" "action_primary" "turn"'), actions)))
      .toEqual(['Jump: Space', 'Fire: Left', 'Action primary: KeyJ', 'Turn +: KeyE', 'Turn −: KeyQ']);
  });

  it('has nothing for a game that reads no action', () => {
    for (const value of [null, {}, scene([]), scene(scripted('const name = "jump";')), scene(scripted('forge.input.isPressed("unknown")')),
      scene([{ entityId: 'off', scriptData: { source: 'forge.input.isPressed("jump")', enabled: false } }])]) {
      expect(readTouchLayout(value)).toBeNull();
    }
  });

  it('takes only what a scene may say', () => {
    const actions = {
      ...Object.fromEntries(Array.from({ length: 30 }, (_, index) => [`act${index}`, digital('', key(`Key${index}`))])),
      constructor2: 'text', odd: { actionType: { type: 'Axis', positive: 'KeyQ', negative: [null, key('"><b>')] } },
    };
    const names = [...Object.keys(actions), '__proto__', 'constructor'].map((name) => `"${name}"`).join(' ');
    const buttons = readTouchLayout(scene(scripted(`forge.input ${names}`), actions))!.buttons;
    expect(buttons.map(({ label }) => label)).toEqual(['Act0', 'Act1', 'Act2', 'Act3', 'Act4', 'Act5', 'Act6', 'Act7']);
  });
});

describe('the choices of the creator', () => {
  const chosen = (touchControls: Partial<MobileTouchConfig>) => ({
    ...scene(scripted('forge.input.isPressed("jump"); forge.input.isPressed("interact"); forge.input.getAxis("move_horizontal");')), touchControls,
  });

  it('can turn the controls off', () => {
    expect(readTouchLayout(chosen({ enabled: false }))).toBeNull();
  });

  it('say which actions have a button, in which order, also those that no script names', () => {
    expect(labels(chosen({ buttons: ['pause', 'jump', 'gone'] }))).toEqual(['Pause: Escape', 'Jump: Space']);
    expect(readTouchLayout(chosen({ buttons: [] }))).toMatchObject({ buttons: [], stick: { left: [key('KeyA')] } });
  });

  it('can put the stick on the other side, or have buttons in its place', () => {
    expect(readTouchLayout(chosen({ stick: 'right', size: 80, opacity: 0.5 }))!.look).toEqual({ stick: 'right', size: 80, opacity: 0.5 });
    const pad = chosen({ stick: 'none', buttons: ['jump', 'move_horizontal'] });
    expect(readTouchLayout(pad)!.stick).toBeNull();
    expect(labels(pad)).toEqual(['Jump: Space', 'Move horizontal +: KeyD', 'Move horizontal −: KeyA']);
  });

  it('are read with care from a scene that anybody can have written', () => {
    expect(readTouchConfig({ touchControls: { enabled: 'no', stick: 'top', buttons: [1, '', 'a', 'a', 'x'.repeat(65)], size: 1e9, opacity: NaN, more: 'x' } }))
      .toEqual({ enabled: true, stick: 'left', buttons: ['a'], size: 96, opacity: 1, autoReduceQuality: true });
    for (const none of [null, {}, { touchControls: null }, { touchControls: [] }]) expect(readTouchConfig(none)).toEqual(DEFAULT_TOUCH_CONFIG);
  });

  it('go into the scene file and come back, and a scene without any stays as it is', () => {
    const config: MobileTouchConfig = { ...DEFAULT_TOUCH_CONFIG, stick: 'right', buttons: ['jump'] };
    const json = '{ "formatVersion": 3 }';
    expect(readTouchConfig(JSON.parse(foldTouchConfigIntoSceneJson(json, config)))).toEqual(config);
    expect(foldTouchConfigIntoSceneJson(json, DEFAULT_TOUCH_CONFIG)).toBe(json);
    expect(foldTouchConfigIntoSceneJson('not a scene', config)).toBe('not a scene');
  });
});
