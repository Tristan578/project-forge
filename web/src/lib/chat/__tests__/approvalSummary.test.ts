import { describe, it, expect } from 'vitest';
import { describeToolAction } from '@/lib/chat/approvalSummary';
import { DESTRUCTIVE_COMMANDS } from '@/lib/chat/destructiveCommands';
import manifestJson from '@/data/commands.json';

const manifest = manifestJson as {
  commands: Array<{
    name: string;
    destructive: boolean;
    parameters?: { properties?: Record<string, unknown>; required?: string[] };
  }>;
};

/** A plausible value for a parameter, so descriptions get exercised with data. */
function sampleInput(name: string): Record<string, unknown> {
  const command = manifest.commands.find((c) => c.name === name);
  const properties = command?.parameters?.properties ?? {};
  const input: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(properties)) {
    const schema = raw as { type?: string; enum?: unknown[] };
    if (Array.isArray(schema.enum) && schema.enum.length > 0) input[key] = schema.enum[0];
    else if (schema.type === 'number' || schema.type === 'integer') input[key] = 1;
    else if (schema.type === 'boolean') input[key] = true;
    else if (schema.type === 'array') input[key] = ['id-a'];
    else if (schema.type === 'object') input[key] = {};
    else input[key] = `${key}-value`;
  }
  return input;
}

const noNames = () => undefined;

describe('describeToolAction', () => {
  it('describes EVERY destructive command in the manifest', () => {
    const destructive = manifest.commands.filter((c) => c.destructive === true).map((c) => c.name);

    // A walk over an empty list reports zero problems and reads as coverage —
    // pin the count so a manifest that stops carrying the flag fails here.
    expect(destructive.length).toBe(DESTRUCTIVE_COMMANDS.size);
    expect(destructive.length).toBeGreaterThan(10);

    for (const name of destructive) {
      const described = describeToolAction(name, sampleInput(name), noNames);
      expect(described, `${name} has no plain-language description`).not.toBe('');
      // A description that is just the tool name is the raw JSON problem in a
      // different font — it must read as a sentence.
      expect(described.length, `${name}: description is too short to be a sentence`).toBeGreaterThan(
        name.length,
      );
    }
  });

  it('says when opening something replaces the menus and dialogue of the whole project', () => {
    const replaced = /replace the menus, HUDs and dialogue of the whole project/;
    expect(describeToolAction('load_scene', { json: '{}', menus: 'incoming' }, noNames)).toMatch(replaced);
    expect(describeToolAction('restore_checkpoint', { checkpointId: 'c', menus: 'incoming' }, noNames)).toMatch(replaced);
    expect(describeToolAction('load_scene', { json: '{}' }, noNames)).not.toMatch(replaced);
  });

  it('says whether code will run, and on what', () => {
    const lookup = (id: string) => (id === 'e1' ? 'Door' : undefined);
    const describeCall = (name: string, input: Record<string, unknown>) => describeToolAction(name, input, lookup);
    expect(describeCall('create_script', { entityId: 'e1', source: 'x' })).toBe('Put a new script on "Door", replacing any script it has, which runs when you press Play');
    expect(describeCall('create_script', { source: 'x', enabled: false })).toBe('Put a new script on the selected entity, replacing any script it has, turned off');
    // The model writes the source, so the label must not make it sound like one of ours.
    expect(describeCall('apply_script_template', { entityId: 'e1', template: 'collectible', source: 'x' }))
      .toBe('Put the script shown below, labelled "collectible", on "Door", replacing any script it has, which runs when you press Play');
    for (const name of ['attach_script_to_entity', 'set_visual_script']) {
      expect(describeCall(name, { entityId: 'e1', scriptId: 's' })).toMatch(/on "Door".*which runs when you press Play$/);
    }
    expect(describeCall('set_script', { entityId: 'e1', source: 'x' })).toContain('runs when you press Play');
    expect(describeCall('configure_game_mechanics', { entityConfigs: [{ entityName: 'Door', script: { source: 'x' } }, { entityName: 'Wall' }] }))
      .toBe('Change game settings, and put scripts on "Door", replacing any they have, which run when you press Play');
    expect(describeCall('configure_game_mechanics', { inputPreset: 'fps' })).toContain('No scripts are added');
    expect(describeCall('setup_character', { name: 'Hero' })).toContain('built-in script');
    expect(describeCall('setup_character', { name: 'Hero', cameraFollow: false })).not.toContain('script');
  });

  it('returns empty for a command with no specific phrasing, so callers can fall back', () => {
    expect(describeToolAction('get_scene_graph', {}, noNames)).toBe('');
    expect(describeToolAction('not_a_real_command', { a: 1 }, noNames)).toBe('');
  });

  it('resolves an entity id to the name the user sees in the editor', () => {
    const lookup = (id: string) => (id === '4294967299' ? 'Player' : undefined);

    expect(describeToolAction('despawn_entity', { entityId: '4294967299' }, lookup)).toBe(
      'Delete "Player" from the scene',
    );
    expect(describeToolAction('set_script', { entityId: '4294967299' }, lookup)).toContain('"Player"');
  });

  it('falls back to a shortened id rather than inventing a name', () => {
    // An id the scene graph does not know is itself information — the entity is
    // already gone, or the model hallucinated it. Saying "an entity" would hide
    // that.
    const described = describeToolAction(
      'despawn_entity',
      { entityId: '0f3a9c21b4d85e17' },
      noNames,
    );
    expect(described).toBe('Delete entity 0f3a9c21… from the scene');
  });

  it('names each entity in a multi-entity delete and caps the list', () => {
    const lookup = (id: string) => ({ '1': 'Player', '2': 'Enemy' })[id];

    expect(describeToolAction('delete_entities', { entityIds: ['1', '2'] }, lookup)).toBe(
      'Delete 2 entities from the scene: "Player", "Enemy"',
    );

    const many = describeToolAction(
      'delete_entities',
      { entityIds: ['1', '2', '3', '4', '5', '6'] },
      lookup,
    );
    expect(many).toContain('Delete 6 entities');
    expect(many).toContain('and 2 more');
  });

  it('reads correctly for a single entity', () => {
    expect(describeToolAction('delete_entities', { entityIds: ['1'] }, () => 'Player')).toBe(
      'Delete 1 entity from the scene: "Player"',
    );
  });

  it('survives a malformed input without throwing or claiming a name', () => {
    // The input on the card comes off the wire; a missing or wrong-typed field
    // must degrade to vaguer prose, never crash the approval card.
    expect(() => describeToolAction('despawn_entity', {}, noNames)).not.toThrow();
    expect(describeToolAction('despawn_entity', {}, noNames)).toBe('Delete an entity from the scene');
    expect(describeToolAction('delete_entities', { entityIds: 'not-an-array' }, noNames)).toContain(
      'no entities',
    );
  });

  it('distinguishes a destructive scene build from a plain one', () => {
    expect(
      describeToolAction('create_scene_from_description', { clearExisting: true }, noNames),
    ).toContain('Delete everything');
    expect(
      describeToolAction('create_scene_from_description', { clearExisting: false }, noNames),
    ).not.toContain('Delete everything');
  });

  it('distinguishes deleting a checkpoint from restoring one', () => {
    // Both are gated, but the card must not read the same for a destroy and a
    // rollback — delete_checkpoint permanently discards a recovery point.
    const del = describeToolAction('delete_checkpoint', { checkpointId: 'cp-1' }, noNames);
    expect(del).toContain('delete');
    expect(del).toContain('cp-1');
    expect(del).not.toContain('restore');

    const restore = describeToolAction('restore_checkpoint', { checkpointId: 'cp-1' }, noNames);
    expect(restore).toContain('restore');
    expect(restore).not.toContain('delete');
  });
});

describe('publish_game', () => {
  const say = (slug: unknown, live: 'loading' | 'failed' | string[], startScene?: string) =>
    describeToolAction('publish_game', { title: 'Maze', slug }, () => undefined, { projectName: 'My project', startScene, live });

  it('names the project, the scene, the link, and that people play an earlier version now', () => {
    expect(say('maze', ['maze'], 'Title')).toBe(
      'Save the project "My project" and publish its start scene "Title" publicly as "Maze", at the link ending in "maze". This replaces the version that people play now',
    );
    expect(say('maze', ['other'])).toBe('Save the project "My project" and publish the game publicly as "Maze", at the link ending in "maze"');
  });

  it('recognizes the link in another spelling that the server accepts, and says when it refuses one', () => {
    expect(say(' maze ', ['maze'])).toContain('at the link ending in "maze". This replaces');
    expect(say('Maze', ['maze'])).toContain('The link is not valid, so nothing would be published');
  });

  it('does not keep quiet about what is not known', () => {
    expect(say('maze', 'loading')).toContain('Checking whether people play a version there now');
    expect(say('maze', 'failed')).toContain('It is not known whether this replaces a version');
    expect(describeToolAction('publish_game', { title: 'Maze', slug: 'maze' }, () => undefined)).toContain('It is not known');
  });
});
