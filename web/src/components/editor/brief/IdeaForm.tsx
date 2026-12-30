'use client';

import { useId, useState } from 'react';
import { flushSync } from 'react-dom';
import { Sparkles, Square } from 'lucide-react';
import { Button, InlineAlert, Label, Textarea } from '@spawnforge/ui';
import { useBriefDraftStore } from '@/lib/game-creation/briefDraftStore';
import { useBriefStore } from '@/lib/game-creation/briefStore';
import { TOKEN_COSTS } from '@/lib/tokens/pricing';
import { useEditorStore } from '@/stores/editorStore';
import { useBriefView } from './briefView';

/** What the server takes. */
const MAX_IDEA = 1000;

/** The assistant writes the brief from an idea. What it writes is then edited like any other. */
export function IdeaForm() {
  const id = useId();
  const { goTo, say } = useBriefView();
  const [idea, setIdea] = useState('');
  const { running, error, write, cancel } = useBriefDraftStore();
  const sceneType = useEditorStore((s) => s.projectType);
  const brief = useBriefStore((s) => s.brief);

  const start = async () => {
    say('The AI is writing the brief. This takes a moment.');
    const isWritten = await write(idea.trim(), brief?.projectType ?? sceneType);
    if (!isWritten) return;
    say(brief === null ? 'The brief is written. Change whatever you like.' : 'The new brief is here. Undo brings yours back.');
    goTo(['overview']);
  };
  const stop = () => {
    flushSync(cancel);
    // The Cancel button is gone.
    document.getElementById(id)?.focus();
    say('Stopped. Your brief is unchanged. The tokens for this draft may be used all the same.');
  };

  return (
    <div className="space-y-2">
      <Label htmlFor={id}>Your idea</Label>
      <Textarea id={id} value={idea} maxLength={MAX_IDEA} disabled={running !== null} aria-describedby={`${id}-cost`} onChange={({ target }) => setIdea(target.value)} />
      <p id={`${id}-cost`} className="text-xs text-[var(--sf-text-secondary)]">
        The AI writes a brief from it, and asks you what it cannot know. Uses {TOKEN_COSTS.chat_long} tokens.
        {brief !== null && ' It replaces this brief. One Undo brings yours back.'}
      </p>
      {error !== null && <InlineAlert variant="error">{error}</InlineAlert>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" disabled={running !== null || idea.trim() === ''} onClick={() => void start()}>
          <Sparkles size={14} aria-hidden="true" /> {running === null ? 'Generate from idea' : 'Writing the brief…'}
        </Button>
        {running !== null && <Button type="button" variant="ghost" size="sm" onClick={stop}><Square size={14} aria-hidden="true" /> Cancel</Button>}
      </div>
    </div>
  );
}
