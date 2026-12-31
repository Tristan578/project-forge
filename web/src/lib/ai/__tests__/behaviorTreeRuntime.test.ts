/**
 * Runs the scripts that behavior trees become in the real script worker, and
 * moves the object as the engine would.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { behaviorTreeToScript, buildBehaviorTreePrompt, getPreset, type BehaviorNode, type BehaviorTree } from '../behaviorTree';

type Message = Record<string, unknown>;
const DT = 0.1;

let posted: Message[] = [];
let send: (data: Message) => void;

beforeEach(async () => {
  posted = [];
  vi.resetModules();
  const worker = {
    postMessage: (message: Message) => { posted.push(structuredClone(message)); },
    onmessage: null as ((e: { data: Message }) => void) | null,
  };
  vi.stubGlobal('self', worker);
  await import('@/lib/scripting/scriptWorker');
  send = (data) => worker.onmessage?.({ data });
});

/** Play a tree on an object for some seconds. Returns its x at every tick. */
function play(tree: BehaviorTree, seconds: number, edit: (source: string) => string = (source) => source): number[] {
  const npc = { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };
  const source = edit(behaviorTreeToScript(tree));
  send({ type: 'init', scripts: [{ entityId: 'npc', source, enabled: true }], entities: { npc }, entityInfos: {} });
  const xs: number[] = [];
  for (let tick = 1; tick <= seconds / DT; tick++) {
    posted = posted.filter((message) => message.type !== 'commands');
    send({ type: 'tick', dt: DT, elapsed: tick * DT, entities: { npc }, entityInfos: {}, inputState: { pressed: {}, justPressed: {}, justReleased: {}, axes: {} } });
    for (const message of posted.filter((m) => m.type === 'commands')) {
      for (const command of message.commands as Message[]) {
        if (command.cmd === 'update_transform') npc.position = command.position as number[];
      }
    }
    xs.push(npc.position[0]);
  }
  expect(posted.filter((message) => message.type === 'error')).toEqual([]);
  return xs;
}

const node = (id: string, type: BehaviorNode['type'], name: string, children?: BehaviorNode[]): BehaviorNode =>
  ({ id, type, name, ...(children ? { children } : {}) });
const treeOf = (root: BehaviorNode): BehaviorTree => ({ name: 'Test', description: '', root, variables: [] });
const warnings = () => posted.filter((message) => message.type === 'log').map((message) => message.message);

describe('behavior trees during Play', () => {
  it('should walk to the first patrol point, then to the second, and back', () => {
    const xs = play(getPreset('patrol')!, 16);
    const atA = xs.findIndex((x) => x < -4.4);
    const atB = xs.findIndex((x, i) => i > atA && x > 4.4);
    expect(atA).toBeGreaterThan(-1);
    expect(atB).toBeGreaterThan(atA);
    expect(xs.slice(atB).some((x) => x < -4.4 || x < xs[atB] - 1)).toBe(true);
  });

  it('should patrol a guarded area while no enemy is near', () => {
    const xs = play(getPreset('guard_area')!, 16);
    expect(Math.min(...xs)).toBeLessThan(-3.4);
    expect(Math.max(...xs)).toBeGreaterThan(3.4);
  });

  it('should stop the patrol while a higher branch runs, and look at its condition every tick', () => {
    // An enemy is seen from second 1 to second 2.
    const xs = play(getPreset('guard_area')!, 3, (source) =>
      source.replace(/enemy_spotted\(params\) \{[^}]*\}/, 'enemy_spotted() { return forge.time.elapsed > 1 && forge.time.elapsed < 2; }'));
    expect(xs[8]).toBeLessThan(-1);
    expect(xs[17]).toBe(xs[10]);
    expect(xs[25]).toBeLessThan(xs[17]);
  });

  it('should fail an action that does not exist, say so once, and go on with the next branch', () => {
    const xs = play(treeOf(node('root', 'selector', 'root', [
      node('sees', 'condition', 'music_plays'),
      node('dance', 'action', 'dance'),
      node('walk', 'action', 'move_to_a'),
    ])), 2, (source) => source.replace('let pointA = null', 'let pointA = {"x":-5,"y":0,"z":0}'));
    expect(xs.at(-1)).toBeLessThan(-4);
    expect(warnings()).toEqual([
      'Behavior tree: there is no condition "music_plays", so it fails.',
      'Behavior tree: there is no action "dance", so it fails.',
    ]);
  });

  it('should run a tree with ids, names and variables that are not names in JavaScript', () => {
    const tree = treeOf(node('root node', 'sequence', 'the "main"\nloop', [
      node('node-1', 'inverter', 'not', [node('1', 'condition', 'player_near')]),
      node('_1', 'action', 'say "hi"'),
      node('node-2', 'action', 'move_to_a'),
    ]));
    tree.description = 'Two lines\nabout an NPC';
    tree.variables = [
      { name: 'pointA', type: 'vector3', defaultValue: { x: -5, y: 0, z: 0 } },
      { name: 'patrol speed', type: 'number', defaultValue: 2 },
      { name: '2nd-wait', type: 'number', defaultValue: 1 },
      ...['class', 'location', 'actions', 'entityId'].map((name) => ({ name, type: 'number' as const, defaultValue: 1 })),
    ];
    const xs = play(tree, 2, (source) => source.replace('const actions = {', 'const actions = { [\'say "hi"\']() {},'));
    expect(xs.at(-1)).toBeLessThan(-4);
    expect(warnings()).toEqual([]);
  });

  it('should tell the AI every action and condition that the script has, and no other', () => {
    const prompt = buildBehaviorTreePrompt('x');
    const script = behaviorTreeToScript(getPreset('patrol')!);
    const named = (list: string) => [...prompt.split(`\n${list}: `)[1].split('\n')[0].matchAll(/"(\w+)"/g)].map((m) => m[1]);
    const defined = (list: string) => [...script.split(`const ${list} = {`)[1].split('\n};')[0].matchAll(/^ {2}(\w+)\(/gm)].map((m) => m[1]);
    expect(defined('actions')).toContain('move_to_a');
    expect(named('Actions')).toEqual(defined('actions'));
    expect(named('Conditions')).toEqual(defined('conditions'));
  });
});
