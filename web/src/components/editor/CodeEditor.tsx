'use client';

import { useEffect, useState } from 'react';
import type { Editor, EditorProps, OnMount } from '@monaco-editor/react';
import { CODE_EDITOR_PATH } from '@/lib/scripting/codeEditorFiles';

/** How long the code editor may take to load before a plain text field takes its place. */
export const CODE_EDITOR_LOAD_TIMEOUT_MS = 30_000;

type LoadedEditor = typeof Editor;

/**
 * Load Monaco from our own site. Nothing is fetched before a script is opened.
 * @returns The editor component, once Monaco itself is there.
 * @throws When one of the files cannot be loaded.
 */
async function loadCodeEditor(): Promise<LoadedEditor> {
  const { loader, Editor: LoadedMonacoEditor } = await import('@monaco-editor/react');
  loader.config({ paths: { vs: CODE_EDITOR_PATH } });
  await loader.init();
  return LoadedMonacoEditor;
}

interface CodeEditorProps {
  /** Which script this is. Each has an undo history of its own: undo must not bring in the code of another object. */
  documentId: string;
  value: string;
  onChange: (value: string) => void;
  onMount: OnMount;
  options: NonNullable<EditorProps['options']>;
}

/**
 * The code editor, or a plain text field that says why when the code editor cannot load, so that
 * a script can always be read and changed (#10687).
 */
export function CodeEditor({ documentId, value, onChange, onMount, options }: CodeEditorProps) {
  const [loaded, setLoaded] = useState<LoadedEditor | 'failed' | null>(null);

  useEffect(() => {
    // The first outcome counts: an editor that arrives late must not replace a field someone types in.
    let settled = false;
    const settle = (outcome: LoadedEditor | 'failed') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      setLoaded(() => outcome);
    };
    const timer = setTimeout(() => {
      console.warn('The code editor did not load in time.');
      settle('failed');
    }, CODE_EDITOR_LOAD_TIMEOUT_MS);
    loadCodeEditor().then(settle, (error: unknown) => {
      console.warn('The code editor could not be loaded:', error);
      settle('failed');
    });
    return () => {
      settled = true;
      clearTimeout(timer);
    };
  }, []);

  if (loaded === null) {
    return (
      <div role="status" className="flex h-full items-center justify-center text-xs text-zinc-400">
        Loading the code editor...
      </div>
    );
  }

  if (loaded === 'failed') {
    return (
      <div className="flex h-full flex-col">
        <p role="status" className="border-b border-zinc-800 px-3 py-1.5 text-xs text-amber-400">
          The code editor could not be loaded, so this is a plain text field. You can edit and save your
          script as usual. To try again, save your project and reload the page.
        </p>
        <textarea
          key={documentId}
          aria-label="Script code"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          className="min-h-0 w-full flex-1 resize-none bg-zinc-900 px-3 py-2 font-mono text-xs text-zinc-200 focus:outline-none focus:ring-1 focus:ring-inset focus:ring-blue-500"
        />
      </div>
    );
  }

  const LoadedMonacoEditor = loaded;
  return (
    <LoadedMonacoEditor
      key={documentId}
      height="100%"
      defaultLanguage="typescript"
      value={value}
      onChange={(next = '') => onChange(next)}
      onMount={onMount}
      theme="vs-dark"
      // With its newer input method Monaco types into a plain `div`. The editor's shortcuts then
      // take the keys: X switched the axes and never reached the code, Delete deleted the object.
      options={{ ...options, editContext: false }}
    />
  );
}
