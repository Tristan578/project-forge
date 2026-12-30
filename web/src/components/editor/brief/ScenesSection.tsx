'use client';

import { Plus } from 'lucide-react';
import { Button } from '@spawnforge/ui';
import { BEHAVIOR_VOCAB } from '@/lib/game-creation/behaviorVocabulary';
import type { BriefIssuePath, GameBrief } from '@/lib/game-creation/briefSchema';
import { useBriefStore } from '@/lib/game-creation/briefStore';
import { SPAWNABLE_SHAPES } from '@/lib/game-creation/entityShape';
import { ENTITY_ROLES, zSystemCategory } from '@/lib/game-creation/types';
import { CheckGroup, inWords, Items, SelectField, TextField, type Save } from './BriefFields';
import { useBriefView } from './briefView';

type Scene = GameBrief['scenes'][number];
type Entity = Scene['entities'][number];

const options = (values: readonly string[]) => values.map((value) => ({ value, label: inWords(value) }));
const SHAPES = SPAWNABLE_SHAPES.map((shape) => ({ value: `primitive:${shape}`, label: inWords(shape) }));
const BEHAVIORS = [{ value: '', label: 'Nothing of its own' }, ...options(BEHAVIOR_VOCAB)];

/** The systems that the brief has, and those that this part names although it has them no more. */
const offered = (brief: GameBrief, chosen: Scene['systems']) =>
  zSystemCategory.options.filter((category) => chosen.includes(category) || brief.systems.some((system) => system.category === category));

function EntityFields({ brief, entity, path, save }: { brief: GameBrief; entity: Entity; path: BriefIssuePath; save: Save<object> }) {
  // The assistant can describe a look in words.
  const shapes = SHAPES.some(({ value }) => value === entity.appearance) ? SHAPES : [{ value: entity.appearance, label: entity.appearance || 'As its role' }, ...SHAPES];
  return (
    <>
      <TextField label="Name" path={[...path, 'name']} value={entity.name} save={(name) => save({ name })} />
      <SelectField label="Role" path={[...path, 'role']} value={entity.role} options={options(ENTITY_ROLES)} save={(role) => save({ role })} />
      <SelectField label="Shape" path={[...path, 'appearance']} value={entity.appearance} options={shapes} save={(appearance) => save({ appearance })} />
      <SelectField
        label="What it does by itself" path={[...path, 'behavior']} value={entity.behavior ?? ''} options={BEHAVIORS}
        save={(behavior) => save({ behavior: behavior === '' ? undefined : behavior })}
      />
      <CheckGroup label="Systems it uses" path={[...path, 'systems']} chosen={entity.systems} offered={offered(brief, entity.systems)} save={(systems) => save({ systems })} />
    </>
  );
}

/** Where the game goes from this scene. */
function Transitions({ brief, scene, path, save }: { brief: GameBrief; scene: Scene; path: BriefIssuePath; save: Save<Scene['transitions']> }) {
  const { idOf } = useBriefView();
  const targets = brief.scenes.filter(({ id }) => id !== scene.id).map(({ name }) => ({ value: name, label: name }));
  const change = (at: number, patch: object) => save(scene.transitions.map((transition, index) => (index === at ? { ...transition, ...patch } : transition)));
  return (
    <fieldset id={idOf(path)} tabIndex={-1} className="min-w-0 space-y-3">
      <legend className="text-sm font-medium leading-none text-[var(--sf-text)]">Ways to other scenes</legend>
      {scene.transitions.map(({ to, trigger }, index) => (
        <div key={index} className="space-y-3 border-l-2 border-[var(--sf-border)] pl-3">
          <SelectField
            label="To" path={[...path, index, 'to']} value={to} save={(name) => change(index, { to: name })}
            options={targets.some(({ value }) => value === to) ? targets : [{ value: to, label: `${to} (not in the brief)` }, ...targets]}
          />
          <TextField label="When" path={[...path, index, 'trigger']} value={trigger} save={(text) => change(index, { trigger: text })} />
          <Button type="button" variant="ghost" size="sm" onClick={() => save(scene.transitions.filter((_, other) => other !== index))}>
            Remove the way to {to}
          </Button>
        </div>
      ))}
      {targets.length === 0
        ? <p className="text-xs text-[var(--sf-text-secondary)]">Add another scene first.</p>
        : (
          <Button type="button" variant="outline" size="sm" onClick={() => save([...scene.transitions, { to: targets[0].value, trigger: 'reach exit' }])}>
            <Plus size={14} aria-hidden="true" /> Add way
          </Button>
        )}
    </fieldset>
  );
}

export function ScenesSection({ brief }: { brief: GameBrief }) {
  const { updateItem } = useBriefStore.getState();
  return (
    <Items
      noun="scene" list="scenes" path={['scenes']} items={brief.scenes} titleOf={({ name }) => name}
      fresh={() => ({ name: `Scene ${brief.scenes.length + 1}`, purpose: '', systems: [], entities: [], transitions: [] })}
    >
      {(scene, path, id) => {
        const save = (patch: object) => updateItem('scenes', id, patch);
        return (
          <>
            <TextField label="Scene name" path={[...path, 'name']} value={scene.name} save={(name) => save({ name })} />
            <TextField label="What it is for" path={[...path, 'purpose']} value={scene.purpose} save={(purpose) => save({ purpose })} />
            <CheckGroup label="Systems at work here" path={[...path, 'systems']} chosen={scene.systems} offered={offered(brief, scene.systems)} save={(systems) => save({ systems })} />
            <Items
              noun="entity" list={{ sceneId: id }} path={[...path, 'entities']} items={scene.entities}
              titleOf={({ name, role }) => `${name} (${inWords(role).toLowerCase()})`}
              fresh={() => ({ name: `Entity ${scene.entities.length + 1}`, role: 'decoration', systems: [], appearance: 'primitive:cube' })}
            >
              {(entity, entityPath, entityId) => (
                <EntityFields brief={brief} entity={entity} path={entityPath} save={(patch) => updateItem({ sceneId: id }, entityId, patch)} />
              )}
            </Items>
            <Transitions brief={brief} scene={scene} path={[...path, 'transitions']} save={(transitions) => save({ transitions })} />
          </>
        );
      }}
    </Items>
  );
}
