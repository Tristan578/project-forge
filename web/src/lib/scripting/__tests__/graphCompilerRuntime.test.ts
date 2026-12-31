/**
 * Runs the code of visual scripts in the real script worker.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { compileGraph } from '../graphCompiler';
import { NODE_DEFINITIONS } from '../nodeDefinitions';
import type { VisualScriptNode } from '../visualScriptTypes';

type Message = Record<string, unknown>;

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
  await import('../scriptWorker');
  send = (data) => worker.onmessage?.({ data });
});

const node = (id: string, type: string, data: Record<string, unknown> = {}): VisualScriptNode =>
  ({ id, type, position: { x: 0, y: 0 }, data });
/** "a.port > b.port" is a connection. */
const edge = (text: string, i: number) => {
  const [source, target] = text.split(' > ').map((end) => end.split('.'));
  return { id: `e${i}`, source: source[0], sourceHandle: source[1], target: target[0], targetHandle: target[1] };
};

/** The commands of each tick of an eighth of a second. Space goes down in the ticks given. */
function run(nodes: VisualScriptNode[], edges: string[], ticks: number, spaceIn: number[] = []): Message[][] {
  const result = compileGraph({ nodes, edges: edges.map(edge) });
  expect(result.errors).toEqual([]);
  const entities = { me: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } };
  send({ type: 'init', scripts: [{ entityId: 'me', source: result.code, enabled: true }], entities, entityInfos: {} });
  const perTick: Message[][] = [];
  for (let tick = 1; tick <= ticks; tick += 1) {
    const before = posted.length;
    const justPressed = spaceIn.includes(tick) ? { Space: true } : {};
    send({ type: 'tick', dt: 0.125, elapsed: tick / 8, entities, entityInfos: {}, inputState: { pressed: {}, justPressed, justReleased: {}, axes: {} } });
    perTick.push(posted.slice(before).filter((m) => m.type === 'commands').flatMap((m) => m.commands as Message[]));
  }
  expect(posted.filter((message) => message.type === 'error')).toEqual([]);
  return perTick;
}
/** The ticks in which something was sent. */
const active = (perTick: Message[][]) => perTick.flatMap((commands, i) => (commands.length > 0 ? [i + 1] : []));

describe('the code of a visual script during Play', () => {
  it('should move the object of the script every frame by the time that passed', () => {
    const perTick = run(
      [node('u', 'OnUpdate'), node('m', 'Multiply', { b: 5 }), node('t', 'Translate')],
      ['u.exec_out > t.exec_in', 'u.dt > m.a', 'm.result > t.dx'],
      2,
    );
    expect(perTick[0]).toEqual([{ cmd: 'update_transform', entityId: 'me', position: [0.625, 0, 0] }]);
    expect(perTick[1]).toHaveLength(1);
  });

  it('should fire a timer after its delay, again and again or once', () => {
    const timer = (data: Record<string, unknown>) => active(run(
      [node('every-second', 'OnTimer', data), node('t', 'Translate', { dx: 1 })],
      ['every-second.exec_out > t.exec_in'],
      25,
    ));
    // Its delay is one second unless it is set.
    expect(timer({})).toEqual([8, 16, 24]);
    expect(timer({ delay: 0.5, repeat: false })).toEqual([4]);
  });

  it('should look at a key in every frame', () => {
    const ticks = active(run(
      [node('k', 'OnKeyPress', { key: 'Space' }), node('t', 'Translate', { dx: 1 })],
      ['k.exec_out > t.exec_in'],
      8,
      [3, 7],
    ));
    expect(ticks).toEqual([3, 7]);
  });

  it('should run every event of a kind, and not only the last one', () => {
    const nodes = ['1', '2'].flatMap((n) => [node(`u${n}`, 'OnUpdate'), node(`t${n}`, 'Translate', { entity: 'me', dx: 1 })]);
    const [commands] = run(nodes, ['u1.exec_out > t1.exec_in', 'u2.exec_out > t2.exec_in'], 1);
    expect(commands).toHaveLength(2);
  });

  it('should take a place that is not set as zero, and not as no number', () => {
    const [commands] = run([node('u', 'OnUpdate'), node('s', 'SetPosition')], ['u.exec_out > s.exec_in'], 1);
    expect(commands).toEqual([{ cmd: 'update_transform', entityId: 'me', position: [0, 0, 0] }]);
  });

  it('should go on after a loop from its Done', () => {
    const [commands] = run(
      [node('u', 'OnUpdate'), node('l', 'ForLoop', { end: 3 }), node('t', 'Translate', { dx: 1 }), node('d', 'Translate', { dy: 1 })],
      ['u.exec_out > l.exec_in', 'l.exec_body > t.exec_in', 'l.exec_done > d.exec_in'],
      1,
    );
    expect(commands).toHaveLength(4);
  });
});

describe('a block without code', () => {
  it('should be an error with the name that the palette shows, and not a success', () => {
    const result = compileGraph({
      nodes: [node('u', 'OnUpdate'), node('w', 'WhileLoop')],
      edges: [edge('u.exec_out > w.exec_in', 0)],
    });
    expect(result.success).toBe(false);
    expect(result.errors).toEqual([{ nodeId: 'w', message: 'No code can be made for the block "While Loop" here.' }]);
  });

  it('should be reported when it is an event that does not exist', () => {
    const result = compileGraph({
      nodes: [node('u', 'OnUpdate'), node('w', 'OnWin'), node('t', 'Translate', { dx: 1 })],
      edges: [edge('w.exec_out > t.exec_in', 0)],
    });
    expect(result.errors.map((error) => error.message)).toEqual(['No code can be made for the block "OnWin" here.']);
  });

  it('should be the only reason why a block of the palette gives no code', () => {
    for (const { type, inputs, outputs } of NODE_DEFINITIONS) {
      const isAction = inputs.some((port) => port.type === 'exec');
      const isEvent = !isAction && outputs.some((port) => port.type === 'exec');
      const result = compileGraph(isEvent
        ? { nodes: [node('x', type), node('t', 'Translate', { dx: 1 })], edges: [edge('x.exec_out > t.exec_in', 0)] }
        : isAction
          ? { nodes: [node('u', 'OnUpdate'), node('x', type)], edges: [edge('u.exec_out > x.exec_in', 0)] }
          : {
              nodes: [node('u', 'OnUpdate'), node('t', 'Translate'), node('x', type)],
              edges: [edge('u.exec_out > t.exec_in', 0), edge(`x.${outputs[0].id} > t.dx`, 1)],
            });
      const named = result.errors.some((error) => error.nodeId === 'x');
      const made = result.code.split('\n').some((line) => line.trim() !== '' && !/^(\/\/|function|\})/.test(line.trim()));
      expect(result.success, type).toBe(!named);
      expect(named || made, `${type} is left out without a word`).toBe(true);
      // The worker compiles JavaScript, so it has to parse as that.
      if (result.success) expect(() => new Function(result.code), type).not.toThrow();
    }
  });
});
