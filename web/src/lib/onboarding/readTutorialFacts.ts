import { ownEntry } from '@/lib/scripting/scriptDrafts';
import { useChatStore } from '@/stores/chatStore';
import { useEditorStore } from '@/stores/editorStore';
import type { TutorialFacts } from './tutorialActions';
import { findTutorialTarget } from './tutorialTarget';

const CHAT = ['[data-testid="chat-overlay"]', '#tabpanel-chat'];

/** How things are in the editor now, as far as the steps of a tutorial look at them. */
export function readTutorialFacts(): TutorialFacts {
  const editor = useEditorStore.getState();
  const { primaryId, primaryTransform } = editor;
  return {
    names: Object.fromEntries(Object.values(editor.sceneGraph.nodes).map((node) => [node.entityId, node.name])),
    selectedId: primaryId,
    selectedName: editor.primaryName,
    // For a moment after a selection it is still that of the object before.
    position: primaryTransform?.entityId === primaryId ? primaryTransform?.position ?? null : null,
    color: editor.primaryMaterial?.baseColor ?? null,
    physicsOn: primaryId !== null && editor.physicsEnabled,
    bodyType: editor.primaryPhysics?.bodyType ?? null,
    script: primaryId === null ? null : ownEntry(editor.allScripts, primaryId)?.source ?? null,
    playing: editor.engineMode !== 'edit',
    chatOpen: findTutorialTarget(CHAT) !== null,
    sentMessages: useChatStore.getState().messages.filter((message) => message.role === 'user').length,
  };
}
