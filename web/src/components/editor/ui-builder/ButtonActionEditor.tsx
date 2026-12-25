'use client';

import { useUIBuilderStore } from '@/stores/uiBuilderStore';
import type { ButtonAction } from '@/stores/uiBuilderTypes';

const FIELD = 'mt-1 w-full rounded border border-zinc-700 bg-zinc-800 px-2 py-1 text-zinc-300';
const TYPES: [ButtonAction['type'], string][] = [
  ['none', 'Nothing'], ['show_screen', 'Open a screen'], ['hide_screen', 'Close a screen'], ['toggle_screen', 'Open or close a screen'],
  ['scene_reset', 'Restart game'], ['set_state', 'Change a value'], ['call_function', 'Run a script function'],
];

/** A value as the author types it: a number, true or false, or else text. */
function readValue(text: string): string | number | boolean {
  if (text === 'true' || text === 'false') return text === 'true';
  return text.trim() !== '' && Number.isFinite(Number(text)) ? Number(text) : text;
}

interface ButtonActionEditorProps {
  screenId: string;
  /** The AI can write a button without one. */
  action: ButtonAction | undefined;
  onChange: (action: ButtonAction) => void;
}

/** What a button does, and with which screen, value or function. */
export function ButtonActionEditor({ screenId, action = { type: 'none' }, onChange }: ButtonActionEditorProps) {
  const screens = useUIBuilderStore((s) => s.screens);

  const choose = (type: ButtonAction['type']) => {
    switch (type) {
      case 'show_screen': {
        const other = screens.find(({ id }) => id !== screenId);
        return onChange({ type, screenId: other?.id ?? '' });
      }
      case 'hide_screen': return onChange({ type, screenId });
      case 'toggle_screen': return onChange({ type, screenId: screens.find(({ id }) => id !== screenId)?.id ?? '' });
      case 'set_state': return onChange({ type, key: '', value: '' });
      case 'call_function': return onChange({ type, functionName: '' });
      default: return onChange({ type });
    }
  };

  return (
    <div className="space-y-2">
      <label className="block">
        <span className="text-zinc-400">When pressed</span>
        <select value={action.type} onChange={(event) => choose(event.target.value as ButtonAction['type'])} className={FIELD}>
          {TYPES.map(([type, label]) => <option key={type} value={type}>{label}</option>)}
        </select>
      </label>

      {(action.type === 'show_screen' || action.type === 'hide_screen' || action.type === 'toggle_screen') && (
        <label className="block">
          <span className="text-zinc-400">Screen</span>
          <select value={action.screenId ?? ''} onChange={(event) => onChange({ ...action, screenId: event.target.value })} className={FIELD}>
            {!screens.some(({ id }) => id === action.screenId) && <option value={action.screenId ?? ''}>Choose a screen</option>}
            {screens.map(({ id, name }) => <option key={id} value={id}>{id === screenId ? `${name} (this one)` : name}</option>)}
          </select>
        </label>
      )}

      {action.type === 'set_state' && (
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className="text-zinc-400">Name of the value</span>
            <input type="text" value={action.key ?? ''} onChange={(event) => onChange({ ...action, key: event.target.value })} placeholder="difficulty" className={FIELD} />
          </label>
          <label className="block">
            <span className="text-zinc-400">New value</span>
            <input type="text" value={String(action.value ?? '')} onChange={(event) => onChange({ ...action, value: readValue(event.target.value) })} placeholder="hard" className={FIELD} />
          </label>
        </div>
      )}

      {action.type === 'call_function' && (
        <label className="block">
          <span className="text-zinc-400">Name of the function</span>
          <input type="text" value={action.functionName ?? ''} onChange={(event) => onChange({ ...action, functionName: event.target.value })} placeholder="buyShield" className={FIELD} />
          <span className="mt-1 block text-[10px] text-zinc-400">
            A script says what it does: forge.ui.onButton(&quot;{action.functionName || 'buyShield'}&quot;, () =&gt; {'{ ... }'})
          </span>
        </label>
      )}
    </div>
  );
}
