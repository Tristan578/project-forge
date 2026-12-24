'use client';

import { InfoTooltip } from '@/components/ui/InfoTooltip';
import { starterScript } from '@/lib/scripting/starterScript';
import { useChatStore } from '@/stores/chatStore';
import { useEditorStore } from '@/stores/editorStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import { CollapsibleSection } from './CollapsibleSection';

const BUTTON = 'rounded bg-[var(--sf-bg-surface)] px-2 py-1.5 text-xs text-zinc-400 hover:bg-[var(--sf-bg-elevated)] hover:text-zinc-300';

/**
 * The selected object's script in the Inspector: add one and start writing, or open it, switch it
 * on and off, and remove it (#10689).
 */
export function ScriptSection({ entityId, entityName }: { entityId: string; entityName: string | null }) {
  const script = useEditorStore((s) => s.allScripts[entityId]);
  const setScript = useEditorStore((s) => s.setScript);
  const removeScript = useEditorStore((s) => s.removeScript);
  const setRightPanelTab = useChatStore((s) => s.setRightPanelTab);
  const openScriptEditor = useWorkspaceStore((s) => s.openScriptEditor);

  const open = () => {
    openScriptEditor(entityId, entityName ?? 'Object');
    // The compact layout has no dock; there the script is a tab beside the Inspector.
    setRightPanelTab('script');
  };

  return (
    <CollapsibleSection id="script" title="Script" headerRight={<InfoTooltip term="script" />}>
      {script ? (
        <div className="flex items-center gap-2">
          <button type="button" onClick={open} className={`flex-1 ${BUTTON}`}>Open Script</button>
          <label className="flex items-center gap-1 text-xs text-zinc-400">
            <input
              type="checkbox"
              role="switch"
              aria-label="Script on"
              checked={script.enabled}
              onChange={(event) => setScript(entityId, script.source, event.target.checked, script.template ?? undefined)}
              className="h-3 w-3"
            />
            {script.enabled ? 'On' : 'Off'}
          </label>
          <button type="button" aria-label="Remove script" onClick={() => removeScript(entityId)} className={BUTTON}>Remove</button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => {
            setScript(entityId, starterScript(entityName), true);
            open();
          }}
          className={`w-full ${BUTTON}`}
        >
          Add Script
        </button>
      )}
    </CollapsibleSection>
  );
}
