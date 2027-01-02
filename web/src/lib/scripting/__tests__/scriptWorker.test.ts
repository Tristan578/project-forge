// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { RUNNER_TEMPLATE } from '@/data/templates/runner';
// We don't import scriptWorker directly because it's a web worker file that executes immediately on import.
// Instead, we test the sandboxing logic by simulating the worker environment with dynamic imports.

// Mock self for the worker environment
const mockPostMessage = vi.fn();
const globalScope = globalThis as Record<string, unknown>;

type MessageHandler = (e: { data: Record<string, unknown> }) => void | Promise<void>;

async function setupWorker(): Promise<MessageHandler> {
  await import('../scriptWorker');
  return (globalScope.self as Record<string, unknown>).onmessage as MessageHandler;
}

function initMsg(scripts: { entityId: string; enabled: boolean; source: string }[], extras?: Record<string, unknown>) {
  return {
    data: {
      type: 'init',
      scripts,
      entities: {},
      entityInfos: {},
      ...extras,
    },
  };
}

/**
 * Every command the worker actually posted, flattened across frames.
 *
 * `flushCommands` posts no `commands` message at all when nothing was queued,
 * so a `find(...)` returning `undefined` is indistinguishable from a message
 * carrying an empty array. Flattening lets the "pushed nothing" cases assert a
 * real `toEqual([])` instead of a nullish check.
 */
function pushedCommands(): Array<Record<string, unknown>> {
  return mockPostMessage.mock.calls
    .filter((c) => c[0]?.type === 'commands')
    .flatMap((c) => c[0].commands as Array<Record<string, unknown>>);
}

describe('scriptWorker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    globalScope.self = {
      postMessage: mockPostMessage,
    };
  });

  afterEach(() => {
    delete globalScope.self;
    vi.resetModules();
  });

  // ─── Initialization ─────────────────────────────────────────────

  it('registers message listener on initialization', async () => {
    await import('../scriptWorker');
    expect((globalScope.self as Record<string, unknown>).onmessage).toBeInstanceOf(Function);
  });

  it('ignores unknown message types without crashing', async () => {
    const handler = await setupWorker();
    expect(() => handler({ data: { type: 'unknown_action' } })).not.toThrow();
  });

  // ─── Script Compilation ─────────────────────────────────────────

  it('compiles and initializes scripts successfully via init', async () => {
    const handler = await setupWorker();
    const validCode = 'function onStart() { forge.log("Started"); }';

    await handler(initMsg([{ entityId: 'entity_1', enabled: true, source: validCode }]));

    expect(mockPostMessage).toHaveBeenCalledWith({
      type: 'log',
      level: 'info',
      entityId: 'entity_1',
      message: 'Started',
    });
  });

  // The sandboxed frame reads the worker's FIRST message as "the scripts
  // started" (SANDBOX_BOOTSTRAP's `started`). A script that never calls
  // forge.* posts nothing of its own, so init has to announce itself, or a
  // later uncaught error in that script is misread as a boot failure (#8700).
  it('posts exactly one init_done when init completes, even for a script that posts nothing', async () => {
    const handler = await setupWorker();
    await handler(initMsg([{ entityId: 'quiet', enabled: true, source: 'var n = 0; function onStart() { n = 1; }' }]));

    const posted = mockPostMessage.mock.calls.map((c) => c[0] as { type: string });
    expect(posted).toEqual([{ type: 'init_done' }]);
  });

  it('posts init_done once, AFTER the messages init itself produced', async () => {
    const handler = await setupWorker();
    await handler(initMsg([{ entityId: 'e1', enabled: true, source: 'function onStart() { forge.log("hi"); }' }]));

    const types = mockPostMessage.mock.calls.map((c) => (c[0] as { type: string }).type);
    expect(types.filter((t) => t === 'init_done')).toHaveLength(1);
    expect(types[types.length - 1]).toBe('init_done');
    expect(types).toContain('log');
  });

  it('does not post init_done for a tick; the tick ends with tick_done instead', async () => {
    const handler = await setupWorker();
    await handler(initMsg([{ entityId: 'e1', enabled: true, source: 'function onUpdate() { forge.log("tick"); }' }]));
    mockPostMessage.mockClear();

    await handler({ data: { type: 'tick', dt: 0.016 } });

    // The tick ran (it logged), then acknowledged itself, and said nothing else.
    expect(mockPostMessage.mock.calls.map((c) => (c[0] as { type: string }).type)).toEqual(['log', 'tick_done']);
  });

  // The runner arms a 5 s watchdog on each tick and clears it only when the
  // worker posts something. A script that never calls forge.* made a tick
  // post nothing, so Play stopped after 5 s as a "possible infinite loop"
  // (#10286). Every tick that returns now says so.
  it('posts exactly one tick_done per tick, even for a script that posts nothing', async () => {
    const handler = await setupWorker();
    await handler(initMsg([{ entityId: 'quiet', enabled: true, source: 'var n = 0; function onUpdate() { n += 1; }' }]));
    mockPostMessage.mockClear();

    await handler({ data: { type: 'tick', dt: 0.016 } });
    await handler({ data: { type: 'tick', dt: 0.016 } });

    expect(mockPostMessage.mock.calls.map((c) => c[0])).toEqual([{ type: 'tick_done' }, { type: 'tick_done' }]);
  });

  it('posts tick_done even when no script is loaded', async () => {
    const handler = await setupWorker();
    await handler(initMsg([]));
    mockPostMessage.mockClear();

    await handler({ data: { type: 'tick', dt: 0.016 } });

    expect(mockPostMessage.mock.calls.map((c) => c[0])).toEqual([{ type: 'tick_done' }]);
  });

  it('reports compilation errors for syntax issues during init', async () => {
    const handler = await setupWorker();
    const invalidCode = 'function onStart() { return { x: 1 ; }';

    await handler(initMsg([{ entityId: 'entity_invalid', enabled: true, source: invalidCode }]));

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'error',
        entityId: 'entity_invalid',
        message: expect.stringContaining('Compilation error:'),
      })
    );
  });

  it('executes scripts in a sandbox preventing global access', async () => {
    const handler = await setupWorker();
    const maliciousCode = 'function onUpdate(dt) { forge.log(typeof fetch); forge.log(typeof navigator); }';

    await handler(initMsg([{ entityId: 'entity_malicious', enabled: true, source: maliciousCode }]));
    await handler({ data: { type: 'tick', dt: 0.16 } });

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: 'undefined' })
    );
  });

  it('skips disabled scripts during init', async () => {
    const handler = await setupWorker();
    const code = 'function onStart() { forge.log("should not run"); }';

    await handler(initMsg([{ entityId: 'eid_disabled', enabled: false, source: code }]));

    const logCalls = mockPostMessage.mock.calls.filter(
      (c) => c[0]?.type === 'log' && c[0]?.message === 'should not run'
    );
    expect(logCalls).toHaveLength(0);
  });

  it('rejects non-string script source', async () => {
    const handler = await setupWorker();

    await handler(initMsg([{ entityId: 'eid_bad', enabled: true, source: 42 as unknown as string }]));

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'error',
        entityId: 'eid_bad',
        message: expect.stringContaining('script source must be a string'),
      })
    );
  });

  it('rejects script source exceeding 512KB size limit', async () => {
    const handler = await setupWorker();
    const bigSource = 'x'.repeat(512 * 1024 + 1);

    await handler(initMsg([{ entityId: 'eid_big', enabled: true, source: bigSource }]));

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'error',
        entityId: 'eid_big',
        message: expect.stringContaining('exceeds maximum allowed size'),
      })
    );
  });

  it('initializes multiple scripts and calls onStart in order', async () => {
    const handler = await setupWorker();
    const order: string[] = [];

    // Capture order via log messages
    const code1 = 'function onStart() { forge.log("first"); }';
    const code2 = 'function onStart() { forge.log("second"); }';

    await handler(initMsg([
      { entityId: 'e1', enabled: true, source: code1 },
      { entityId: 'e2', enabled: true, source: code2 },
    ]));

    const logCalls = mockPostMessage.mock.calls.filter((c) => c[0]?.type === 'log');
    for (const call of logCalls) {
      order.push(call[0].message as string);
    }
    expect(order).toEqual(['first', 'second']);
  });

  it('isolates errors in one script from others during init', async () => {
    const handler = await setupWorker();
    const badCode = 'function onStart() { throw new Error("boom"); }';
    const goodCode = 'function onStart() { forge.log("ok"); }';

    await handler(initMsg([
      { entityId: 'e_bad', enabled: true, source: badCode },
      { entityId: 'e_good', enabled: true, source: goodCode },
    ]));

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'error', entityId: 'e_bad', message: expect.stringContaining('onStart error:') })
    );
    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', entityId: 'e_good', message: 'ok' })
    );
  });

  // ─── Forge Transform API ────────────────────────────────────────

  it('forge.getTransform returns entity state', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      var t = forge.getTransform("e1");
      forge.log(t ? t.position[0].toString() : "null");
    }`;

    await handler(initMsg(
      [{ entityId: 'e1', enabled: true, source: code }],
      { entities: { e1: { position: [5, 10, 15], rotation: [0, 0, 0], scale: [1, 1, 1] } } }
    ));

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: '5' })
    );
  });

  it('forge.getTransform returns null for unknown entity', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      var t = forge.getTransform("unknown");
      forge.log(t === null ? "null" : "exists");
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: 'null' })
    );
  });

  it('forge.setPosition pushes update_transform command', async () => {
    const handler = await setupWorker();
    const code = 'function onStart() { forge.setPosition("e1", 1, 2, 3); }';

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    const cmdMsg = mockPostMessage.mock.calls.find((c) => c[0]?.type === 'commands');
    expect(cmdMsg).toBeDefined();
    expect(cmdMsg![0].commands).toContainEqual(
      expect.objectContaining({ cmd: 'update_transform', entityId: 'e1', position: [1, 2, 3] })
    );
  });

  it('forge.translate adds to current position', async () => {
    const handler = await setupWorker();
    const code = 'function onStart() { forge.translate("e1", 1, 2, 3); }';

    await handler(initMsg(
      [{ entityId: 'e1', enabled: true, source: code }],
      { entities: { e1: { position: [10, 20, 30], rotation: [0, 0, 0], scale: [1, 1, 1] } } }
    ));

    const cmdMsg = mockPostMessage.mock.calls.find((c) => c[0]?.type === 'commands');
    expect(cmdMsg![0].commands).toContainEqual(
      expect.objectContaining({ cmd: 'update_transform', entityId: 'e1', position: [11, 22, 33] })
    );
  });

  it('forge.setRotation passes on radians, as forge.getTransform gives them', async () => {
    const handler = await setupWorker();
    const code = 'function onStart() { const r = forge.getTransform("e1").rotation; forge.setRotation("e1", r[0], r[1] + Math.PI, r[2]); }';

    await handler(initMsg(
      [{ entityId: 'e1', enabled: true, source: code }],
      { entities: { e1: { position: [0, 0, 0], rotation: [0.5, 0, 0], scale: [1, 1, 1] } } }
    ));

    const cmdMsg = mockPostMessage.mock.calls.find((c) => c[0]?.type === 'commands');
    expect(cmdMsg![0].commands).toContainEqual({ cmd: 'update_transform', entityId: 'e1', rotation: [0.5, Math.PI, 0] });
  });

  it('forge.rotate converts degrees to radians', async () => {
    const handler = await setupWorker();
    const code = 'function onStart() { forge.rotate("e1", 90, 0, 0); }';

    await handler(initMsg(
      [{ entityId: 'e1', enabled: true, source: code }],
      { entities: { e1: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } } }
    ));

    const cmdMsg = mockPostMessage.mock.calls.find((c) => c[0]?.type === 'commands');
    const rotCmd = cmdMsg![0].commands.find((c: Record<string, unknown>) => c.rotation);
    expect(rotCmd.rotation[0]).toBeCloseTo(Math.PI / 2);
  });

  describe('several moves of one object in a frame (#10780)', () => {
    const at = (position: number[], rotation = [0, 0, 0]) => ({ position, rotation, scale: [1, 1, 1] });

    /** The last place each update sent to the engine. The engine reports `reported` for each update. */
    async function play(source: string, reported: ReturnType<typeof at>[]) {
      const handler = await setupWorker();
      await handler(initMsg([{ entityId: 'e1', enabled: true, source }], { entities: { e1: reported[0] } }));
      const sent: Array<Record<string, unknown> | undefined> = [];
      for (const e1 of reported) {
        mockPostMessage.mockClear();
        await handler({ data: { type: 'tick', dt: 0.016, entitiesDelta: { changed: { e1 }, removed: [], isKeyframe: false } } });
        sent.push(pushedCommands().at(-1));
      }
      return sent;
    }

    it('adds up translate, also after setPosition', async () => {
      expect(await play('function onUpdate() { forge.translate("e1", 0, 0, -1); forge.translate("e1", 2, 0, 0); }', [at([10, 20, 30])]))
        .toEqual([expect.objectContaining({ position: [12, 20, 29] })]);
      expect(await play('function onUpdate() { forge.setPosition("e1", 1, 1, 1); forge.translate("e1", 2, 0, 0); }', [at([10, 20, 30])]))
        .toEqual([expect.objectContaining({ position: [3, 1, 1] })]);
    });

    it('adds up rotate', async () => {
      const [last] = await play('function onUpdate() { forge.rotate("e1", 0, 90, 0); forge.rotate("e1", 0, 90, 0); }', [at([0, 0, 0], [0, 1, 0])]);
      expect((last?.rotation as number[])[1]).toBeCloseTo(1 + Math.PI);
    });

    it('answers getTransform with the moves of this frame', async () => {
      await play('function onUpdate() { forge.translate("e1", 1, 0, 0); forge.log(JSON.stringify(forge.getTransform("e1").position)); }', [at([5, 0, 0])]);
      expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'log', message: '[6,0,0]' }));
    });

    it('starts the next frame from what the engine reports, moved or not', async () => {
      const step = 'function onUpdate() { forge.translate("e1", 1, 0, 0); forge.translate("e1", 1, 0, 0); }';
      // Taken once, then refused by a wall.
      expect(await play(step, [at([0, 0, 0]), at([2, 0, 0]), at([2, 0, 0])])).toEqual([2, 4, 4].map((x) => expect.objectContaining({ position: [x, 0, 0] })));
    });

    it('starts from there too when the engine reports only what changed', async () => {
      const handler = await setupWorker();
      const source = 'function onUpdate() { forge.translate("e1", 1, 0, 0); }';
      await handler(initMsg([{ entityId: 'e1', enabled: true, source }], { entities: { e1: at([0, 0, 0]) } }));
      for (let i = 0; i < 2; i += 1) {
        await handler({ data: { type: 'tick', dt: 0.016, entitiesDelta: { changed: {}, removed: [], isKeyframe: false } } });
      }
      expect(pushedCommands().map(({ position }) => position)).toEqual([[1, 0, 0], [1, 0, 0]]);
    });

    it('moves the shipped Runner through distinct intermediate positions at 100ms ticks', async () => {
      const handler = await setupWorker();
      let position = [0, 1, 0];
      await handler(initMsg([{ entityId: 'player', enabled: true, source: RUNNER_TEMPLATE.scripts.player.source }], {
        entities: { player: at(position) },
      }));
      const positions: number[][] = [];
      for (let i = 0; i < 8; i += 1) {
        mockPostMessage.mockClear();
        await handler({ data: { type: 'tick', dt: 0.1,
          entitiesDelta: { changed: { player: at(position) }, removed: [], isKeyframe: false },
          inputState: { pressed: { move_right: i === 0 }, justPressed: { move_right: i === 0 }, justReleased: {}, axes: {} },
        } });
        const moves = pushedCommands().filter(c => c.cmd === 'update_transform' && c.entityId === 'player');
        expect(moves).toHaveLength(1);
        position = moves[0]!.position as number[];
        positions.push(position);
      }
      expect(positions[0]![0]).toBeGreaterThan(0.05);
      expect(positions[0]![0]).toBeLessThan(1.94);
      expect(positions[1]![0]).toBeGreaterThan(positions[0]![0]! + 0.01);
      expect(positions[1]![0]).toBeLessThan(1.94);
      positions.forEach((p, i) => {
        expect(p[0]).toBeLessThanOrEqual(2);
        expect(p[2]).toBeCloseTo(-0.8 * (i + 1));
      });
      expect(positions.at(-1)![0]).toBeCloseTo(2, 1);
    });

    it('isolates queued and current transforms from returned vector mutations', async () => {
      const handler = await setupWorker();
      const source = `function onUpdate() {
        forge.setPosition("e1", 10, 20, 30);
        forge.setRotation("e1", 1, 2, 3);
        forge.setScale("e1", 2, 3, 4);
        const value = forge.getTransform("e1");
        value.position[0] = 90; value.rotation[1] = 90; value.scale[2] = 90;
        const enumerated = forge.scene.getEntities().find(e => e.id === "e1");
        enumerated.position[1] = 90;
        forge.log(JSON.stringify(forge.getTransform("e1")));
        forge.translate("e1", 1, 0, 0);
      }`;
      const state = at([5, 6, 7]);
      await handler(initMsg([{ entityId: 'e1', enabled: true, source }], {
        entities: { e1: state }, entityInfos: { e1: { name: 'Entity', type: 'Cube' } },
      }));
      mockPostMessage.mockClear();
      await handler({ data: { type: 'tick', dt: 0.016, entitiesDelta: { changed: {}, removed: [], isKeyframe: false } } });
      expect(pushedCommands()).toEqual([
        expect.objectContaining({ position: [10, 20, 30] }),
        expect.objectContaining({ rotation: [1, 2, 3] }),
        expect.objectContaining({ scale: [2, 3, 4] }),
        expect.objectContaining({ position: [11, 20, 30] }),
      ]);
      expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({
        type: 'log', message: '{"position":[10,20,30],"rotation":[1,2,3],"scale":[2,3,4]}',
      }));
    });

    it('isolates retained pre-move and enumeration snapshots from the unchanged engine report', async () => {
      const handler = await setupWorker();
      const source = `let ticks = 0; function onUpdate() {
        if (ticks++ === 0) {
          const old = forge.getTransform("e1");
          const oldPosition = forge.scene.getEntities().find(e => e.id === "e1").position;
          forge.setPosition("e1", 10, 20, 30);
          forge.setRotation("e1", 1, 2, 3);
          forge.setScale("e1", 2, 3, 4);
          old.position[0] = 99; old.rotation[1] = 99; old.scale[2] = 99; oldPosition[1] = 99;
        } else {
          forge.log(JSON.stringify(forge.getTransform("e1")));
          forge.translate("e1", 1, 0, 0);
        }
      }`;
      const state = at([5, 6, 7], [0.1, 0.2, 0.3]);
      await handler(initMsg([{ entityId: 'e1', enabled: true, source }], {
        entities: { e1: state }, entityInfos: { e1: { name: 'Entity', type: 'Cube' } },
      }));
      const unchanged = { data: { type: 'tick', dt: 0.016, entitiesDelta: { changed: {}, removed: [], isKeyframe: false } } };
      await handler(unchanged);
      mockPostMessage.mockClear();
      await handler(unchanged);
      expect(pushedCommands()).toEqual([expect.objectContaining({ position: [6, 6, 7] })]);
      expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({
        type: 'log', message: '{"position":[5,6,7],"rotation":[0.1,0.2,0.3],"scale":[1,1,1]}',
      }));
    });

    it('keeps missing transform and prototype-named enumeration entries safe', async () => {
      const handler = await setupWorker();
      const source = `function onStart() {
        forge.log(JSON.stringify([forge.getTransform("constructor"), forge.scene.getEntities()]));
      }`;
      await handler(initMsg([{ entityId: 'e1', enabled: true, source }], {
        entities: {},
        entityInfos: { constructor: { name: 'Missing', type: 'Cube' } },
      }));
      expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({
        type: 'log', message: '[null,[{"id":"constructor","name":"Missing","type":"Cube","position":[0,0,0]}]]',
      }));
    });

    it('does not add to a position that is no number', async () => {
      expect(await play('function onUpdate() { forge.setPosition("e1", NaN, 0, 0); forge.translate("e1", 1, 0, 0); }', [at([5, 0, 0])]))
        .toEqual([expect.objectContaining({ position: [6, 0, 0] })]);
    });
  });

  it('forge.spawn returns runtime ID and pushes spawn_entity command', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      var id = forge.spawn("cube", { name: "TestCube", position: [1, 2, 3] });
      forge.log(id);
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: expect.stringContaining('runtime_') })
    );
    const cmdMsg = mockPostMessage.mock.calls.find((c) => c[0]?.type === 'commands');
    expect(cmdMsg![0].commands).toContainEqual(
      expect.objectContaining({ cmd: 'spawn_entity', entityType: 'cube', name: 'TestCube', position: [1, 2, 3] })
    );
  });

  /**
   * The id `forge.spawn` returns has to name a REAL engine entity.
   *
   * `spawn_entity` mints its own `EntityId` unless the payload carries an `id`
   * the engine accepts (`is_valid_override_id`, core/entity_factory.rs). The
   * worker used to return a `runtime_N` it never put on the wire, so the
   * projectile templates' `translate`/`destroy` on that id resolved against
   * nothing: `translate` returned silently (no `entityStates` entry) and
   * `delete_entities` matched no `EntityId`, leaving every shot ever fired
   * parked at the muzzle for the length of the play session.
   *
   * Asserting the METHODS EXIST (as `forgeApiConformance.test.ts` does) cannot
   * see that — this asserts the id is addressable, which is the property the
   * templates depend on.
   */
  it('forge.spawn returns an id the engine will honour, and translate/destroy carry it', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      var id = forge.spawn("sphere", { name: "Shot", position: [1, 2, 3] });
      forge.log(id);
      forge.translate(id, 0.5, 0, 0);
      forge.destroy(id);
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    const logged = mockPostMessage.mock.calls.find(
      (c) => c[0]?.type === 'log' && typeof c[0]?.message === 'string' && c[0].message.startsWith('runtime_'),
    );
    expect(logged).toBeTruthy();
    const spawnedId = logged![0].message as string;

    const commands = pushedCommands();

    // 1. The engine is TOLD the id, not just the script.
    expect(commands).toContainEqual(
      expect.objectContaining({
        cmd: 'spawn_entity',
        id: spawnedId,
        entityType: 'sphere',
        name: 'Shot',
        position: [1, 2, 3],
      }),
    );

    // 2. The shot can be moved: `translate` needs a base position, which only
    //    exists because `spawn` seeded the mirror at the requested position.
    expect(commands).toContainEqual(
      expect.objectContaining({
        cmd: 'update_transform',
        entityId: spawnedId,
        position: [1.5, 2, 3],
      }),
    );

    // 3. ...and removed, by the same id the engine was given.
    expect(commands).toContainEqual(
      expect.objectContaining({ cmd: 'delete_entities', entityIds: [spawnedId] }),
    );
  });

  /**
   * `spawnCounter` resets to 0 on every `init`, so without a uniqueness check
   * the first spawn after a scene reload re-mints `runtime_1` — an id the
   * engine may already hold. Two entities sharing one `EntityId` means every
   * later command for it hits whichever the engine's match loop reaches first.
   */
  it('forge.spawn never re-mints an id the engine already holds', async () => {
    const handler = await setupWorker();
    const code = `function onStart() { forge.log(forge.spawn("cube", { position: [0, 0, 0] })); }`;

    await handler(initMsg(
      [{ entityId: 'e1', enabled: true, source: code }],
      {
        entities: {
          runtime_1: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
          runtime_2: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
        },
      },
    ));

    const logged = mockPostMessage.mock.calls.find(
      (c) => c[0]?.type === 'log' && typeof c[0]?.message === 'string' && c[0].message.startsWith('runtime_'),
    );
    expect(logged![0].message).toBe('runtime_3');
  });

  it('forge.destroy pushes delete_entities command', async () => {
    const handler = await setupWorker();
    const code = 'function onStart() { forge.destroy("e2"); }';

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    const cmdMsg = mockPostMessage.mock.calls.find((c) => c[0]?.type === 'commands');
    expect(cmdMsg![0].commands).toContainEqual(
      expect.objectContaining({ cmd: 'delete_entities', entityIds: ['e2'] })
    );
  });

  // ─── Forge Visual Control ───────────────────────────────────────

  it('forge.setColor pushes update_material command', async () => {
    const handler = await setupWorker();
    const code = 'function onStart() { forge.setColor("e1", 1, 0, 0, 0.5); }';

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    const cmdMsg = mockPostMessage.mock.calls.find((c) => c[0]?.type === 'commands');
    expect(cmdMsg![0].commands).toContainEqual(
      expect.objectContaining({ cmd: 'update_material', entityId: 'e1', baseColor: [1, 0, 0, 0.5] })
    );
  });

  it('forge.setVisibility pushes set_visibility command', async () => {
    const handler = await setupWorker();
    const code = 'function onStart() { forge.setVisibility("e1", false); }';

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    const cmdMsg = mockPostMessage.mock.calls.find((c) => c[0]?.type === 'commands');
    expect(cmdMsg![0].commands).toContainEqual(
      expect.objectContaining({ cmd: 'set_visibility', entityId: 'e1', visible: false })
    );
  });

  // ─── Forge Logging ──────────────────────────────────────────────

  it('forge.warn and forge.error post messages with correct level', async () => {
    const handler = await setupWorker();
    const code = 'function onStart() { forge.warn("w"); forge.error("e"); }';

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', level: 'warn', message: 'w' })
    );
    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', level: 'error', message: 'e' })
    );
  });

  // ─── Forge Scene API ────────────────────────────────────────────

  it('forge.scene.getEntities returns entity list', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      var ents = forge.scene.getEntities();
      forge.log(ents.length.toString());
      forge.log(ents[0].name);
    }`;

    await handler(initMsg(
      [{ entityId: 'e1', enabled: true, source: code }],
      {
        entities: { e1: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } },
        entityInfos: { e1: { name: 'MyCube', type: 'cube', colliderRadius: 0.5 } },
      }
    ));

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: '1' })
    );
    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: 'MyCube' })
    );
  });

  it('forge.scene.findByName is case-insensitive partial match', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      var results = forge.scene.findByName("cube");
      forge.log(results.length.toString());
    }`;

    await handler(initMsg(
      [{ entityId: 'e1', enabled: true, source: code }],
      {
        entityInfos: { e1: { name: 'MyCube', type: 'cube', colliderRadius: 0.5 }, e2: { name: 'Sphere', type: 'sphere', colliderRadius: 0.5 } },
      }
    ));

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: '1' })
    );
  });

  it('forge.scene.getEntitiesInRadius finds nearby entities', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      var nearby = forge.scene.getEntitiesInRadius([0, 0, 0], 5);
      forge.log(nearby.length.toString());
    }`;

    await handler(initMsg(
      [{ entityId: 'e1', enabled: true, source: code }],
      {
        entities: {
          e1: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
          e2: { position: [3, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
          e3: { position: [100, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
        },
      }
    ));

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: '2' })
    );
  });

  it('forge.scene.load posts scene_load message', async () => {
    const handler = await setupWorker();
    const code = 'function onStart() { forge.scene.load("Level2", { type: "fade" }); }';

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'scene_load', sceneName: 'Level2', transition: { type: 'fade' } })
    );
  });

  it('forge.scene.restart posts scene_restart message', async () => {
    const handler = await setupWorker();
    const code = 'function onStart() { forge.scene.restart(); }';

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'scene_restart' })
    );
  });

  // ─── Forge Input API ────────────────────────────────────────────

  it('forge.input reads from inputState', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.log(forge.input.isPressed("jump") ? "yes" : "no");
      forge.log(forge.input.justPressed("fire") ? "yes" : "no");
      forge.log(forge.input.getAxis("horizontal").toString());
    }`;

    await handler(initMsg(
      [{ entityId: 'e1', enabled: true, source: code }],
      { inputState: { pressed: { jump: true }, justPressed: { fire: true }, justReleased: {}, axes: { horizontal: 0.75 } } }
    ));

    const logs = mockPostMessage.mock.calls.filter((c) => c[0]?.type === 'log').map((c) => c[0].message);
    expect(logs).toContain('yes');
    expect(logs).toContain('0.75');
  });

  it('forge.input.getAxis returns 0 for unset axis', async () => {
    const handler = await setupWorker();
    const code = 'function onStart() { forge.log(forge.input.getAxis("nonexistent").toString()); }';

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: '0' })
    );
  });

  // OP-04: forge.input resolves per-local-player state via the optional slot.
  it('forge.input(action, player) resolves each local player independently (physics.FR-1.OP-04)', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      // Both players name "attack"; only player 1 is pressing it this frame.
      forge.log("p0:" + (forge.input.isPressed("attack", 0) ? "on" : "off"));
      forge.log("p1:" + (forge.input.isPressed("attack", 1) ? "on" : "off"));
      forge.log("default:" + (forge.input.isPressed("attack") ? "on" : "off"));
      forge.log("axis0:" + forge.input.getAxis("move", 0).toString());
      forge.log("axis1:" + forge.input.getAxis("move", 1).toString());
    }`;

    await handler(initMsg(
      [{ entityId: 'e1', enabled: true, source: code }],
      {
        inputState: {
          // Player 0 (primary): not attacking, steering right.
          pressed: { attack: false },
          justPressed: {},
          justReleased: {},
          axes: { move: 1 },
          players: {
            // Player 1 (second local player): attacking, steering left.
            '1': {
              pressed: { attack: true },
              justPressed: {},
              justReleased: {},
              axes: { move: -1 },
            },
          },
        },
      }
    ));

    const logs = mockPostMessage.mock.calls.filter((c) => c[0]?.type === 'log').map((c) => c[0].message);
    expect(logs).toContain('p0:off');
    expect(logs).toContain('p1:on');
    expect(logs).toContain('default:off'); // no player arg == player 0
    expect(logs).toContain('axis0:1');
    expect(logs).toContain('axis1:-1');
  });

  it('forge.input for an unreported player slot reads as all-off, not a crash (physics.FR-1.OP-04)', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.log("p2:" + (forge.input.isPressed("attack", 2) ? "on" : "off"));
      forge.log("axis2:" + forge.input.getAxis("move", 2).toString());
    }`;

    await handler(initMsg(
      [{ entityId: 'e1', enabled: true, source: code }],
      { inputState: { pressed: { attack: true }, justPressed: {}, justReleased: {}, axes: { move: 1 } } }
    ));

    const logs = mockPostMessage.mock.calls.filter((c) => c[0]?.type === 'log').map((c) => c[0].message);
    expect(logs).toContain('p2:off');
    expect(logs).toContain('axis2:0');
  });

  // ─── Forge Physics API ──────────────────────────────────────────

  it('forge.physics.applyForce and applyImpulse push correct commands', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.physics.applyForce("e1", 1, 2, 3);
      forge.physics.applyImpulse("e1", 4, 5, 6);
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    const cmdMsg = mockPostMessage.mock.calls.find((c) => c[0]?.type === 'commands');
    expect(cmdMsg![0].commands).toContainEqual(
      expect.objectContaining({ cmd: 'apply_force', entityId: 'e1', force: [1, 2, 3], isImpulse: false })
    );
    expect(cmdMsg![0].commands).toContainEqual(
      expect.objectContaining({ cmd: 'apply_force', entityId: 'e1', force: [4, 5, 6], isImpulse: true })
    );
  });

  // `forge.physics.setVelocity` is GONE, along with six other methods whose
  // command the engine never armed (#9284). This asserts the removal rather
  // than deleting the case: while the method existed it pushed a command the
  // engine discarded, so a script calling it got no error and no effect, and
  // this test reported that as working. Calling it now throws a TypeError the
  // author can actually see.
  it('forge.physics.setVelocity no longer exists — it had no engine arm', async () => {
    const handler = await setupWorker();
    const code = 'function onStart() { forge.physics.setVelocity("e1", 10, 0, 0); }';

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    const cmdMsg = mockPostMessage.mock.calls.find((c) => c[0]?.type === 'commands');
    const commands = (cmdMsg?.[0]?.commands ?? []) as Array<{ cmd: string }>;
    expect(commands.some((c) => c.cmd === 'set_velocity')).toBe(false);
  });

  it('forge.physics.getContacts finds nearby entities', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      var contacts = forge.physics.getContacts("e1");
      forge.log(contacts.length.toString());
    }`;

    await handler(initMsg(
      [{ entityId: 'e1', enabled: true, source: code }],
      {
        entities: {
          e1: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
          e2: { position: [0.5, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
          e3: { position: [100, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
        },
        entityInfos: {
          e1: { name: 'A', type: 'cube', colliderRadius: 0.5 },
          e2: { name: 'B', type: 'cube', colliderRadius: 0.5 },
          e3: { name: 'C', type: 'cube', colliderRadius: 0.5 },
        },
      }
    ));

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: '1' })
    );
  });

  it('forge.physics.distanceTo returns distance or Infinity', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.log(forge.physics.distanceTo("e1", "e2").toFixed(1));
      forge.log(forge.physics.distanceTo("e1", "nonexistent").toString());
    }`;

    await handler(initMsg(
      [{ entityId: 'e1', enabled: true, source: code }],
      {
        entities: {
          e1: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
          e2: { position: [3, 4, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
        },
      }
    ));

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: '5.0' })
    );
    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: 'Infinity' })
    );
  });

  // ─── Forge Physics2D API ────────────────────────────────────────

  it('forge.physics2d pushes correct 2D physics commands', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.physics2d.applyForce("e1", 10, 20);
      forge.physics2d.applyImpulse("e1", 5, 10);
      forge.physics2d.setGravity(0, -20);
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    const cmdMsg = mockPostMessage.mock.calls.find((c) => c[0]?.type === 'commands');
    const cmds = cmdMsg![0].commands;
    expect(cmds).toContainEqual(expect.objectContaining({ cmd: 'apply_force2d', entityId: 'e1', forceX: 10, forceY: 20 }));
    expect(cmds).toContainEqual(expect.objectContaining({ cmd: 'apply_impulse2d', entityId: 'e1', impulseX: 5, impulseY: 10 }));
    expect(cmds).toContainEqual(expect.objectContaining({ cmd: 'set_gravity2d', gravityX: 0, gravityY: -20 }));
    // `setVelocity` and `setAngularVelocity` are gone: their commands had no
    // engine arm, so both pushed something the engine discarded (#9284).
    const names = (cmds as Array<{ cmd: string }>).map((c) => c.cmd);
    expect(names).not.toContain('set_velocity2d');
    expect(names).not.toContain('set_angular_velocity2d');
  });

  it('forge.physics2d.getVelocity reads from synced state', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      var v = forge.physics2d.getVelocity("e1");
      forge.log(v ? v.x.toString() : "null");
    }`;

    await handler(initMsg(
      [{ entityId: 'e1', enabled: true, source: code }],
      { physics2dVelocities: { e1: { velocity: [5, 10], angularVelocity: 1.5 } } }
    ));

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: '5' })
    );
  });


  // ─── forge.physics.isGrounded (PF-1214) ─────────────────────────

  it('forge.physics.isGrounded answers false for a character it has not been told about', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.log(forge.physics.isGrounded("e1") ? "grounded" : "airborne");
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    // No entry means "not a kinematic character, or never reported" — guessing
    // grounded would let a script jump off thin air on frame one.
    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: 'airborne' })
    );
  });

  it('forge.physics.isGrounded reads the ground contact synced at init', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.log(forge.physics.isGrounded("e1") ? "grounded" : "airborne");
    }`;

    await handler(initMsg(
      [{ entityId: 'e1', enabled: true, source: code }],
      { groundedStates: { e1: true } }
    ));

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: 'grounded' })
    );
  });

  it('tick refreshes the grounded mirror so a script sees the character leave the floor', async () => {
    const handler = await setupWorker();
    const code = `function onUpdate(dt) {
      forge.log(forge.physics.isGrounded("e1") ? "grounded" : "airborne");
    }`;

    await handler(initMsg(
      [{ entityId: 'e1', enabled: true, source: code }],
      { groundedStates: { e1: true } }
    ));
    await handler({ data: { type: 'tick', dt: 0.016, groundedStates: { e1: false } } });

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: 'airborne' })
    );
  });

  it('a tick that carries no grounded map leaves the last known contact in place', async () => {
    const handler = await setupWorker();
    const code = `function onUpdate(dt) {
      forge.log(forge.physics.isGrounded("e1") ? "grounded" : "airborne");
    }`;

    await handler(initMsg(
      [{ entityId: 'e1', enabled: true, source: code }],
      { groundedStates: { e1: true } }
    ));
    await handler({ data: { type: 'tick', dt: 0.016 } });

    const logs = mockPostMessage.mock.calls.filter((c) => c[0]?.type === 'log').map((c) => c[0].message);
    expect(logs).toContain('grounded');
    expect(logs).not.toContain('airborne');
  });

  it('forge.physics.isGrounded does not resolve prototype keys as ground', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.log(forge.physics.isGrounded("constructor") ? "grounded" : "airborne");
      forge.log(forge.physics.isGrounded("toString") ? "grounded" : "airborne");
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    const logs = mockPostMessage.mock.calls.filter((c) => c[0]?.type === 'log').map((c) => c[0].message);
    expect(logs).toEqual(['airborne', 'airborne']);
  });

  // ─── Forge Audio API ────────────────────────────────────────────

  it('forge.audio play/stop/pause push commands and track state', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.audio.play("a1");
      forge.log(forge.audio.isPlaying("a1") ? "playing" : "stopped");
      forge.audio.stop("a1");
      forge.log(forge.audio.isPlaying("a1") ? "playing" : "stopped");
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    const logs = mockPostMessage.mock.calls.filter((c) => c[0]?.type === 'log').map((c) => c[0].message);
    expect(logs).toContain('playing');
    expect(logs).toContain('stopped');

    const cmdMsg = mockPostMessage.mock.calls.find((c) => c[0]?.type === 'commands');
    expect(cmdMsg![0].commands).toContainEqual(expect.objectContaining({ cmd: 'play_audio', entityId: 'a1' }));
    expect(cmdMsg![0].commands).toContainEqual(expect.objectContaining({ cmd: 'stop_audio', entityId: 'a1' }));
  });

  it('forge.audio.setVolume and setPitch push set_audio commands', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.audio.setVolume("a1", 0.5);
      forge.audio.setPitch("a1", 1.5);
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    const cmdMsg = mockPostMessage.mock.calls.find((c) => c[0]?.type === 'commands');
    expect(cmdMsg![0].commands).toContainEqual(expect.objectContaining({ cmd: 'set_audio', entityId: 'a1', volume: 0.5 }));
    expect(cmdMsg![0].commands).toContainEqual(expect.objectContaining({ cmd: 'set_audio', entityId: 'a1', pitch: 1.5 }));
  });

  it('forge.audio.playOneShot pushes audio_play_one_shot command', async () => {
    const handler = await setupWorker();
    const code = 'function onStart() { forge.audio.playOneShot("sfx_boom", { position: [1, 2, 3], volume: 0.8 }); }';

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    const cmdMsg = mockPostMessage.mock.calls.find((c) => c[0]?.type === 'commands');
    expect(cmdMsg![0].commands).toContainEqual(
      expect.objectContaining({ cmd: 'audio_play_one_shot', assetId: 'sfx_boom', position: [1, 2, 3], volume: 0.8 })
    );
  });

  it('forge.audio.crossfade pushes audio_crossfade command', async () => {
    const handler = await setupWorker();
    const code = 'function onStart() { forge.audio.crossfade("a1", "a2", 1000); }';

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    const cmdMsg = mockPostMessage.mock.calls.find((c) => c[0]?.type === 'commands');
    expect(cmdMsg![0].commands).toContainEqual(
      expect.objectContaining({ cmd: 'audio_crossfade', fromEntityId: 'a1', toEntityId: 'a2', durationMs: 1000 })
    );
  });

  // ─── Forge Camera API ───────────────────────────────────────────

  it('forge.camera APIs push correct commands', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.camera.follow("e1", [0, 5, -10]);
      forge.camera.stopFollow();
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    const cmdMsg = mockPostMessage.mock.calls.find((c) => c[0]?.type === 'commands');
    const cmds = cmdMsg![0].commands;
    expect(cmds).toContainEqual(expect.objectContaining({ cmd: 'camera_follow', entityId: 'e1', offset: [0, 5, -10] }));
    expect(cmds).toContainEqual(expect.objectContaining({ cmd: 'camera_stop_follow' }));
    // `setPosition` and `lookAt` are gone: `camera_set_position` and
    // `camera_look_at` have no engine arm, so both pushed a command the engine
    // discarded and the camera never moved (#9284).
    const names = (cmds as Array<{ cmd: string }>).map((c) => c.cmd);
    expect(names).not.toContain('camera_set_position');
    expect(names).not.toContain('camera_look_at');
  });

  it('forge.camera.setMode and shake post messages', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.camera.setMode("firstPerson");
      forge.camera.shake(0.5, 1.0);
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'camera_set_mode', mode: 'firstPerson' })
    );
    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'camera_shake', intensity: 0.5, duration: 1.0 })
    );
  });

  // ─── Forge UI/HUD API ──────────────────────────────────────────

  it('forge.ui.showText and updateText produce UI updates', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.ui.showText("score", "Score: 0", 10, 10, { fontSize: 32, color: "red" });
      forge.ui.updateText("score", "Score: 100");
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    const uiMsg = mockPostMessage.mock.calls.find((c) => c[0]?.type === 'ui');
    expect(uiMsg).toBeDefined();
    expect(uiMsg![0].elements).toContainEqual(
      expect.objectContaining({ id: 'score', text: 'Score: 100', x: 10, y: 10, fontSize: 32, color: 'red' })
    );
  });

  it('forge.ui.removeText removes element', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.ui.showText("temp", "Hi", 0, 0);
      forge.ui.removeText("temp");
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    const uiMsg = mockPostMessage.mock.calls.find((c) => c[0]?.type === 'ui');
    expect(uiMsg![0].elements).toHaveLength(0);
  });

  it('forge.ui.clear removes all elements', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.ui.showText("a", "A", 0, 0);
      forge.ui.showText("b", "B", 0, 0);
      forge.ui.clear();
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    const uiMsg = mockPostMessage.mock.calls.find((c) => c[0]?.type === 'ui');
    expect(uiMsg![0].elements).toHaveLength(0);
  });

  it('forge.ui screen management posts messages', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.ui.showScreen("hud");
      forge.ui.hideScreen("menu");
      forge.ui.toggleScreen("settings");
      forge.ui.hideAllScreens();
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'ui_screen', action: 'show', target: 'hud' }));
    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'ui_screen', action: 'hide', target: 'menu' }));
    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'ui_screen', action: 'toggle', target: 'settings' }));
    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'ui_screen', action: 'hide_all' }));
  });

  it('forge.ui widget manipulation posts messages', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.ui.setWidgetText("hud", "score", "100");
      forge.ui.setWidgetVisible("hud", "health", false);
      forge.ui.setWidgetStyle("hud", "bar", { width: "50%" });
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'ui_widget', action: 'set_text', screen: 'hud', widget: 'score', text: '100' }));
    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'ui_widget', action: 'set_visible', screen: 'hud', widget: 'health', visible: false }));
    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'ui_widget', action: 'set_style', screen: 'hud', widget: 'bar', style: { width: '50%' } }));
  });

  // ─── Forge Dialogue API ─────────────────────────────────────────

  it('forge.dialogue posts correct messages', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.dialogue.start("tree1");
      forge.dialogue.advance();
      forge.dialogue.setVariable("tree1", "gold", 100);
      forge.dialogue.end();
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'dialogue_start', treeId: 'tree1' }));
    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'dialogue_advance' }));
    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'dialogue_set_variable', treeId: 'tree1', key: 'gold', value: 100 }));
    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'dialogue_end' }));
  });

  // ─── Forge Particles API ────────────────────────────────────────

  it('forge.particles pushes correct commands', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.particles.setPreset("e1", "fire");
      forge.particles.enable("e1");
      forge.particles.disable("e1");
      forge.particles.burst("e1");
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    const cmdMsg = mockPostMessage.mock.calls.find((c) => c[0]?.type === 'commands');
    const cmds = cmdMsg![0].commands;
    expect(cmds).toContainEqual(expect.objectContaining({ cmd: 'set_particle_preset', entityId: 'e1', preset: 'fire' }));
    expect(cmds).toContainEqual(expect.objectContaining({ cmd: 'toggle_particle', entityId: 'e1', enabled: true }));
    expect(cmds).toContainEqual(expect.objectContaining({ cmd: 'toggle_particle', entityId: 'e1', enabled: false }));
    expect(cmds).toContainEqual(expect.objectContaining({ cmd: 'burst_particle', entityId: 'e1' }));
  });

  // ─── Forge Animation API ───────────────────────────────────────

  it('forge.animation pushes correct commands', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.animation.play("e1", "walk", 0.5);
      forge.animation.pause("e1");
      forge.animation.resume("e1");
      forge.animation.stop("e1");
      forge.animation.setSpeed("e1", 2.0);
      forge.animation.setLoop("e1", false);
      forge.animation.setBlendWeight("e1", "run", 0.7);
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    const cmdMsg = mockPostMessage.mock.calls.find((c) => c[0]?.type === 'commands');
    const cmds = cmdMsg![0].commands;
    expect(cmds).toContainEqual(expect.objectContaining({ cmd: 'play_animation', entityId: 'e1', clipName: 'walk', crossfadeSecs: 0.5 }));
    expect(cmds).toContainEqual(expect.objectContaining({ cmd: 'pause_animation', entityId: 'e1' }));
    expect(cmds).toContainEqual(expect.objectContaining({ cmd: 'resume_animation', entityId: 'e1' }));
    expect(cmds).toContainEqual(expect.objectContaining({ cmd: 'stop_animation', entityId: 'e1' }));
    expect(cmds).toContainEqual(expect.objectContaining({ cmd: 'set_animation_speed', entityId: 'e1', speed: 2.0 }));
    expect(cmds).toContainEqual(expect.objectContaining({ cmd: 'set_animation_loop', entityId: 'e1', looping: false }));
    expect(cmds).toContainEqual(expect.objectContaining({ cmd: 'set_animation_blend_weight', entityId: 'e1', clipName: 'run', weight: 0.7 }));
  });

  // ─── Forge Tilemap API ──────────────────────────────────────────

  it('forge.tilemap.getTile reads from synced state', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.log(String(forge.tilemap.getTile("tm1", 1, 0, 0)));
      forge.log(String(forge.tilemap.getTile("tm1", 5, 5, 0)));
    }`;

    await handler(initMsg(
      [{ entityId: 'e1', enabled: true, source: code }],
      {
        tilemapStates: {
          tm1: {
            tileSize: [32, 32],
            mapSize: [3, 3],
            layers: [{ tiles: [0, 1, 2, 3, 4, 5, 6, 7, 8] }],
            origin: 'TopLeft' as const,
          },
        },
      }
    ));

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: '1' })
    );
    // Out of bounds returns null
    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: 'null' })
    );
  });

  it('queues a shape edit while reads wait for the next engine snapshot', async () => {
    const handler = await setupWorker();
    const tilemap = {
      tileSize: [16, 16], mapSize: [2, 1], origin: 'TopLeft',
      layers: [{ tiles: [1, 2], collisionShapes: ['halfTop', 'none'] }],
    };
    const source = `function onStart() {
      forge.tilemap.setCollisionShape("tm1", 0.8, 0.2, "full", 0.9);
      forge.log(String(forge.tilemap.getCollisionShape("tm1", 0, 0)));
    }
    function onUpdate() { forge.log(String(forge.tilemap.getCollisionShape("tm1", 0, 0))); }`;
    await handler(initMsg(
      [{ entityId: 'e1', enabled: true, source }],
      { tilemapStates: { tm1: tilemap } },
    ));

    expect(pushedCommands()).toEqual([
      { cmd: 'set_tile_collision_shape', entityId: 'tm1', layer: 0, x: 0, y: 0, shape: 'full' },
    ]);
    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'log', message: 'halfTop' }));

    await handler({ data: {
      type: 'tick', dt: 0.016,
      tilemapStates: { tm1: { ...tilemap, layers: [{ tiles: [1, 2], collisionShapes: ['full', 'none'] }] } },
    } });

    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'log', message: 'full' }));
  });

  it('reads absent shapes as none and invalid or missing cells as null', async () => {
    const handler = await setupWorker();
    const source = `function onStart() {
      forge.log(JSON.stringify([
        forge.tilemap.getCollisionShape("tm1", 0, 0),
        forge.tilemap.getCollisionShape("tm1", 0.5, 0),
        forge.tilemap.getCollisionShape("tm1", NaN, 0),
        forge.tilemap.getCollisionShape("tm1", 2, 0),
        forge.tilemap.getCollisionShape("tm1", 0, 0, 9),
        forge.tilemap.getCollisionShape("__proto__", 0, 0)
      ]));
    }`;
    await handler(initMsg(
      [{ entityId: 'e1', enabled: true, source }],
      { tilemapStates: { tm1: { tileSize: [16, 16], mapSize: [2, 1], layers: [{ tiles: [1] }], origin: 'TopLeft' } } },
    ));
    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: 'log', message: '["none",null,null,null,null,null]',
    }));
    expect(pushedCommands()).toEqual([]);
  });

  it.each([
    { call: 'forge.tilemap.setCollisionShape("tm1", 0, 0, "wedge")', error: 'unknown collision shape' },
    { call: 'forge.tilemap.setCollisionShape("tm1", NaN, 0, "full")', error: 'finite number' },
    { call: 'forge.tilemap.setCollisionShape("tm1", 0x100000000, 0, "full")', error: 'must be <=' },
    { call: 'forge.tilemap.setCollisionShape("tm1", -1, 0, "full")', error: 'must be >=' },
    { call: 'forge.tilemap.setCollisionShape("tm1", 3, 0, "full")', error: 'cell is unavailable' },
    { call: 'forge.tilemap.setCollisionShape("missing", 0, 0, "full")', error: 'cell is unavailable' },
  ])('rejects an invalid script shape request: $call', async ({ call, error }) => {
    const handler = await setupWorker();
    await handler(initMsg(
      [{ entityId: 'e1', enabled: true, source: `function onStart() { ${call}; }` }],
      { tilemapStates: { tm1: { tileSize: [16, 16], mapSize: [1, 1], layers: [{ tiles: [1] }], origin: 'TopLeft' } } },
    ));
    expect(pushedCommands()).toEqual([]);
    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: 'error', message: expect.stringContaining(error),
    }));
  });

  it('forge.tilemap.getCollisionShape reads authored shapes, defaults, and nulls (OP-04)', async () => {
    const handler = await setupWorker();
    // Distinct prefixes so each assertion pins WHICH call produced the value —
    // several calls return 'none'/'null', and a bare message match would let one
    // path stand in for another.
    const code = `function onStart() {
      forge.log("authored=" + forge.tilemap.getCollisionShape("tm1", 2, 0, 0));
      forge.log("cellDefault=" + forge.tilemap.getCollisionShape("tm1", 0, 0, 0));
      forge.log("noArray=" + forge.tilemap.getCollisionShape("tm1", 0, 0, 1));
      forge.log("oobCoord=" + forge.tilemap.getCollisionShape("tm1", 9, 9, 0));
      forge.log("oobLayer=" + forge.tilemap.getCollisionShape("tm1", 0, 0, 5));
      forge.log("noTilemap=" + forge.tilemap.getCollisionShape("nope", 0, 0, 0));
    }`;

    await handler(initMsg(
      [{ entityId: 'e1', enabled: true, source: code }],
      {
        tilemapStates: {
          tm1: {
            tileSize: [32, 32],
            mapSize: [3, 3],
            layers: [
              // Layer 0 carries a shapes array; idx 2 (x=2,y=0) is authored full.
              { tiles: [0, 1, 2, 3, 4, 5, 6, 7, 8], collisionShapes: ['none', 'none', 'full', 'none', 'none', 'none', 'none', 'none', 'none'] },
              // Layer 1 has no collisionShapes array at all → every cell 'none'.
              { tiles: [0, 1, 2, 3, 4, 5, 6, 7, 8] },
            ],
            origin: 'TopLeft' as const,
          },
        },
      }
    ));

    const logged = (msg: string) =>
      expect(mockPostMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'log', message: msg })
      );
    logged('authored=full');       // authored cell returns its shape
    logged('cellDefault=none');    // array present, cell defaults to 'none'
    logged('noArray=none');        // layer with no shapes array → 'none'
    logged('oobCoord=null');       // (9,9) outside the 3x3 map → null
    logged('oobLayer=null');       // layer index 5 unknown → null
    logged('noTilemap=null');      // unknown tilemap → null
  });

  it('forge.tilemap.setTile and fillRect push real engine commands', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.tilemap.setTile("tm1", 0, 0, 5);
      forge.tilemap.setTile("tm1", 1, 0, null);
      forge.tilemap.fillRect("tm1", 0, 0, 2, 2, 1);
      forge.tilemap.clearTile("tm1", 4, 4);
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    const cmdMsg = mockPostMessage.mock.calls.find((c) => c[0]?.type === 'commands');
    // Asserted whole, not with objectContaining: for a dispatch the payload IS
    // the behaviour, and `set_tile`/`tilemapId`/`tileId` type-checked and looked
    // right for the engine's whole life while being silently dropped (PF-1181).
    expect(cmdMsg![0].commands).toEqual([
      { cmd: 'paint_tile', entityId: 'tm1', layer: 0, x: 0, y: 0, tileIndex: 5 },
      { cmd: 'erase_tile', entityId: 'tm1', layer: 0, x: 1, y: 0 },
      {
        cmd: 'fill_tiles',
        entityId: 'tm1',
        layer: 0,
        tiles: [
          { x: 0, y: 0, tileIndex: 1 },
          { x: 1, y: 0, tileIndex: 1 },
          { x: 0, y: 1, tileIndex: 1 },
          { x: 1, y: 1, tileIndex: 1 },
        ],
      },
      { cmd: 'erase_tile', entityId: 'tm1', layer: 0, x: 4, y: 4 },
    ]);
  });

  it('forge.tilemap.fillRect erases in ONE fill_tiles when the tile is null', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.tilemap.fillRect("tm1", 2, 3, 2, 1, null, 1);
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    // `fill_tiles` carries `tileIndex: null` as an erase, so a null fill is one
    // command. Expanding it into one `erase_tile` per cell was the bug: the
    // worker caps a frame at MAX_COMMANDS_PER_FRAME (100) and DROPS the excess,
    // so a clear of anything past a 10x10 rect silently applied in part.
    expect(pushedCommands()).toEqual([
      {
        cmd: 'fill_tiles',
        entityId: 'tm1',
        layer: 1,
        tiles: [
          { x: 2, y: 3, tileIndex: null },
          { x: 3, y: 3, tileIndex: null },
        ],
      },
    ]);
  });

  it('forge.tilemap.fillRect at exactly the cell cap emits one fill_tiles', async () => {
    const handler = await setupWorker();
    const { TILEMAP_FILL_MAX_CELLS } = await import('../scriptWorker');
    const code = `function onStart() {
      forge.tilemap.fillRect("tm1", 0, 0, ${TILEMAP_FILL_MAX_CELLS}, 1, 3);
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    const pushed = pushedCommands();
    expect(pushed).toHaveLength(1);
    expect(pushed[0].cmd).toBe('fill_tiles');
    const tiles = pushed[0].tiles as Array<Record<string, unknown>>;
    // Materialized so a hole reads as an explicit `undefined` rather than being
    // skipped by the comparison — a length check alone is satisfied by a sparse
    // array just as readily as a dense one.
    expect(Array.from(tiles)).toHaveLength(TILEMAP_FILL_MAX_CELLS);
    expect(tiles[0]).toEqual({ x: 0, y: 0, tileIndex: 3 });
    expect(tiles[TILEMAP_FILL_MAX_CELLS - 1]).toEqual({
      x: TILEMAP_FILL_MAX_CELLS - 1,
      y: 0,
      tileIndex: 3,
    });
  });

  it('forge.tilemap.fillRect one cell past the cap throws and pushes nothing', async () => {
    const handler = await setupWorker();
    const { TILEMAP_FILL_MAX_CELLS } = await import('../scriptWorker');
    const code = `function onStart() {
      forge.tilemap.fillRect("tm1", 0, 0, ${TILEMAP_FILL_MAX_CELLS + 1}, 1, 3);
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    // Nothing partial: the throw happens before the first tile is built, so the
    // script author sees an error instead of a fill that applied in part.
    expect(pushedCommands()).toEqual([]);
    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'error',
        message: expect.stringContaining(`${TILEMAP_FILL_MAX_CELLS}-cell limit`),
      })
    );
  });

  it('forge.tilemap.fillRect cell cap leaves room for the payload guard', async () => {
    const { TILEMAP_FILL_MAX_CELLS } = await import('../scriptWorker');
    const { MAX_COMMAND_PAYLOAD_CONTAINERS } = await import('@/lib/engine/commandPayloadGuard');
    // A fill of N cells is N + 2 containers: the payload object, the `tiles`
    // array, and one object per cell. A cap that did not account for the two
    // would build the largest allowed payload and then have the dispatch guard
    // refuse it — work done to produce a silent no-op.
    expect(TILEMAP_FILL_MAX_CELLS + 2).toBeLessThanOrEqual(MAX_COMMAND_PAYLOAD_CONTAINERS);
    // And it must not be needlessly small either, or the cap becomes a second
    // limit nobody knows about.
    expect(TILEMAP_FILL_MAX_CELLS + 2).toBe(MAX_COMMAND_PAYLOAD_CONTAINERS);
  });

  it('forgeTypes fillRect cap prose matches the exported constant', async () => {
    const { TILEMAP_FILL_MAX_CELLS } = await import('../scriptWorker');
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');

    // Fail closed on an unreadable file: readFileSync throws, which is a
    // failure, never a vacuous pass. (__dirname, not import.meta.url — the
    // jsdom environment does not give this module a file: URL.)
    const src = readFileSync(join(__dirname, '..', 'forgeTypes.ts'), 'utf8');

    // forge.tilemap.fillRect's doc comment states the cap as a literal, so it
    // is a second copy of TILEMAP_FILL_MAX_CELLS. Monaco shows that comment to
    // script authors; nothing else checks the number in it.
    const matches = [...src.matchAll(/Capped at ([\d,]+) cells/g)];
    if (matches.length !== 1) {
      throw new Error(
        `forgeTypes.ts must carry exactly one "Capped at N cells" sentence, found ${matches.length}. ` +
        'Zero means the pin has nothing to check; more than one means a second copy appeared unpinned.'
      );
    }

    const documented = Number(matches[0][1].replace(/,/g, ''));
    expect(Number.isInteger(documented)).toBe(true);
    expect(documented).toBe(TILEMAP_FILL_MAX_CELLS);

    // The sentence must keep naming the test that pins it, or the pointer rots
    // while the number happens to stay right. Name THIS test, not just the
    // file: two comments in forgeTypes.ts point here, so a bare
    // '__tests__/scriptWorker.test.ts' is satisfied by the other one and
    // deleting this pointer would stay green. Flatten first -- the sentence
    // wraps across comment lines.
    const flatSrc = src.replace(/^\s*\*\s?/gm, ' ').replace(/\s+/g, ' ');
    expect(flatSrc).toContain(
      'the "forgeTypes fillRect cap prose" test in __tests__/scriptWorker.test.ts',
    );
  });

  it('forgeTypes tile field bound prose matches the exported constant', async () => {
    const { TILE_FIELD_MAX } = await import('../scriptWorker');
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');

    // Fail closed on an unreadable file, same as the cap pin above.
    const src = readFileSync(join(__dirname, '..', 'forgeTypes.ts'), 'utf8');

    // The tilemap namespace comment states the u32 ceiling as a literal, so it
    // is a second copy of TILE_FIELD_MAX. Monaco shows that comment to script
    // authors, and it is the only place the bound is written in prose.
    //
    // Pin the SCOPE with the number, not the number alone. The bound holds for
    // the three writing calls and for nothing else: getTile returns null for an
    // out-of-range coordinate and the coordinate-conversion helpers bound
    // nothing, so a sentence that said "every tilemap call" would be a promise
    // of a named error that two thirds of the namespace does not keep. A pin on
    // the digits alone cannot tell those two sentences apart.
    //
    // Flatten first: the claim wraps across comment lines, so matching the raw
    // file would pin only where the line breaks happen to fall.
    const flat = src.replace(/^\s*\*\s?/gm, ' ').replace(/\s+/g, ' ');
    const matches = [...flat.matchAll(
      /setTile, fillRect and clearTile floor every x, y, w, h, layer and tileId they are given; each must be >= 0 and must not exceed ([\d,]+)/g
    )];
    if (matches.length !== 1) {
      throw new Error(
        'forgeTypes.ts must carry exactly one sentence scoping the tile field bound to setTile, ' +
        `fillRect and clearTile over x, y, w, h, layer and tileId, found ${matches.length}. ` +
        'Zero means the pin has nothing to check (the wording drifted, or a call was added to or ' +
        'dropped from the list); more than one means a second copy appeared unpinned.'
      );
    }

    // And the counter-claim: getTile is the call authors reach for first, and
    // it is the one the bound does not cover.
    expect(flat).toContain('getTile floors nothing and throws nothing');

    const documented = Number(matches[0][1].replace(/,/g, ''));
    expect(Number.isInteger(documented)).toBe(true);
    expect(documented).toBe(TILE_FIELD_MAX);

    // The sentence must keep naming the constant it mirrors and the test that
    // pins it, or the pointer rots while the number happens to stay right.
    // Name THIS test, not just the file: the fillRect cap comment further down
    // points here too, so a bare '__tests__/scriptWorker.test.ts' would be
    // satisfied by that one and deleting this pointer would stay green.
    expect(src).toContain('TILE_FIELD_MAX');
    expect(flat).toContain(
      'the "forgeTypes tile field bound prose" test in __tests__/scriptWorker.test.ts',
    );
  });

  it('script-api.md tile field bound prose matches the exported constant', async () => {
    const { TILE_FIELD_MAX } = await import('../scriptWorker');
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');

    // Third copy of the same number, and the one a script author is most
    // likely to be reading: forgeTypes.ts only reaches someone typing in
    // Monaco. Fail closed on an unreadable file, same as the two pins above.
    const src = readFileSync(
      join(__dirname, '..', '..', '..', '..', '..', 'docs', 'reference', 'script-api.md'),
      'utf8',
    );

    // Same reason the forgeTypes pin covers the scope and not just the digits:
    // this sentence used to say "Every coordinate, layer and tile index",
    // which promised a throw from getTile, which returns null instead.
    const flat = src.replace(/\s+/g, ' ');
    const matches = [...flat.matchAll(
      /`setTile`, `fillRect` and `clearTile` floor every `x`, `y`, `w`, `h`, `layer` and `tileId` before sending[^.]*\. The floored value must then be at least `0` and must not exceed `([\d,]+)`/g
    )];
    if (matches.length !== 1) {
      throw new Error(
        'docs/reference/script-api.md must carry exactly one sentence scoping the tile field bound ' +
        `to setTile, fillRect and clearTile over x, y, w, h, layer and tileId, found ${matches.length}. ` +
        'Zero means the pin has nothing to check (the wording drifted, or a call was added to or ' +
        'dropped from the list); more than one means a second copy appeared unpinned.'
      );
    }

    const documented = Number(matches[0][1].replace(/,/g, ''));
    expect(Number.isInteger(documented)).toBe(true);
    expect(documented).toBe(TILE_FIELD_MAX);

    // The read-side counter-claim and the fillRect far edge are the two parts
    // of the contract a reader cannot infer from the bound itself.
    expect(flat).toContain('`getTile` floors nothing and throws nothing');
    expect(flat).toContain('`x + w - 1` and `y + h - 1` must each stay within the');

    // And the pointer back here, named by test rather than by file for the
    // same reason as the two forgeTypes pins.
    expect(flat).toContain(
      '"script-api.md tile field bound prose matches the exported constant" in ' +
      'web/src/lib/scripting/__tests__/scriptWorker.test.ts',
    );
  });

  it('forge.tilemap.resize throws and pushes nothing', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.tilemap.setTile("tm1", 0, 0, 5);
      forge.tilemap.resize("tm1", 10, 10);
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    // The setTile before it still rides; only the unsupported call fails.
    expect(pushedCommands()).toEqual([
      { cmd: 'paint_tile', entityId: 'tm1', layer: 0, x: 0, y: 0, tileIndex: 5 },
    ]);
    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'error',
        message: expect.stringContaining(
          'forge.tilemap.resize is not supported: the engine has no tilemap resize command'
        ),
      })
    );
  });

  it('forge.tilemap floors fractional tile coordinates', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.tilemap.setTile("tm1", 1.9, 2.4, 5);
      forge.tilemap.clearTile("tm1", 3.7, 0.2);
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    // The engine reads x/y with serde's `as_u64()`, which returns `None` for a
    // fractional number — and a `None` there fails the WHOLE command, so an
    // un-floored 1.9 dropped the write entirely and reported nothing.
    expect(pushedCommands()).toEqual([
      { cmd: 'paint_tile', entityId: 'tm1', layer: 0, x: 1, y: 2, tileIndex: 5 },
      { cmd: 'erase_tile', entityId: 'tm1', layer: 0, x: 3, y: 0 },
    ]);
  });

  it.each([
    ['setTile', 'x', 'forge.tilemap.setTile("tm1", -1, 0, 5)'],
    ['setTile', 'y', 'forge.tilemap.setTile("tm1", 0, -2, 5)'],
    ['setTile', 'layer', 'forge.tilemap.setTile("tm1", 0, 0, 5, -1)'],
    ['setTile', 'tileId', 'forge.tilemap.setTile("tm1", 0, 0, -5)'],
    ['clearTile', 'x', 'forge.tilemap.clearTile("tm1", -1, 0)'],
    ['setCollisionShape', 'layer', 'forge.tilemap.setCollisionShape("tm1", 0, 0, "full", -1)'],
    ['setCollisionShape', 'y', 'forge.tilemap.setCollisionShape("tm1", 0, -2, "full")'],
    ['setCollisionShape', 'x', 'forge.tilemap.setCollisionShape("tm1", -1, 0, "full")'],
    ['fillRect', 'x', 'forge.tilemap.fillRect("tm1", -1, 0, 2, 2, 1)'],
    ['fillRect', 'w', 'forge.tilemap.fillRect("tm1", 0, 0, -2, 2, 1)'],
  ])('forge.tilemap.%s rejects a negative %s and pushes nothing', async (_api, param, call) => {
    const handler = await setupWorker();
    const code = `function onStart() { ${call}; }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    expect(pushedCommands()).toEqual([]);
    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'error',
        message: expect.stringContaining(`${param} must be >= 0`),
      })
    );
  });

  it.each([
    ['NaN', 'forge.tilemap.setTile("tm1", 0/0, 0, 5)'],
    ['Infinity via setCollisionShape', 'forge.tilemap.setCollisionShape("tm1", 0, 1/0, "full")'],
    ['NaN via setCollisionShape', 'forge.tilemap.setCollisionShape("tm1", 0/0, 0, "full")'],
    ['Infinity', 'forge.tilemap.fillRect("tm1", 0, 0, 1/0, 1, 5)'],
  ])('forge.tilemap rejects a non-finite coordinate (%s) and pushes nothing', async (_label, call) => {
    const handler = await setupWorker();
    const code = `function onStart() { ${call}; }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    // `Math.floor(NaN)` is `NaN`, which compares false against every bound, so
    // an unchecked NaN silently produced either no commands at all or a payload
    // the engine refuses whole.
    expect(pushedCommands()).toEqual([]);
    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'error',
        message: expect.stringContaining('must be a finite number'),
      })
    );
  });

  it.each([
    ['setTile', 'x', 'forge.tilemap.setTile("tm1", TOO_BIG, 0, 5)'],
    ['setTile', 'y', 'forge.tilemap.setTile("tm1", 0, TOO_BIG, 5)'],
    ['setTile', 'layer', 'forge.tilemap.setTile("tm1", 0, 0, 5, TOO_BIG)'],
    ['setTile', 'tileId', 'forge.tilemap.setTile("tm1", 0, 0, TOO_BIG)'],
    ['clearTile', 'x', 'forge.tilemap.clearTile("tm1", TOO_BIG, 0)'],
    ['setCollisionShape', 'layer', 'forge.tilemap.setCollisionShape("tm1", 0, 0, "full", TOO_BIG)'],
    ['setCollisionShape', 'y', 'forge.tilemap.setCollisionShape("tm1", 0, TOO_BIG, "full")'],
    ['setCollisionShape', 'x', 'forge.tilemap.setCollisionShape("tm1", TOO_BIG, 0, "full")'],
    ['fillRect', 'x', 'forge.tilemap.fillRect("tm1", TOO_BIG, 0, 2, 2, 1)'],
    ['fillRect', 'layer', 'forge.tilemap.fillRect("tm1", 0, 0, 2, 2, 1, TOO_BIG)'],
  ])('forge.tilemap.%s rejects a %s past TILE_FIELD_MAX and pushes nothing', async (_api, param, call) => {
    const handler = await setupWorker();
    const { TILE_FIELD_MAX } = await import('../scriptWorker');
    const code = `function onStart() {
      var TOO_BIG = ${TILE_FIELD_MAX} + 1;
      ${call};
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    // The engine reads these with `as_u64()? as usize`, which TRUNCATES on
    // wasm32: an x of TILE_FIELD_MAX + 4 arrived as 3 and was written as an
    // ordinary in-range cell. The engine now refuses it (tile_field_u32), and
    // refusing here too means the script author sees a named error instead of a
    // command that vanishes.
    expect(pushedCommands()).toEqual([]);
    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'error',
        // The value as well as the field and the limit: the changeset and both
        // doc comments claim the error names all three, and asserting only the
        // first two leaves that claim held by prose. Deleting the `, got ...`
        // half of tileInt's message used to keep every test green.
        message: expect.stringContaining(
          `${param} must be <= ${TILE_FIELD_MAX}, got ${TILE_FIELD_MAX + 1}`,
        ),
      })
    );
  });

  it('forge.tilemap.setTile accepts TILE_FIELD_MAX itself', async () => {
    const handler = await setupWorker();
    const { TILE_FIELD_MAX } = await import('../scriptWorker');
    const code = `function onStart() {
      forge.tilemap.setTile("tm1", ${TILE_FIELD_MAX}, ${TILE_FIELD_MAX}, ${TILE_FIELD_MAX});
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    // The bound is inclusive on both sides of the language boundary. A guard
    // that refused TILE_FIELD_MAX would satisfy every rejection case above
    // while breaking legitimate callers, so the boundary is pinned from both
    // directions.
    expect(pushedCommands()).toEqual([
      {
        cmd: 'paint_tile',
        entityId: 'tm1',
        layer: 0,
        x: TILE_FIELD_MAX,
        y: TILE_FIELD_MAX,
        tileIndex: TILE_FIELD_MAX,
      },
    ]);
  });

  it('forge.tilemap.setTile floors BEFORE bounding, so MAX + 0.5 rides as MAX', async () => {
    const handler = await setupWorker();
    const { TILE_FIELD_MAX } = await import('../scriptWorker');
    const code = `function onStart() {
      forge.tilemap.setTile("tm1", ${TILE_FIELD_MAX} + 0.5, 0, 5);
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    // tileInt's docstring states this order of operations: the bound is checked
    // AFTER flooring, so a fractional value is judged on the integer the engine
    // would actually receive. Checking the bound first would reject this call,
    // and every other test in the file would still pass -- the two orders differ
    // only in the half-open interval (MAX, MAX + 1), which nothing else visits.
    //
    // It is not a hypothetical interval. worldToTile-style arithmetic produces
    // fractional coordinates as a matter of course, and flooring them is the
    // whole reason tileInt floors rather than refusing non-integers outright.
    expect(pushedCommands()).toEqual([
      { cmd: 'paint_tile', entityId: 'tm1', layer: 0, x: TILE_FIELD_MAX, y: 0, tileIndex: 5 },
    ]);
  });

  it('forge.tilemap.setTile still rejects a fractional value whose floor passes TILE_FIELD_MAX', async () => {
    const handler = await setupWorker();
    const { TILE_FIELD_MAX } = await import('../scriptWorker');
    const code = `function onStart() {
      forge.tilemap.setTile("tm1", ${TILE_FIELD_MAX} + 1.5, 0, 5);
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    // The other side of the same interval: flooring first must not become a way
    // to smuggle an out-of-range value through. The message reports the value
    // as WRITTEN, fraction included, rather than the floored one -- the author
    // is looking for the expression they typed, not for what tileInt made of it.
    expect(pushedCommands()).toEqual([]);
    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'error',
        message: expect.stringContaining(
          `x must be <= ${TILE_FIELD_MAX}, got ${TILE_FIELD_MAX + 1.5}`,
        ),
      })
    );
  });

  it('forge.tilemap.fillRect rejects a rect whose far x edge passes TILE_FIELD_MAX', async () => {
    const handler = await setupWorker();
    const { TILE_FIELD_MAX } = await import('../scriptWorker');
    const code = `function onStart() {
      forge.tilemap.fillRect("tm1", ${TILE_FIELD_MAX} - 1, 0, 3, 1, 7);
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    // Origin and size are each inside the bound; the cells this emits are not.
    // The engine reads the DERIVED coordinate, so bounding the two inputs
    // separately would let the whole fill be refused with nothing said.
    // The message names the derived expression, the value it reached and the
    // limit, because the author never wrote that number down -- it is the one
    // rejection here that cannot be read off the call.
    expect(pushedCommands()).toEqual([]);
    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'error',
        message: expect.stringContaining(
          `x + w - 1 = ${TILE_FIELD_MAX + 1} exceeds ${TILE_FIELD_MAX}`,
        ),
      })
    );
  });

  it('forge.tilemap.fillRect rejects a rect whose far y edge passes TILE_FIELD_MAX', async () => {
    const handler = await setupWorker();
    const { TILE_FIELD_MAX } = await import('../scriptWorker');
    const code = `function onStart() {
      forge.tilemap.fillRect("tm1", 0, ${TILE_FIELD_MAX} - 1, 1, 3, 7);
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    // The two axes are checked separately so the error names the one that
    // actually overflowed. A single combined check could only say "the rect",
    // which sends the author looking at both axes.
    expect(pushedCommands()).toEqual([]);
    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'error',
        message: expect.stringContaining(
          `y + h - 1 = ${TILE_FIELD_MAX + 1} exceeds ${TILE_FIELD_MAX}`,
        ),
      })
    );
  });

  it('forge.tilemap.fillRect accepts a rect whose far edge lands exactly on TILE_FIELD_MAX', async () => {
    const handler = await setupWorker();
    const { TILE_FIELD_MAX } = await import('../scriptWorker');
    const code = `function onStart() {
      forge.tilemap.fillRect("tm1", ${TILE_FIELD_MAX} - 2, 0, 3, 1, 7);
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    // Mirror of the engine's `fill_accepts_u32_max_in_every_cell_field`: the
    // far edge is INCLUSIVE, so a `>=` guard would refuse this legal fill while
    // still passing both rejection cases above -- the rejecting side alone
    // pins nothing. Asserting the whole payload rather than
    // `expect.objectContaining` is what pins each emitted cell; the last one
    // sits exactly on the bound.
    expect(pushedCommands()).toEqual([
      {
        cmd: 'fill_tiles',
        entityId: 'tm1',
        layer: 0,
        tiles: [
          { x: TILE_FIELD_MAX - 2, y: 0, tileIndex: 7 },
          { x: TILE_FIELD_MAX - 1, y: 0, tileIndex: 7 },
          { x: TILE_FIELD_MAX, y: 0, tileIndex: 7 },
        ],
      },
    ]);
  });

  it('scriptWorker TILE_FIELD_MAX matches the engine bound', async () => {
    const { TILE_FIELD_MAX } = await import('../scriptWorker');
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');

    // This constant is a second copy of the engine's bound, and the two are in
    // different languages, so nothing but a textual read can keep them in step.
    // Fail closed: readFileSync throws on an unreadable path, and a missing
    // match throws rather than passing vacuously.
    const src = readFileSync(
      join(__dirname, '..', '..', '..', '..', '..', 'engine', 'src', 'core', 'commands', 'sprites.rs'),
      'utf8',
    );
    const helper = /fn tile_field_u32\([\s\S]*?\n}/.exec(src);
    if (!helper) {
      throw new Error('tile_field_u32 not found in engine/src/core/commands/sprites.rs');
    }
    // The bound is the integer type the helper converts into.
    const target = /(u\d+)::try_from/.exec(helper[0]);
    if (!target) {
      throw new Error(`tile_field_u32 no longer bounds via try_from: ${helper[0]}`);
    }
    const bits = Number(target[1].slice(1));
    expect(TILE_FIELD_MAX).toBe(2 ** bits - 1);
  });

  // ─── Forge Sprite API ──────────────────────────────────────────

  it('forge.sprite pushes correct commands', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.sprite.playAnimation("e1", "idle");
      forge.sprite.stopAnimation("e1");
      forge.sprite.setAnimSpeed("e1", 2.0);
      forge.sprite.setAnimParam("e1", "running", true);
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    const cmdMsg = mockPostMessage.mock.calls.find((c) => c[0]?.type === 'commands');
    const cmds = cmdMsg![0].commands;
    expect(cmds).toContainEqual(expect.objectContaining({ cmd: 'play_sprite_animation', entityId: 'e1', clipName: 'idle' }));
    expect(cmds).toContainEqual(expect.objectContaining({ cmd: 'stop_sprite_animation', entityId: 'e1' }));
    expect(cmds).toContainEqual(expect.objectContaining({ cmd: 'set_sprite_anim_speed', entityId: 'e1', speed: 2.0 }));
    expect(cmds).toContainEqual(expect.objectContaining({ cmd: 'set_sprite_anim_param', entityId: 'e1', paramName: 'running', value: true }));
  });

  // ─── Forge Skeleton API ─────────────────────────────────────────

  it('forge.skeleton.getBones reads from synced state', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      var bones = forge.skeleton.getBones("e1");
      forge.log(bones ? bones[0].name : "null");
    }`;

    await handler(initMsg(
      [{ entityId: 'e1', enabled: true, source: code }],
      {
        skeletonStates: {
          e1: {
            bones: [{ name: 'root', parentBone: null, localPosition: [0, 0], localRotation: 0, localScale: [1, 1], length: 50 }],
            activeSkin: 'default',
          },
        },
      }
    ));

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: 'root' })
    );
  });

  it('forge.skeleton.getSkin reads active skin', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.log(forge.skeleton.getSkin("e1") || "null");
    }`;

    await handler(initMsg(
      [{ entityId: 'e1', enabled: true, source: code }],
      {
        skeletonStates: {
          e1: { bones: [], activeSkin: 'warrior' },
        },
      }
    ));

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: 'warrior' })
    );
  });

  // ─── Forge Time & State API ─────────────────────────────────────

  it('forge.time provides delta and elapsed', async () => {
    const handler = await setupWorker();
    const code = `function onUpdate(dt) {
      forge.log(forge.time.delta.toFixed(2));
      forge.log(forge.time.elapsed.toFixed(1));
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));
    await handler({ data: { type: 'tick', dt: 0.016, elapsed: 1.5 } });

    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'log', message: '0.02' }));
    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'log', message: '1.5' }));
  });

  it('forge.state persists across ticks', async () => {
    const handler = await setupWorker();
    const code = `
      function onStart() { forge.state.set("score", 0); }
      function onUpdate(dt) {
        var s = forge.state.get("score") || 0;
        forge.state.set("score", s + 1);
        forge.log(forge.state.get("score").toString());
      }
    `;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));
    await handler({ data: { type: 'tick', dt: 0.016 } });
    await handler({ data: { type: 'tick', dt: 0.016 } });

    const logs = mockPostMessage.mock.calls.filter((c) => c[0]?.type === 'log').map((c) => c[0].message);
    expect(logs).toContain('1');
    expect(logs).toContain('2');
  });

  // ─── Tick Message Handling ──────────────────────────────────────

  it('tick updates entity states and calls onUpdate', async () => {
    const handler = await setupWorker();
    const code = `function onUpdate(dt) {
      var t = forge.getTransform("e1");
      forge.log(t ? t.position[0].toString() : "null");
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));
    await handler({
      data: {
        type: 'tick',
        dt: 0.016,
        entities: { e1: { position: [42, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } },
      },
    });

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: '42' })
    );
  });

  it('tick estimates 2D velocities from position deltas', async () => {
    const handler = await setupWorker();
    const code = `function onUpdate(dt) {
      var v = forge.physics2d.getVelocity("e1");
      if (v) forge.log(v.x.toFixed(0));
    }`;

    await handler(initMsg(
      [{ entityId: 'e1', enabled: true, source: code }],
      { entities: { e1: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } } }
    ));

    // First tick establishes previous position
    await handler({
      data: {
        type: 'tick',
        dt: 0.1,
        entities: { e1: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } },
      },
    });

    mockPostMessage.mockClear();

    // Second tick: position changes by 10 over dt=0.1 → velocity ~100
    await handler({
      data: {
        type: 'tick',
        dt: 0.1,
        entities: { e1: { position: [10, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } },
      },
    });

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: '100' })
    );
  });

  it('tick uses engine-provided velocities over estimated ones', async () => {
    const handler = await setupWorker();
    const code = `function onUpdate(dt) {
      var v = forge.physics2d.getVelocity("e1");
      if (v) forge.log(v.x.toFixed(0));
    }`;

    await handler(initMsg(
      [{ entityId: 'e1', enabled: true, source: code }],
      { entities: { e1: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } } }
    ));

    await handler({
      data: {
        type: 'tick',
        dt: 0.1,
        entities: { e1: { position: [10, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } },
        physics2dVelocities: { e1: { velocity: [999, 0], angularVelocity: 0 } },
      },
    });

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: '999' })
    );
  });

  it('tick syncs audio playing state from main thread', async () => {
    const handler = await setupWorker();
    const code = `function onUpdate(dt) {
      forge.log(forge.audio.isPlaying("a1") ? "yes" : "no");
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));
    await handler({
      data: { type: 'tick', dt: 0.016, audioPlayingStates: { a1: true } },
    });

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: 'yes' })
    );
  });

  it('tick isolates errors between scripts', async () => {
    const handler = await setupWorker();
    const badCode = 'function onUpdate(dt) { throw new Error("tick boom"); }';
    const goodCode = 'function onUpdate(dt) { forge.log("survived"); }';

    await handler(initMsg([
      { entityId: 'e_bad', enabled: true, source: badCode },
      { entityId: 'e_good', enabled: true, source: goodCode },
    ]));
    await handler({ data: { type: 'tick', dt: 0.016 } });

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'error', entityId: 'e_bad', message: expect.stringContaining('onUpdate error:') })
    );
    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', entityId: 'e_good', message: 'survived' })
    );
  });

  // ─── Stop Message Handling ──────────────────────────────────────

  it('stop calls onDestroy and clears state', async () => {
    const handler = await setupWorker();
    const code = 'function onDestroy() { forge.log("destroyed"); }';

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));
    mockPostMessage.mockClear();

    await handler({ data: { type: 'stop' } });

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: 'destroyed' })
    );
    // Sends final UI clear
    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'ui', elements: [] })
    );
  });

  it('stop isolates errors in onDestroy', async () => {
    const handler = await setupWorker();
    const badCode = 'function onDestroy() { throw new Error("destroy fail"); }';
    const goodCode = 'function onDestroy() { forge.log("cleanup ok"); }';

    await handler(initMsg([
      { entityId: 'e_bad', enabled: true, source: badCode },
      { entityId: 'e_good', enabled: true, source: goodCode },
    ]));
    mockPostMessage.mockClear();

    await handler({ data: { type: 'stop' } });

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'error', entityId: 'e_bad', message: expect.stringContaining('onDestroy error:') })
    );
    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', entityId: 'e_good', message: 'cleanup ok' })
    );
  });

  // ─── Collision Events ───────────────────────────────────────────

  it('COLLISION_EVENT fires registered enter callbacks', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.physics.onCollisionEnter("e1", function(otherId) {
        forge.log("hit:" + otherId);
      });
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));
    mockPostMessage.mockClear();

    await handler({ data: { type: 'COLLISION_EVENT', entityA: 'e1', entityB: 'e2', started: true } });

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: 'hit:e2' })
    );
  });

  // THE 2D CALLBACKS. `forge.physics2d.onCollisionEnter` pushed into a global
  // array that nothing ever read, so every 2D collision handler a creator wrote
  // was accepted and never invoked — no error, no effect. These cases fail on
  // the pre-fix worker.
  it('COLLISION_EVENT fires 2D enter callbacks for both participants', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.physics2d.onCollisionEnter(function(e) {
        forge.log("2d:" + e.entityId + ">" + e.otherEntityId);
      });
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));
    mockPostMessage.mockClear();

    await handler({ data: { type: 'COLLISION_EVENT', entityA: 'e1', entityB: 'e2', started: true } });

    // Global, not per-entity: one collision reaches the handler once per
    // participant, so a script reasoning about either entity sees its own id
    // in `entityId` and what it hit in `otherEntityId`.
    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: '2d:e1>e2' })
    );
    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: '2d:e2>e1' })
    );
  });

  it('COLLISION_EVENT fires 2D exit callbacks, and not the enter ones', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.physics2d.onCollisionEnter(function(e) { forge.log("enter:" + e.otherEntityId); });
      forge.physics2d.onCollisionExit(function(e) { forge.log("exit:" + e.otherEntityId); });
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));
    mockPostMessage.mockClear();

    await handler({ data: { type: 'COLLISION_EVENT', entityA: 'e1', entityB: 'e2', started: false } });

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: 'exit:e2' })
    );
    expect(mockPostMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: 'enter:e2' })
    );
  });

  // RESTART LEAK (#9766, Sentry). `stop` clears the 3D callback MAPS and the
  // win callbacks, and left the 2D callback ARRAYS untouched. The two are not
  // equivalent failures: the 3D maps are keyed per entity, so re-registering
  // overwrites, while the 2D arrays only ever grow. So after N restarts one
  // collision fired every 2D handler N+1 times, which silently multiplies
  // anything a creator counts -- score, lives, pickups.
  it('stop clears 2D collision callbacks, so a restart does not double-fire them', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.physics2d.onCollisionEnter(function(e) { forge.log("hit:" + e.otherEntityId); });
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));
    await handler({ data: { type: 'stop' } });
    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));
    mockPostMessage.mockClear();

    await handler({ data: { type: 'COLLISION_EVENT', entityA: 'e1', entityB: 'e2', started: true } });

    // Two fires, not four: the callback is global, so one collision reaches it
    // once per participant. A leaked registration doubles that.
    const hits = mockPostMessage.mock.calls.filter(
      ([m]) => (m as { type?: string; message?: string }).type === 'log' &&
               String((m as { message?: string }).message).startsWith('hit:')
    );
    expect(hits).toHaveLength(2);
  });

  it('stop clears 2D EXIT callbacks too, not only the enter ones', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.physics2d.onCollisionExit(function(e) { forge.log("left:" + e.otherEntityId); });
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));
    await handler({ data: { type: 'stop' } });
    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));
    mockPostMessage.mockClear();

    await handler({ data: { type: 'COLLISION_EVENT', entityA: 'e1', entityB: 'e2', started: false } });

    const leaves = mockPostMessage.mock.calls.filter(
      ([m]) => (m as { type?: string; message?: string }).type === 'log' &&
               String((m as { message?: string }).message).startsWith('left:')
    );
    expect(leaves).toHaveLength(2);
  });

  it('a 2D collision handler that unsubscribes itself does not skip its siblings', async () => {
    const handler = await setupWorker();
    // The unsubscribe splices the live array. Iterating it directly would skip
    // the next callback mid-loop, so the loop walks a copy.
    const code = `function onStart() {
      var off = forge.physics2d.onCollisionEnter(function(e) {
        forge.log("first");
        off();
      });
      forge.physics2d.onCollisionEnter(function(e) { forge.log("second"); });
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));
    mockPostMessage.mockClear();

    await handler({ data: { type: 'COLLISION_EVENT', entityA: 'e1', entityB: 'e2', started: true } });

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: 'second' })
    );
  });

  it('a throwing 2D callback reports an error and does not stop the others', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.physics2d.onCollisionEnter(function(e) { throw new Error("boom"); });
      forge.physics2d.onCollisionEnter(function(e) { forge.log("survived"); });
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));
    mockPostMessage.mockClear();

    await handler({ data: { type: 'COLLISION_EVENT', entityA: 'e1', entityB: 'e2', started: true } });

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'error', message: expect.stringContaining('boom') })
    );
    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: 'survived' })
    );
  });

  it('COLLISION_EVENT fires exit callbacks', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.physics.onCollisionExit("e1", function(otherId) {
        forge.log("exit:" + otherId);
      });
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));
    mockPostMessage.mockClear();

    await handler({ data: { type: 'COLLISION_EVENT', entityA: 'e1', entityB: 'e2', started: false } });

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: 'exit:e2' })
    );
  });

  it('COLLISION_EVENT fires callbacks for both entities', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.physics.onCollisionEnter("e1", function(otherId) { forge.log("A:" + otherId); });
      forge.physics.onCollisionEnter("e2", function(otherId) { forge.log("B:" + otherId); });
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));
    mockPostMessage.mockClear();

    await handler({ data: { type: 'COLLISION_EVENT', entityA: 'e1', entityB: 'e2', started: true } });

    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'log', message: 'A:e2' }));
    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'log', message: 'B:e1' }));
  });

  it('COLLISION_EVENT handles callback errors gracefully', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.physics.onCollisionEnter("e1", function(otherId) { throw new Error("cb error"); });
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));
    mockPostMessage.mockClear();

    await handler({ data: { type: 'COLLISION_EVENT', entityA: 'e1', entityB: 'e2', started: true } });

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'error', entityId: 'e1', message: expect.stringContaining('Collision callback error:') })
    );
  });

  it('forge.physics.offCollision removes callbacks', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.physics.onCollisionEnter("e1", function(otherId) { forge.log("should not fire"); });
      forge.physics.offCollision("e1");
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));
    mockPostMessage.mockClear();

    await handler({ data: { type: 'COLLISION_EVENT', entityA: 'e1', entityB: 'e2', started: true } });

    const logs = mockPostMessage.mock.calls.filter((c) => c[0]?.type === 'log');
    expect(logs).toHaveLength(0);
  });

  // ─── Game Flow API (win / score) ────────────────────────────────

  it('forge.game.win posts game_win message', async () => {
    const handler = await setupWorker();
    const code = 'function onStart() { forge.game.win(); }';

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'game_win' })
    );
  });

  it('forge.game.setScore posts game_set_score and getScore reflects it', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.game.setScore(42);
      forge.log(forge.game.getScore().toString());
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'game_set_score', score: 42 })
    );
    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: '42' })
    );
  });

  it('forge.game.getScore defaults to 0 before any setScore', async () => {
    const handler = await setupWorker();
    const code = 'function onStart() { forge.log(forge.game.getScore().toString()); }';

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: '0' })
    );
  });

  it('forge.game.onWin callback fires on inbound game_win GAME_EVENT', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.game.onWin(function() { forge.log("you won"); });
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));
    mockPostMessage.mockClear();

    await handler({ data: { type: 'GAME_EVENT', eventName: 'game_win', sourceEntityId: 'goal-1', targetEntityId: 'player-1' } });

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: 'you won' })
    );
  });

  it('forge.game.onWin callback does NOT fire on non-win GAME_EVENT', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.game.onWin(function() { forge.log("should not fire"); });
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));
    mockPostMessage.mockClear();

    await handler({ data: { type: 'GAME_EVENT', eventName: 'collectible_collected', sourceEntityId: 'coin-1', targetEntityId: 'player-1' } });

    const logs = mockPostMessage.mock.calls.filter((c) => c[0]?.type === 'log');
    expect(logs).toHaveLength(0);
  });

  it('GAME_EVENT handles onWin callback errors gracefully', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.game.onWin(function() { throw new Error("win cb fail"); });
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));
    mockPostMessage.mockClear();

    await handler({ data: { type: 'GAME_EVENT', eventName: 'game_win' } });

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'error', entityId: 'e1', message: expect.stringContaining('onWin callback error:') })
    );
  });

  it('stop clears onWin callbacks and resets score', async () => {
    const handler = await setupWorker();
    const code = `
      function onStart() {
        forge.game.setScore(99);
        forge.game.onWin(function() { forge.log("stale win"); });
      }
    `;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));
    await handler({ data: { type: 'stop' } });
    mockPostMessage.mockClear();

    // After stop, a fresh init's getScore must read 0 (score reset) and the old
    // onWin callback must not fire on a subsequent win event.
    await handler(initMsg([{ entityId: 'e2', enabled: true, source: 'function onStart() { forge.log(forge.game.getScore().toString()); }' }]));
    await handler({ data: { type: 'GAME_EVENT', eventName: 'game_win' } });

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: '0' })
    );
    const staleWin = mockPostMessage.mock.calls.filter((c) => c[0]?.type === 'log' && c[0]?.message === 'stale win');
    expect(staleWin).toHaveLength(0);
  });

  // ─── Command Limiting ──────────────────────────────────────────

  it('flushCommands truncates commands exceeding MAX_COMMANDS_PER_FRAME', async () => {
    const handler = await setupWorker();
    // Generate 150 commands — exceeds the 100 limit
    const lines = [];
    for (let i = 0; i < 150; i++) {
      lines.push(`forge.setPosition("e1", ${i}, 0, 0);`);
    }
    const code = `function onStart() { ${lines.join('\n')} }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    // Should post error about limit
    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'error',
        message: expect.stringContaining('Command limit exceeded'),
      })
    );

    // Should only flush 100 commands
    const cmdMsg = mockPostMessage.mock.calls.find((c) => c[0]?.type === 'commands');
    expect(cmdMsg![0].commands).toHaveLength(100);
  });

  // ─── Scene Info Message ─────────────────────────────────────────

  it('scene_info sets current scene and all scene names', async () => {
    const handler = await setupWorker();
    const code = `function onUpdate(dt) {
      forge.log(forge.scene.getCurrent());
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    await handler({ data: { type: 'scene_info', currentScene: 'Level2', allSceneNames: ['Level1', 'Level2'] } });
    await handler({ data: { type: 'tick', dt: 0.016 } });

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: 'Level2' })
    );
  });

  // ─── Re-init Clears State ──────────────────────────────────────

  it('re-init clears previous scripts and state', async () => {
    const handler = await setupWorker();

    // First init
    await handler(initMsg([{ entityId: 'e1', enabled: true, source: 'function onStart() { forge.state.set("x", 1); }' }]));

    // Second init with different script
    await handler(initMsg([{ entityId: 'e2', enabled: true, source: 'function onStart() { forge.log(String(forge.state.get("x"))); }' }]));

    // State should be cleared — x should be undefined
    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: 'undefined' })
    );
  });

  // ─── Forge Screen Orientation ───────────────────────────────────

  it('forge.screen.orientation returns landscape-primary in worker', async () => {
    const handler = await setupWorker();
    const code = 'function onStart() { forge.log(forge.screen.orientation); }';

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: 'landscape-primary' })
    );
  });

  // ─── Forge Input Vibrate ────────────────────────────────────────

  it('forge.input.vibrate pushes vibrate command', async () => {
    const handler = await setupWorker();
    const code = 'function onStart() { forge.input.vibrate([100, 50, 100]); }';

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    const cmdMsg = mockPostMessage.mock.calls.find((c) => c[0]?.type === 'commands');
    expect(cmdMsg![0].commands).toContainEqual(
      expect.objectContaining({ cmd: 'vibrate', pattern: [100, 50, 100] })
    );
  });

  // ─── Forge Emissive ─────────────────────────────────────────────

  it('forge.setEmissive pushes update_material with emissive', async () => {
    const handler = await setupWorker();
    const code = 'function onStart() { forge.setEmissive("e1", 1, 0.5, 0, 2.0); }';

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    const cmdMsg = mockPostMessage.mock.calls.find((c) => c[0]?.type === 'commands');
    expect(cmdMsg![0].commands).toContainEqual(
      expect.objectContaining({ cmd: 'update_material', entityId: 'e1', emissive: [1, 0.5, 0, 2.0] })
    );
  });

  // ─── Audio Layer API ────────────────────────────────────────────

  it('forge.audio.addLayer and removeLayer push correct commands', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.audio.addLayer("e1", "music", "track1", { volume: 0.8, loop: true, bus: "music" });
      forge.audio.removeLayer("e1", "music");
      forge.audio.removeAllLayers("e1");
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    const cmdMsg = mockPostMessage.mock.calls.find((c) => c[0]?.type === 'commands');
    const cmds = cmdMsg![0].commands;
    expect(cmds).toContainEqual(expect.objectContaining({ cmd: 'audio_add_layer', entityId: 'e1', slotName: 'music', assetId: 'track1', volume: 0.8, loop: true, bus: 'music' }));
    expect(cmds).toContainEqual(expect.objectContaining({ cmd: 'audio_remove_layer', entityId: 'e1', slotName: 'music' }));
    expect(cmds).toContainEqual(expect.objectContaining({ cmd: 'audio_remove_all_layers', entityId: 'e1' }));
  });

  // ─── Audio Fade & Music API ─────────────────────────────────────

  it('forge.audio.fadeIn/fadeOut and setMusicIntensity push commands', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.audio.fadeIn("e1", 500);
      forge.audio.fadeOut("e1", 1000);
      forge.audio.setMusicIntensity(0.75);
      forge.audio.loadStems({ drums: "asset1", bass: "asset2" });
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    const cmdMsg = mockPostMessage.mock.calls.find((c) => c[0]?.type === 'commands');
    const cmds = cmdMsg![0].commands;
    expect(cmds).toContainEqual(expect.objectContaining({ cmd: 'audio_fade_in', entityId: 'e1', durationMs: 500 }));
    expect(cmds).toContainEqual(expect.objectContaining({ cmd: 'audio_fade_out', entityId: 'e1', durationMs: 1000 }));
    expect(cmds).toContainEqual(expect.objectContaining({ cmd: 'set_music_intensity', intensity: 0.75 }));
    expect(cmds).toContainEqual(expect.objectContaining({ cmd: 'set_music_stems', stems: { drums: 'asset1', bass: 'asset2' } }));
  });

  // ─── Audio Bus API ──────────────────────────────────────────────

  it('forge.audio bus control pushes commands and returns defaults', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.audio.setBusVolume("sfx", 0.5);
      forge.audio.muteBus("music", true);
      forge.log(forge.audio.getBusVolume("sfx").toString());
      forge.log(forge.audio.isBusMuted("music").toString());
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    const cmdMsg = mockPostMessage.mock.calls.find((c) => c[0]?.type === 'commands');
    expect(cmdMsg![0].commands).toContainEqual(expect.objectContaining({ cmd: 'update_audio_bus', busName: 'sfx', volume: 0.5 }));
    expect(cmdMsg![0].commands).toContainEqual(expect.objectContaining({ cmd: 'update_audio_bus', busName: 'music', muted: true }));
    // Worker always returns defaults since it can't query engine state
    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'log', message: '1' }));
    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'log', message: 'false' }));
  });

  // ─── Skeleton2d API ─────────────────────────────────────────────

  it('forge.skeleton2d pushes correct commands', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.skeleton2d.createSkeleton("e1");
      forge.skeleton2d.addBone("e1", "leg", "root", 0, -50, 0, 40);
      forge.skeleton2d.removeBone("e1", "leg");
      forge.skeleton2d.setSkin("e1", "warrior");
      forge.skeleton2d.playAnimation("e1", "walk");
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    const cmdMsg = mockPostMessage.mock.calls.find((c) => c[0]?.type === 'commands');
    const cmds = cmdMsg![0].commands;
    expect(cmds).toContainEqual(expect.objectContaining({ cmd: 'create_skeleton2d', entityId: 'e1' }));
    expect(cmds).toContainEqual(expect.objectContaining({ cmd: 'add_bone2d', entityId: 'e1', boneName: 'leg', parentBone: 'root' }));
    expect(cmds).toContainEqual(expect.objectContaining({ cmd: 'remove_bone2d', entityId: 'e1', boneName: 'leg' }));
    expect(cmds).toContainEqual(expect.objectContaining({ cmd: 'set_skeleton2d_skin', entityId: 'e1', skinName: 'warrior' }));
    expect(cmds).toContainEqual(expect.objectContaining({ cmd: 'play_skeletal_animation2d', entityId: 'e1', animationName: 'walk' }));
  });

  // ─── forge.i18n (synchronous, resolved against init locale bundles) ──────

  const jaBundle = {
    ja: { locale: 'ja', translations: { 'ui.start': 'スタート' } },
    fr: { locale: 'fr', translations: { 'ui.start': 'Commencer' } },
  };

  it('forge.i18n.t returns the translation for the active (preview) locale', async () => {
    const handler = await setupWorker();
    const code = `function onStart() { forge.log('t:' + forge.i18n.t('ui.start', 'Start')); }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }], {
      locales: jaBundle,
      sourceLocale: 'en',
      previewLocale: 'ja',
    }));

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: 't:スタート' }),
    );
  });

  it('forge.i18n.t falls back to the default text when no translation exists', async () => {
    const handler = await setupWorker();
    const code = `function onStart() { forge.log('t:' + forge.i18n.t('ui.missing', 'Fallback')); }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }], {
      locales: jaBundle,
      sourceLocale: 'en',
      previewLocale: 'ja',
    }));

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: 't:Fallback' }),
    );
  });

  it('forge.i18n.t falls back to default text when no bundle exists for the active locale', async () => {
    const handler = await setupWorker();
    // No previewLocale → activeLocale is the source locale 'en', which has no bundle.
    const code = `function onStart() { forge.log('t:' + forge.i18n.t('ui.start', 'Start')); }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }], {
      locales: jaBundle,
      sourceLocale: 'en',
      previewLocale: null,
    }));

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: 't:Start' }),
    );
  });

  it('forge.i18n.getLocale / setLocale round-trips and re-resolves t', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.log('loc0:' + forge.i18n.getLocale());
      forge.i18n.setLocale('fr');
      forge.log('loc1:' + forge.i18n.getLocale());
      forge.log('t:' + forge.i18n.t('ui.start', 'Start'));
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }], {
      locales: jaBundle,
      sourceLocale: 'en',
      previewLocale: 'ja',
    }));

    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'log', message: 'loc0:ja' }));
    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'log', message: 'loc1:fr' }));
    // After switching to 'fr', t resolves against the fr bundle.
    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'log', message: 't:Commencer' }));
  });

  it('forge.i18n.getAvailableLocales lists every stored bundle', async () => {
    const handler = await setupWorker();
    const code = `function onStart() { forge.log('locales:' + forge.i18n.getAvailableLocales().sort().join(',')); }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }], {
      locales: jaBundle,
      sourceLocale: 'en',
      previewLocale: 'ja',
    }));

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: 'locales:fr,ja' }),
    );
  });

  it('forge.i18n.getLocale defaults to the source locale when no preview locale is set', async () => {
    const handler = await setupWorker();
    const code = `function onStart() { forge.log('loc:' + forge.i18n.getLocale()); }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }], {
      locales: {},
      sourceLocale: 'de',
      previewLocale: null,
    }));

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: 'loc:de' }),
    );
  });

  // ─── forge.leaderboard (async — routes through the 'leaderboard' channel) ─

  it('forge.leaderboard.submit posts an async_request on the leaderboard channel', async () => {
    const handler = await setupWorker();
    const code = `function onStart() {
      forge.leaderboard.submit('hs', 'Ada', 4200, { level: 7 });
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    const asyncMsg = mockPostMessage.mock.calls.find(
      (c) => (c[0] as Record<string, unknown>)?.type === 'async_request',
    );
    expect(asyncMsg).toBeDefined();
    const msg = asyncMsg![0] as Record<string, unknown>;
    expect(msg.channel).toBe('leaderboard');
    expect(msg.method).toBe('submit');
    expect(msg.args).toEqual({ name: 'hs', playerName: 'Ada', score: 4200, metadata: { level: 7 } });
  });

  it('forge.leaderboard.submit resolves with the rank from the channel response', async () => {
    const handler = await setupWorker();
    const code = `async function onStart() {
      const r = await forge.leaderboard.submit('hs', 'Ada', 4200);
      forge.log('submitted:' + JSON.stringify(r));
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    const asyncMsg = mockPostMessage.mock.calls.find(
      (c) => (c[0] as Record<string, unknown>)?.type === 'async_request',
    );
    const requestId = (asyncMsg![0] as Record<string, unknown>).requestId as string;

    await handler({
      data: {
        type: 'tick',
        dt: 0.016,
        elapsed: 0.016,
        entities: {},
        asyncResponses: [{ requestId, status: 'ok', data: { rank: 3 } }],
      },
    });
    // Flush the awaited microtask chain (real timers in this suite).
    await Promise.resolve();
    await Promise.resolve();

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: 'submitted:{"rank":3}' }),
    );
  });

  it('forge.leaderboard.getTop posts an async_request and resolves with the entries', async () => {
    const handler = await setupWorker();
    const code = `async function onStart() {
      const rows = await forge.leaderboard.getTop('hs', 5);
      forge.log('top:' + JSON.stringify(rows));
    }`;

    await handler(initMsg([{ entityId: 'e1', enabled: true, source: code }]));

    const asyncMsg = mockPostMessage.mock.calls.find(
      (c) => (c[0] as Record<string, unknown>)?.type === 'async_request',
    );
    const msg = asyncMsg![0] as Record<string, unknown>;
    expect(msg.channel).toBe('leaderboard');
    expect(msg.method).toBe('getTop');
    expect(msg.args).toEqual({ name: 'hs', limit: 5 });

    const requestId = msg.requestId as string;
    const entries = [{ rank: 1, playerName: 'Ada', score: 9000, metadata: null, createdAt: 'x' }];
    await handler({
      data: {
        type: 'tick',
        dt: 0.016,
        elapsed: 0.016,
        entities: {},
        asyncResponses: [{ requestId, status: 'ok', data: entries }],
      },
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'log', message: 'top:' + JSON.stringify(entries) }),
    );
  });

  it('delivers entities with hostile ids through a tick delta (#10401)', async () => {
    const handler = await setupWorker();
    const source = `function onUpdate() {
      var ids = ["__proto__", "constructor", "prototype"];
      forge.log("seen:" + JSON.stringify(ids.map(function (i) { var t = forge.getTransform(i); return t ? t.position[0] : null; })));
    }`;
    await handler(initMsg([{ entityId: 'e1', enabled: true, source }]));

    const changed = Object.create(null);
    for (const id of ['__proto__', 'constructor', 'prototype']) {
      changed[id] = { position: [4, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };
    }
    await handler({ data: {
      type: 'tick', dt: 0.016,
      entitiesDelta: { changed, removed: [], isKeyframe: false },
    } });

    expect(mockPostMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'log', message: 'seen:[4,4,4]' }));
    expect(Object.getPrototypeOf({})).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).position).toBeUndefined();
  });
});