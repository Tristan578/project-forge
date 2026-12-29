'use client';

import { Cloud, CloudOff, Loader2 } from 'lucide-react';
import { useEditorStore } from '@/stores/editorStore';

/** The time of today's save, or the day of an older one. */
export function formatSavedAt(savedAt: string, now = new Date()): string {
  const date = new Date(savedAt);
  if (Number.isNaN(date.getTime())) return '';
  return date.toDateString() === now.toDateString()
    ? date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : date.toLocaleDateString([], { day: 'numeric', month: 'short', ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
}

export type SaveState = 'saving' | 'failed' | 'saved' | 'unsaved';

/** How the open project stands, for everything that shows it. */
export const useSaveState = (): SaveState => useEditorStore((s) => {
  if (s.cloudSaveStatus === 'saving') return 'saving';
  if (s.cloudSaveStatus === 'error') return 'failed';
  return !s.sceneModified && !s.cloudModified && s.lastCloudSave !== null ? 'saved' : 'unsaved';
});

/** Whether the open project is saved in the cloud, in words. Nothing without a project. */
export function SaveStatus() {
  const projectId = useEditorStore((s) => s.projectId);
  const state = useSaveState();
  const savedAt = useEditorStore((s) => s.lastCloudSave);
  if (projectId === null) return null;
  const text = {
    saving: 'Saving…', failed: 'Not saved', saved: `Saved ${formatSavedAt(savedAt ?? '')}`.trim(), unsaved: 'Unsaved changes',
  }[state];
  return (
    <div role="status" className="flex h-6 items-center gap-1 whitespace-nowrap px-1 text-[11px] text-[var(--sf-text-secondary)]">
      {state === 'saving' ? <Loader2 size={13} className="animate-spin" aria-hidden="true" />
        : state === 'failed' ? <CloudOff size={13} className="text-red-500" aria-hidden="true" />
          : <Cloud size={13} className={state === 'saved' ? 'text-green-500' : ''} aria-hidden="true" />}
      {text}
    </div>
  );
}
