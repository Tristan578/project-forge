'use client';

import { InfoTooltip } from '@/components/ui/InfoTooltip';
import { starterScript } from '@/lib/scripting/starterScript';
import { ownEntry } from '@/lib/scripting/scriptDrafts';
import { useChatStore } from '@/stores/chatStore';
import { useEditorStore } from '@/stores/editorStore';
import { dropScriptDrafts } from '@/stores/scriptDraftStore';
import { useWorkspaceStore } from '@/stores/workspaceStore';
import { CollapsibleSection } from './CollapsibleSection';

const BUTTON = 'rounded bg-[var(--sf-bg-surface)] px-2 py-1.5 text-xs text-zinc-400 hover:bg-[var(--sf-bg-elevated)] hover:text-zinc-300';

/**
 * The selected object's script in the Inspector: add one and start writing, or open it, switch it
 * on and off, and remove it (#10689).
 */
export function ScriptSection({ entityId, entityName }: { entityId: string; entityName: string | null }) {
  const script = useEditorStore((s) => ownEntry(s.allScripts, entityId));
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
        <div className="space-y-2">
        <div className="flex items-center gap-2">
          <button type="button" data-testid="script-open" onClick={open} className={`flex-1 ${BUTTON}`}>Open Script</button>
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
        </div>
        {!script.enabled && (
          <p className="text-[10px] text-zinc-400">
            This script does not run. If it came with a file from someone else, open and read it before
            you turn it on: scripts run as you and can use your tokens.
          </p>
        )}
        <button
          type="button"
          aria-label="Remove script"
          onClick={() => {
            // First, or their own click would be reported as a change from elsewhere.
            dropScriptDrafts([entityId]);
            removeScript(entityId);
          }}
          className="mt-2 text-xs text-zinc-400 underline hover:text-red-400"
        >
          Remove
        </button>
        </div>
      ) : (
        <button
          type="button"
          data-testid="script-add"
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
