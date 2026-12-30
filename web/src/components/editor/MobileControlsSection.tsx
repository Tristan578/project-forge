'use client';

/** The creator's choices for the stick and the buttons that a game has on a phone (#10632). Saved with the scene. */
import { useId } from 'react';
import { Smartphone } from 'lucide-react';
import { useEditorStore } from '@/stores/editorStore';
import { MAX_BUTTONS, MIN_TOUCH_OPACITY, TOUCH_SIZE_LIMITS, type MobileTouchConfig } from '@/lib/play/touchLayout';

const ROW = 'flex items-center gap-2';
const LABEL = 'w-20 shrink-0 text-xs text-[var(--sf-text-secondary)]';
const CHECKBOX = 'h-3.5 w-3.5 rounded border-zinc-600 bg-zinc-800 text-blue-500 focus:ring-1 focus:ring-blue-500 focus:ring-offset-0';
const SELECT = 'min-w-0 flex-1 rounded border border-zinc-700 bg-zinc-800 px-2 py-1 text-xs text-zinc-300 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500';
const VALUE = 'w-12 text-right text-xs tabular-nums text-[var(--sf-text-secondary)]';

/** @returns The group for the Scene Settings panel. */
export function MobileControlsSection() {
  const config = useEditorStore((s) => s.mobileTouchConfig);
  const update = useEditorStore((s) => s.updateMobileTouchConfig);
  const bindings = useEditorStore((s) => s.inputBindings);
  // The panel can be there more than once.
  const id = useId();
  const { buttons } = config;
  const bound = bindings.filter(({ player }) => (player ?? 0) === 0).map(({ actionName }) => actionName).sort();
  // One that was removed since stays in the list, so that it can be unticked.
  const names = [...new Set([...bound, ...(buttons ?? [])])];

  return (
    <div role="group" aria-labelledby={`${id}-heading`} className="border-t border-[var(--sf-border)] pt-4">
      <h3 id={`${id}-heading`} className="mb-3 flex items-center gap-1 text-xs font-semibold uppercase tracking-wide text-[var(--sf-text-secondary)]">
        <Smartphone size={12} />
        Mobile Controls
      </h3>
      <div className="space-y-3">
        <div className={ROW}>
          <label htmlFor={`${id}-enabled`} className={LABEL}>Enabled</label>
          <input id={`${id}-enabled`} type="checkbox" checked={config.enabled} onChange={(e) => update({ enabled: e.target.checked })} className={CHECKBOX} />
        </div>
        {config.enabled && (
          <>
            <p className="text-xs text-[var(--sf-text-secondary)]">Players with a touch screen get a stick and buttons in the published or exported game.</p>
            <div className={ROW}>
              <label htmlFor={`${id}-stick`} className={LABEL}>Stick</label>
              <select id={`${id}-stick`} value={config.stick} onChange={(e) => update({ stick: e.target.value as MobileTouchConfig['stick'] })} className={SELECT}>
                <option value="left">Left, buttons right</option>
                <option value="right">Right, buttons left</option>
                <option value="none">No stick</option>
              </select>
            </div>
            <div className={ROW}>
              <label htmlFor={`${id}-size`} className={LABEL}>Button size</label>
              <input id={`${id}-size`} type="range" min={TOUCH_SIZE_LIMITS.min} max={TOUCH_SIZE_LIMITS.max} step={4} value={config.size}
                onChange={(e) => update({ size: Number(e.target.value) })} className="min-w-0 flex-1 cursor-pointer accent-zinc-300" />
              <span className={VALUE}>{config.size}px</span>
            </div>
            <div className={ROW}>
              <label htmlFor={`${id}-opacity`} className={LABEL}>Opacity</label>
              <input id={`${id}-opacity`} type="range" min={MIN_TOUCH_OPACITY} max={1} step={0.05} value={config.opacity}
                onChange={(e) => update({ opacity: Number(e.target.value) })} className="min-w-0 flex-1 cursor-pointer accent-zinc-300" />
              <span className={VALUE}>{Math.round(config.opacity * 100)}%</span>
            </div>
            <div className={ROW}>
              <label htmlFor={`${id}-buttons`} className={LABEL}>Buttons</label>
              <select id={`${id}-buttons`} value={buttons === null ? 'auto' : 'own'} onChange={(e) => update({ buttons: e.target.value === 'auto' ? null : [] })} className={SELECT}>
                <option value="auto">For the actions that the game uses</option>
                <option value="own">My own choice</option>
              </select>
            </div>
            {buttons !== null && (
              <fieldset className="space-y-1 rounded bg-[var(--sf-bg-elevated)] p-2">
                <legend className="sr-only">Actions with a button</legend>
                <p className="text-xs text-[var(--sf-text-secondary)]">Up to {MAX_BUTTONS}. The one you tick first is nearest to the corner.</p>
                {names.map((name) => (
                  <label key={name} className="flex items-center gap-2 text-xs text-[var(--sf-text-secondary)]">
                    <input type="checkbox" checked={buttons.includes(name)} disabled={!buttons.includes(name) && buttons.length >= MAX_BUTTONS} className={CHECKBOX}
                      onChange={(e) => update({ buttons: e.target.checked ? [...buttons, name] : buttons.filter((each) => each !== name) })} />
                    <span className="min-w-0 flex-1 break-words">{name}</span>
                    {!bound.includes(name) && <span className="text-amber-400">No key is bound to it</span>}
                  </label>
                ))}
              </fieldset>
            )}
            <div className={ROW}>
              <label htmlFor={`${id}-quality`} className={LABEL}>Auto Low</label>
              <input id={`${id}-quality`} type="checkbox" checked={config.autoReduceQuality} onChange={(e) => update({ autoReduceQuality: e.target.checked })} className={CHECKBOX} />
              <span className="text-xs text-[var(--sf-text-secondary)]">Reduce quality on mobile</span>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
