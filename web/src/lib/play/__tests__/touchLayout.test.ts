import { describe, expect, it } from 'vitest';
import { readTouchLayout } from '../touchLayout';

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
