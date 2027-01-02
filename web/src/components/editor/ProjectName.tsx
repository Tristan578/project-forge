'use client';

import { useState } from 'react';
import { showError } from '@/lib/toast';
import { useEditorStore } from '@/stores/editorStore';

const MAX_LENGTH = 200;

/** The name of the open project in the bar. A click renames it, as the dashboard does. */
export function ProjectName() {
  const projectId = useEditorStore((s) => s.projectId);
  const name = useEditorStore((s) => s.projectName);
  const setProjectName = useEditorStore((s) => s.setProjectName);
  const [draft, setDraft] = useState<string | null>(null);
  if (projectId === null || name === null) return null;

  const rename = async () => {
    const next = draft?.trim() ?? '';
    setDraft(null);
    if (next === '' || next === name) return;
    setProjectName(next);
    try {
      const response = await fetch(`/api/projects/${projectId}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: next }) });
      if (response.ok) return;
    } catch {
      // Told below.
    }
    // Another project can be open by now, or the author has renamed it again.
    const now = useEditorStore.getState();
    if (now.projectId === projectId && now.projectName === next) setProjectName(name);
    showError(`The project could not be renamed. It is still called "${name.slice(0, 40)}". Check your connection and try again.`);
  };

  if (draft !== null) {
    return (
      <input
        aria-label="Project name"
        value={draft}
        maxLength={MAX_LENGTH}
        autoFocus
        onFocus={(event) => event.target.select()}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => { void rename(); }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
          if (event.key === 'Escape') setDraft(null);
        }}
        className="w-40 rounded border border-[var(--sf-border)] bg-[var(--sf-bg-surface)] px-1 py-0.5 text-xs text-[var(--sf-text)]"
      />
    );
  }
  return (
    <button
      type="button"
      onClick={() => setDraft(name)}
      title={`Rename the project "${name}"`}
      className="max-w-[200px] truncate rounded px-1 py-0.5 text-xs text-[var(--sf-text-secondary)] hover:bg-[var(--sf-bg-elevated)] hover:text-[var(--sf-text)]"
    >
      {name}
    </button>
  );
}
