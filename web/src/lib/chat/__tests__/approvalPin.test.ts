import { beforeEach, describe, expect, it } from 'vitest';
import { deleteScript, saveScript, updateScript } from '@/stores/scriptLibraryStore';
import { applyPin, pinForApproval } from '../approvalPin';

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
    expect(pinForApproval('create_script', { source: 'x' }, null)).toBeUndefined();
    expect(applyPin('delete_entities', { entityIds: ['a'] }, undefined)).toEqual({ input: { entityIds: ['a'] } });
  });
});
