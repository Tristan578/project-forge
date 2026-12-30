'use client';

import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { Button, Input, Label } from '@spawnforge/ui';
import type { BriefIssuePath, GameBrief } from '@/lib/game-creation/briefSchema';
import { useBriefStore } from '@/lib/game-creation/briefStore';
import { zSystemCategory } from '@/lib/game-creation/types';
import { CheckGroup, inWords, Items, SelectField, TextField, type Save } from './BriefFields';
import { useBriefView } from './briefView';

type Config = GameBrief['systems'][number]['config'];

const PRIORITIES = [
  { value: 'core', label: 'Core: the game needs it' },
  { value: 'secondary', label: 'Secondary: the game is better with it' },
  { value: 'polish', label: 'Polish: for the end' },
];
const CATEGORIES = zSystemCategory.options.map((value) => ({ value, label: inWords(value) }));

/** A setting as text: a number, `true` or a list as JSON, and text as it is unless it would read as one of those. */
const toText = (value: Config[string]) => (typeof value === 'string' && fromText(value) === value ? value : JSON.stringify(value));

function fromText(text: string): Config[string] {
  try {
    return JSON.parse(text) as Config[string];
  } catch {
    return text;
  }
}

/** The free settings of a system. Which ones mean something depends on its type. */
function Settings({ config, path, save }: { config: Config; path: BriefIssuePath; save: Save<Config> }) {
  const { idOf, say } = useBriefView();
  const [name, setName] = useState('');
  const newId = `${idOf(path)}-new`;
  const add = () => {
    const key = name.trim();
    if (key === '') return;
    if (Object.hasOwn(config, key)) return say(`There is already a setting "${key}".`);
    if (save({ ...config, [key]: '' }).ok) {
      setName('');
      say(`Added the setting "${key}".`);
    }
  };
  return (
    <fieldset id={idOf(path)} tabIndex={-1} className="min-w-0 space-y-3">
      <legend className="text-sm font-medium leading-none text-[var(--sf-text)]">Settings</legend>
      {Object.entries(config).map(([key, value]) => (
        <div key={key} className="flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <TextField label={key} path={[...path, key]} value={toText(value)} save={(text) => save({ ...config, [key]: fromText(text) })} />
          </div>
          <Button
            type="button" variant="ghost" size="sm" className="min-w-11 sm:min-w-8" aria-label={`Remove the setting ${key}`}
            onClick={() => {
              save(Object.fromEntries(Object.entries(config).filter(([other]) => other !== key)));
              document.getElementById(newId)?.focus();
            }}
          >
            <Trash2 size={14} aria-hidden="true" />
          </Button>
        </div>
      ))}
      <div className="flex items-end gap-2">
        <div className="min-w-0 flex-1 space-y-1.5">
          <Label htmlFor={newId}>New setting, such as speed</Label>
          <Input
            id={newId} value={name} onChange={({ target }) => setName(target.value)}
            onKeyDown={({ key }) => { if (key === 'Enter') add(); }}
          />
        </div>
        <Button type="button" variant="outline" size="sm" onClick={add} disabled={name.trim() === ''}>Add</Button>
      </div>
    </fieldset>
  );
}

export function SystemsSection({ systems }: { systems: GameBrief['systems'] }) {
  const { updateItem } = useBriefStore.getState();
  return (
    <Items
      noun="system" list="systems" path={['systems']} items={systems}
      titleOf={({ category, type }) => `${inWords(category)}: ${type}`}
      fresh={() => ({ category: 'world', type: 'new', config: {}, priority: 'core' })}
    >
      {(system, path, id) => {
        const save = (patch: object) => updateItem('systems', id, patch);
        return (
          <>
            <SelectField label="Kind" path={[...path, 'category']} value={system.category} options={CATEGORIES} save={(category) => save({ category })} />
            <TextField label="How it works, in a word or two" path={[...path, 'type']} value={system.type} save={(type) => save({ type })} />
            <SelectField label="Priority" path={[...path, 'priority']} value={system.priority} options={PRIORITIES} save={(priority) => save({ priority })} />
            <Settings config={system.config} path={[...path, 'config']} save={(config) => save({ config })} />
            <CheckGroup
              label="Needs these first" path={[...path, 'dependsOn']} chosen={system.dependsOn} offered={zSystemCategory.options}
              save={(dependsOn) => save({ dependsOn })}
            />
          </>
        );
      }}
    </Items>
  );
}
