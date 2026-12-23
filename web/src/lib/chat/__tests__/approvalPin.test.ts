import { beforeEach, describe, expect, it } from 'vitest';
import { deleteScript, saveScript, updateScript } from '@/stores/scriptLibraryStore';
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
    const [visual] = scriptsOf('set_visual_script', { source, graph: { nodes: [], edges: [] } }, undefined);
    expect(visual?.source).not.toContain(source);
    for (const graph of [undefined, null, 5]) expect(scriptsOf('set_visual_script', { source, graph }, undefined)).toEqual([]);
    expect(scriptsOf('delete_entities', { source }, undefined)).toEqual([]);
  });
});
