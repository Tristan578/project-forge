'use client';

import type { GameBrief } from '@/lib/game-creation/briefSchema';
import { useBriefStore } from '@/lib/game-creation/briefStore';
import { Items, SelectField, TextField } from './BriefFields';

const TYPES = [
  { value: '3d-model', label: '3D model' },
  { value: 'texture', label: 'Texture' },
  { value: 'sprite', label: 'Sprite' },
  { value: 'sound', label: 'Sound' },
  { value: 'music', label: 'Music' },
  { value: 'voice', label: 'Voice' },
];
const PRIORITIES = [
  { value: 'nice-to-have', label: 'Nice to have: the game is built without it' },
  { value: 'required', label: 'Required: no game without it' },
];

/** The pictures, models and sounds that the game needs. */
export function AssetsSection({ brief }: { brief: GameBrief }) {
  const { updateItem } = useBriefStore.getState();
  const names = [...new Set(brief.scenes.flatMap(({ entities }) => entities.map(({ name }) => name)))].map((name) => ({ value: name, label: name }));
  return (
    <Items
      noun="asset" list="assetManifest" path={['assetManifest']} items={brief.assetManifest}
      titleOf={({ type, description }) => `${TYPES.find(({ value }) => value === type)!.label}: ${description}`}
      fresh={() => ({ type: '3d-model', description: 'New asset', styleDirective: '', priority: 'nice-to-have', fallback: 'primitive:cube' })}
    >
      {({ type, description, entityRef, styleDirective, priority, fallback }, path, id) => {
        const save = (patch: object) => updateItem('assetManifest', id, patch);
        // An entity that was renamed or removed since. The brief reports it, and it stays until another is picked.
        const gone = entityRef !== undefined && !names.some(({ value }) => value === entityRef) ? [{ value: entityRef, label: `${entityRef} (not in the brief)` }] : [];
        return (
          <>
            <SelectField label="Type" path={[...path, 'type']} value={type} options={TYPES} save={(next) => save({ type: next })} />
            <TextField label="What it shows, or sounds like" path={[...path, 'description']} value={description} save={(next) => save({ description: next })} />
            <SelectField
              label="For" path={[...path, 'entityRef']} value={entityRef ?? ''} options={[{ value: '', label: 'The game as a whole' }, ...gone, ...names]}
              save={(next) => save({ entityRef: next === '' ? undefined : next })}
            />
            <TextField label="Style" path={[...path, 'styleDirective']} value={styleDirective} save={(next) => save({ styleDirective: next })} />
            <SelectField label="Priority" path={[...path, 'priority']} value={priority} options={PRIORITIES} save={(next) => save({ priority: next })} />
            <TextField label="Stand-in until it is there, such as primitive:sphere" path={[...path, 'fallback']} value={fallback} save={(next) => save({ fallback: next })} />
          </>
        );
      }}
    </Items>
  );
}
