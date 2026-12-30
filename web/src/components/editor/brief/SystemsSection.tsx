'use client';

import type { BriefIssuePath, GameBrief } from '@/lib/game-creation/briefSchema';
import { useBriefStore } from '@/lib/game-creation/briefStore';
import { zSystemCategory } from '@/lib/game-creation/types';
import { AddLine, CheckGroup, inWords, Items, Line, SelectField, TextField, type Save } from './BriefFields';
import { refusalOf, useBriefView } from './briefView';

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
  const { idOf } = useBriefView();
  return (
    <fieldset id={idOf(path)} tabIndex={-1} className="min-w-0 space-y-3">
      <legend className="text-sm font-medium leading-none text-[var(--sf-text)]">Settings</legend>
      {Object.entries(config).map(([key, value]) => (
        <Line
          key={key} path={path} removeLabel={`Remove the setting ${key}`}
          remove={() => save(Object.fromEntries(Object.entries(config).filter(([other]) => other !== key)))}
        >
          <TextField label={key} path={[...path, key]} value={toText(value)} save={(text) => save({ ...config, [key]: fromText(text) })} />
        </Line>
      ))}
      <AddLine
        label="New setting, such as speed" path={path}
        add={(key) => (Object.hasOwn(config, key) ? `There is already a setting "${key}".` : refusalOf(save({ ...config, [key]: '' })))}
      />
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
