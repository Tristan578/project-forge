'use client';

import { useState, useCallback, useId } from 'react';
import { useScrollLock } from '@spawnforge/ui';
import { useDialogA11y } from '@/hooks/useDialogA11y';
import { X } from 'lucide-react';

interface NewProjectDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onCreate: (name: string) => Promise<string | null>;
}

export function NewProjectDialog({ isOpen, onClose, onCreate }: NewProjectDialogProps) {
  const [name, setName] = useState('My Game');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleClose = useCallback(() => {
    if (creating) return;
    setName('My Game');
    setError(null);
    onClose();
  }, [onClose, creating]);

  const handleSubmit = useCallback(async () => {
    if (!name.trim() || creating) return;
    setCreating(true);
    setError(null);
    try {
      const err = await onCreate(name.trim());
      if (err) {
        setError(err);
      } else {
        setName('My Game');
        setError(null);
        onClose();
      }
    } catch (e) {
      // Log error for debugging purposes and show a user-friendly message
      console.error('Failed to create project:', e);
      setError('Failed to create project. Please try again.');
    } finally {
      setCreating(false);
    }
  }, [name, creating, onCreate, onClose]);

  const id = useId();
  const dialogRef = useDialogA11y(handleClose);
  useScrollLock(isOpen);

  if (!isOpen) return null;

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby={`${id}-title`}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleSubmit();
        }}
        className="w-[400px] rounded-lg border border-zinc-700 bg-zinc-900 shadow-xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-zinc-700 px-4 py-3">
          <h2 id={`${id}-title`} className="font-semibold text-zinc-200">New Project</h2>
          <button
            type="button"
            aria-label="Close"
            onClick={handleClose}
            disabled={creating}
            className="text-zinc-400 hover:text-zinc-200 disabled:opacity-50"
          >
            <X size={18} />
          </button>
        </div>

        {/* Content */}
        <div className="p-4">
          <label htmlFor={`${id}-name`} className="mb-2 block text-sm text-zinc-400">
            Project Name
          </label>
          <input
            id={`${id}-name`}
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            disabled={creating}
            className="w-full rounded border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-200 focus:outline-none focus:ring-1 focus:ring-blue-500 disabled:opacity-50"
            autoFocus
            placeholder="My Game"
          />
          {error && (
            <p role="alert" className="mt-2 text-sm text-red-400">{error}</p>
          )}
        </div>

        {/* Footer */}
        <div className="flex justify-end gap-2 border-t border-zinc-700 px-4 py-3">
          <button
            type="button"
            onClick={handleClose}
            disabled={creating}
            className="rounded px-4 py-1.5 text-sm text-zinc-400 hover:bg-zinc-800 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!name.trim() || creating}
            className="rounded bg-blue-600 px-4 py-1.5 text-sm text-white hover:opacity-90 disabled:opacity-50"
          >
            {creating ? 'Creating...' : 'Create'}
          </button>
        </div>
      </form>
    </div>
  );
}
