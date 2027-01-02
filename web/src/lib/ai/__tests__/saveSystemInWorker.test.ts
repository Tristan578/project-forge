/**
 * Runs the generated save system where a game runs it: in the real script worker, which
 * has no local storage. A second script uses it, as a creator's own script would.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { saveSystemToScript } from '../saveSystemGenerator';

type Message = Record<string, unknown>;
let posted: Message[] = [];
let send: (data: Message) => void;

beforeEach(async () => {
  posted = [];
  vi.resetModules();
  const self = {
    postMessage: (message: Message) => { posted.push(structuredClone(message)); },
    onmessage: null as ((event: { data: Message }) => void) | null,
  };
  vi.stubGlobal('self', self);
  // Node and jsdom may have one. A worker does not.
  vi.stubGlobal('localStorage', undefined);
  await import('@/lib/scripting/scriptWorker');
  send = (data) => self.onmessage!({ data });
  return () => vi.unstubAllGlobals();
});

function play(config: { compression?: boolean; autoSaveInterval?: number }, onUpdate: string) {
  const saves = saveSystemToScript({
    config: {
      saveSlots: 2,
      autoSaveInterval: config.autoSaveInterval ?? 0,
      checkpointTriggers: [],
      persistedData: [{ path: 'Hero.score', type: 'score' }, { path: 'Hero.position', type: 'position' }],
      compression: config.compression ?? false,
    },
    checkpoints: [],
    script: '',
    uiComponents: [],
  });
  const entities = { hero: { position: [1, 2, 3], rotation: [0, 0, 0], scale: [1, 1, 1] } };
  send({
    type: 'init',
    entities,
    entityInfos: { hero: { name: 'Hero', type: 'mesh', colliderRadius: 1 } },
    scripts: [
      { entityId: 'saves', source: saves, enabled: true },
      { entityId: 'hero', source: `function onUpdate() { ${onUpdate} }`, enabled: true },
    ],
  });
  send({ type: 'tick', dt: 1, elapsed: 1, entities });
}

const errors = () => posted.filter(({ type }) => type === 'error').map(({ message }) => message);
const logs = () => posted.filter(({ type }) => type === 'log').map(({ message }) => message);

describe('the generated save system in the script worker', () => {
  it.each([false, true])('saves, loads, lists and deletes slots (compression: %s)', (compression) => {
    play({ compression }, `
      const score = (value) => forge.state.set('Hero.score', value);
      score(10); forge.state.get('save')(0);
      score(20); forge.state.get('save')(1);
      score(0);
      const loaded = forge.state.get('load')(0);
      forge.log([loaded, forge.state.get('Hero.score')].join());
      forge.state.get('deleteSave')(0);
      forge.log([forge.state.get('load')(0), forge.state.get('listSaves')().map((save) => save.slot)].join());
    `);

    expect(errors()).toEqual([]);
    expect(logs()).toEqual(['true,10', 'false,1']);
    // The load put the object back where it was when the game was saved.
    const commands = posted.filter(({ type }) => type === 'commands').flatMap((message) => message.commands as Message[]);
    expect(commands).toContainEqual(expect.objectContaining({ cmd: 'update_transform', entityId: 'hero', position: [1, 2, 3] }));
  });

  it('saves by itself when the interval is over', () => {
    play({ autoSaveInterval: 1 }, `forge.log(forge.state.get('listSaves')().length);`);
    expect(errors()).toEqual([]);
    expect(logs()).toEqual(['1']);
  });
});
