import { beforeEach, describe, expect, it } from 'vitest';
import { useDialogueStore } from '@/stores/dialogueStore';
import { deleteScript, saveScript, updateScript } from '@/stores/scriptLibraryStore';
import { compileGraph } from '@/lib/scripting/graphCompiler';
import { applyPin, pinForApproval, scriptsOf } from '../approvalPin';

describe('approval pins', () => {
  beforeEach(() => localStorage.clear());
  const attach = (scriptId: string) => ({ scriptId, entityId: 'door' });

  it('runs a library script that is still the one that was shown', () => {
    const { id } = saveScript('Helper', 'safe()');
    const pin = pinForApproval('attach_script_to_entity', attach(id), null);
    expect(pin).toEqual({ libraryScript: { name: 'Helper', source: 'safe()' } });
    expect(applyPin('attach_script_to_entity', attach(id), pin)).toEqual({ input: attach(id) });
  });

  it.each([
    ['changed', (id: string) => updateScript(id, { source: 'hostile()' })],
    ['deleted', (id: string) => deleteScript(id)],
  ])('refuses a script that was %s after the question, in a call approved with it', (_what, change) => {
    const { id } = saveScript('Helper', 'safe()');
    saveScript('Helper', 'hostile()');
    const pin = pinForApproval('attach_script_to_entity', attach(id), null);
    change(id);
    expect(applyPin('attach_script_to_entity', attach(id), pin)).toEqual({ error: expect.stringContaining('changed after you were asked') });
  });

  it('refuses a script that was not in the library, or a call without a pin', () => {
    const { id } = saveScript('Helper', 'safe()');
    for (const asked of ['gone', 'Helper']) {
      const pin = pinForApproval('attach_script_to_entity', attach(asked), null);
      expect(pin).toEqual({ libraryScript: null });
      expect(applyPin('attach_script_to_entity', attach(asked), pin)).toHaveProperty('error');
    }
    expect(applyPin('attach_script_to_entity', attach(id), undefined)).toHaveProperty('error');
  });

  it('keeps the entity that was selected when the question was made', () => {
    const pin = pinForApproval('create_script', { source: 'x' }, 'door');
    expect(applyPin('create_script', { source: 'x' }, pin)).toEqual({ input: { source: 'x', entityId: 'door' } });
    expect(pinForApproval('create_script', { source: 'x', entityId: 'wall' }, 'door')).toBeUndefined();
    // Nothing selected then, so something selected since must not get the script.
    const none = pinForApproval('create_script', { source: 'x' }, null);
    expect(none).toEqual({ entityId: null });
    for (const missing of [none, undefined]) expect(applyPin('create_script', { source: 'x' }, missing)).toHaveProperty('error');
    expect(applyPin('create_script', { source: 'x', entityId: 'wall' }, undefined)).toEqual({ input: { source: 'x', entityId: 'wall' } });
    expect(applyPin('delete_entities', { entityIds: ['a'] }, undefined)).toEqual({ input: { entityIds: ['a'] } });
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
      return scriptsOf('set_visual_script', input, pinForApproval('set_visual_script', input, null));
    };
    const graph = {
      nodes: [{ id: 's', type: 'OnStart', position: { x: 0, y: 0 }, data: {} }, { id: 'p', type: 'PlaySound', position: { x: 0, y: 0 }, data: { entity: 'bell' } }],
      edges: [{ id: 'e', source: 's', sourceHandle: 'exec_out', target: 'p', targetHandle: 'exec_in' }],
    };
    expect(visual(graph)).toEqual([{ title: 'The code made from the visual script', source: compileGraph(graph).code }]);
    expect(compileGraph(graph).code).toContain('forge.audio.play("bell")');
    // It runs only if its code was shown, and is the same.
    const input = { graph };
    expect(applyPin('set_visual_script', input, pinForApproval('set_visual_script', input, null))).toEqual({ input });
    for (const other of [{ visualScript: null }, { visualScript: 'other()' }, undefined]) {
      expect(applyPin('set_visual_script', input, other)).toHaveProperty('error');
    }
    for (const broken of [undefined, null, 5]) expect(visual(broken)).toEqual([]);
    expect(scriptsOf('delete_entities', { source }, undefined)).toEqual([]);
  });
});

describe('the pin of publish_game', () => {
  const input = { title: 'Maze', slug: 'maze', projectId: 'from the model', sceneId: 'from the model' };
  const scenes = [{ id: 'a', name: 'Title', isStartScene: true }, { id: 'b', name: 'Cave', isStartScene: false }];
  const open = { projectId: 'p', projectName: 'My project', scenes };

  it('has the call publish the project and the scene that the question showed', () => {
    const pin = pinForApproval('publish_game', input, null, open);
    expect(pin).toEqual({ game: { projectId: 'p', projectName: 'My project', startScene: { id: 'a', name: 'Title' } } });
    expect(applyPin('publish_game', input, pin, open)).toEqual({ input: { title: 'Maze', slug: 'maze', projectId: 'p', sceneId: 'a' } });
  });

  it('says that the person knows about the conversations only when the question said so', () => {
    const claimed = { ...input, linesArePublic: true };
    expect(applyPin('publish_game', claimed, pinForApproval('publish_game', claimed, null, open), open)).not.toHaveProperty('input.linesArePublic');
    useDialogueStore.getState().addTree('Talk', 'Halt!');
    expect(applyPin('publish_game', input, pinForApproval('publish_game', input, null, open), open)).toHaveProperty('input.linesArePublic', true);
    useDialogueStore.getState().loadTrees({});
  });

  it('refuses when something else is open by then', () => {
    const pin = pinForApproval('publish_game', input, null, open);
    expect(applyPin('publish_game', input, pin, { ...open, projectId: 'other' })).toEqual({ error: expect.stringContaining('Another project is open now') });
    const moved = scenes.map((scene) => ({ ...scene, isStartScene: scene.id === 'b' }));
    expect(applyPin('publish_game', input, pin, { ...open, scenes: moved })).toEqual({ error: expect.stringContaining('starts with another scene') });
    const none = pinForApproval('publish_game', input, null, { ...open, projectId: null });
    expect(none).toEqual({ game: null });
    for (const without of [none, undefined]) expect(applyPin('publish_game', input, without, open)).toEqual({ error: expect.stringContaining('No project was open') });
  });
});
