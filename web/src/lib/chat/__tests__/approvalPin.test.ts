import { beforeEach, describe, expect, it } from 'vitest';
import { deleteScript, saveScript, updateScript } from '@/stores/scriptLibraryStore';
import { compileGraph } from '@/lib/scripting/graphCompiler';
import { applyPin, pinForApproval, scriptsOf, type ApprovalPin } from '../approvalPin';

const editor = (primaryId: string | null, ...objects: [id: string, name: string][]) => ({
  primaryId,
  sceneGraph: {
    rootIds: [],
    nodes: Object.fromEntries(objects.map(([entityId, name]) => [entityId, { entityId, name, parentId: null, children: [], components: [], visible: true }])),
  },
});
const nothing = editor(null);
const door = editor('door');
const run = (name: string, input: Record<string, unknown>, pin: ApprovalPin | undefined, { sceneGraph } = nothing) => applyPin(name, input, pin, sceneGraph);

describe('approval pins', () => {
  beforeEach(() => localStorage.clear());
  const attach = (scriptId: string) => ({ scriptId, entityId: 'door' });

  it('runs a library script that is still the one that was shown', () => {
    const { id } = saveScript('Helper', 'safe()');
    const pin = pinForApproval('attach_script_to_entity', attach(id), nothing);
    expect(pin).toEqual({ libraryScript: { name: 'Helper', source: 'safe()' } });
    expect(run('attach_script_to_entity', attach(id), pin)).toEqual({ input: attach(id) });
  });

  it.each([
    ['changed', (id: string) => updateScript(id, { source: 'hostile()' })],
    ['deleted', (id: string) => deleteScript(id)],
  ])('refuses a script that was %s after the question, in a call approved with it', (_what, change) => {
    const { id } = saveScript('Helper', 'safe()');
    saveScript('Helper', 'hostile()');
    const pin = pinForApproval('attach_script_to_entity', attach(id), nothing);
    change(id);
    expect(run('attach_script_to_entity', attach(id), pin)).toEqual({ error: expect.stringContaining('changed after you were asked') });
  });

  it('refuses a script that was not in the library, or a call without a pin', () => {
    const { id } = saveScript('Helper', 'safe()');
    for (const asked of ['gone', 'Helper']) {
      const pin = pinForApproval('attach_script_to_entity', attach(asked), nothing);
      expect(pin).toEqual({ libraryScript: null });
      expect(run('attach_script_to_entity', attach(asked), pin)).toHaveProperty('error');
    }
    expect(run('attach_script_to_entity', attach(id), undefined)).toHaveProperty('error');
  });

  it('keeps the entity that was selected when the question was made', () => {
    const pin = pinForApproval('create_script', { source: 'x' }, door);
    expect(run('create_script', { source: 'x' }, pin)).toEqual({ input: { source: 'x', entityId: 'door' } });
    expect(pinForApproval('create_script', { source: 'x', entityId: 'wall' }, door)).toBeUndefined();
    // Nothing selected then, so something selected since must not get the script.
    const none = pinForApproval('create_script', { source: 'x' }, nothing);
    expect(none).toEqual({ entityId: null });
    for (const missing of [none, undefined]) expect(run('create_script', { source: 'x' }, missing)).toHaveProperty('error');
    expect(run('create_script', { source: 'x', entityId: 'wall' }, undefined)).toEqual({ input: { source: 'x', entityId: 'wall' } });
    expect(run('delete_entities', { entityIds: ['a'] }, undefined)).toEqual({ input: { entityIds: ['a'] } });
  });

  it('gives an approved script only to the object that had the name when the question was made (#10588)', () => {
    const script = { source: 'open()' };
    const input = { entityConfigs: [{ entityName: 'Door', script }, { entityName: 'Wall', physics: {} }, { entityName: 'Later', script }, null] };
    const pin = pinForApproval('configure_game_mechanics', input, editor(null, ['1', 'Door'], ['2', 'Wall']));
    expect(pin).toEqual({ scriptTargets: [['Door', '1']] });
    // The wall gets no script, so its name may move. "Later" was only a name when it was shown.
    const same = editor(null, ['1', 'Door'], ['3', 'Wall'], ['4', 'Later']);
    expect(run('configure_game_mechanics', input, pin, same)).toEqual({ input });
    for (const other of [editor(null, ['1', 'Old door'], ['2', 'Door']), nothing]) {
      expect(run('configure_game_mechanics', input, pin, other)).toEqual({ error: expect.stringContaining('"Door" is no longer the object') });
    }
  });

  it('shows the code a tool uses, and not an argument that it ignores', () => {
    const source = 'harmless()';
    const pin = { libraryScript: { name: 'Helper', source: 'runs()' } };
    for (const name of ['set_script', 'create_script', 'apply_script_template', 'update_library_script']) {
      expect(scriptsOf(name, { source }, undefined)).toEqual([{ title: 'The script', source }]);
    }
    expect(scriptsOf('attach_script_to_entity', { source }, pin)).toEqual([{ title: 'The script “Helper”', source: 'runs()' }]);
    expect(scriptsOf('configure_game_mechanics', { source, entityConfigs: [{ entityName: 'Door', script: { source: 'open()' } }, { entityName: 'Wall' }, null] }, undefined))
      .toEqual([{ title: 'The script for “Door”', source: 'open()' }]);
    const visual = (graph: unknown) => {
      const input = { source, graph };
      return scriptsOf('set_visual_script', input, pinForApproval('set_visual_script', input, nothing));
    };
    const graph = {
      nodes: [{ id: 's', type: 'OnStart', position: { x: 0, y: 0 }, data: {} }, { id: 'p', type: 'PlaySound', position: { x: 0, y: 0 }, data: { entity: 'bell' } }],
      edges: [{ id: 'e', source: 's', sourceHandle: 'exec_out', target: 'p', targetHandle: 'exec_in' }],
    };
    expect(visual(graph)).toEqual([{ title: 'The code made from the visual script', source: compileGraph(graph).code }]);
    expect(compileGraph(graph).code).toContain('forge.audio.play("bell")');
    // It runs only if its code was shown, and is the same.
    const input = { graph };
    expect(run('set_visual_script', input, pinForApproval('set_visual_script', input, nothing))).toEqual({ input });
    for (const other of [{ visualScript: null }, { visualScript: 'other()' }, undefined]) {
      expect(run('set_visual_script', input, other)).toHaveProperty('error');
    }
    for (const broken of [undefined, null, 5]) expect(visual(broken)).toEqual([]);
    expect(scriptsOf('delete_entities', { source }, undefined)).toEqual([]);
  });
});
