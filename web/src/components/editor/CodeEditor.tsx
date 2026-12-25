'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Editor, EditorProps, OnMount } from '@monaco-editor/react';
import { CODE_EDITOR_PATH } from '@/lib/scripting/codeEditorFiles';
import { requestScriptFocus, takeScriptFocus, useScriptFocus } from '@/lib/scripting/scriptFocus';

/** How long the code editor may take to load before a plain text field takes its place. */
export const CODE_EDITOR_LOAD_TIMEOUT_MS = 30_000;
/** After this long the plain text field is offered. */
export const CODE_EDITOR_OFFER_MS = 10_000;

type LoadedEditor = typeof Editor;
/** The code editor, a plain field because it failed or because someone chose it, or nothing yet. */
type Shown = LoadedEditor | 'failed' | 'plain' | null;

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
  /** Whose script this is. A request for the focus names its object. */
  entityId: string;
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
export function CodeEditor({ entityId, documentId, value, onChange, onMount, options }: CodeEditorProps) {
  const [loaded, setLoaded] = useState<Shown>(null);
  const [slow, setSlow] = useState(false);
  const focusWanted = useScriptFocus((s) => s.entityId === entityId);
  const field = useRef<{ focus: () => void } | null>(null);

  const giveFocus = useCallback(() => {
    if (field.current && takeScriptFocus(entityId)) field.current.focus();
  }, [entityId]);
  useEffect(() => {
    if (focusWanted) giveFocus();
  }, [focusWanted, loaded, giveFocus]);

  useEffect(() => {
    // The first outcome counts: an editor that arrives late must not replace a field someone types in.
    let settled = false;
    const settle = (outcome: LoadedEditor | 'failed') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(offer);
      setLoaded((already: Shown) => already ?? outcome);
    };
    const offer = setTimeout(() => setSlow(true), CODE_EDITOR_OFFER_MS);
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
      clearTimeout(offer);
    };
  }, []);

  if (loaded === null) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 text-xs text-zinc-400">
        <p role="status">Loading the code editor...</p>
        {slow && (
          <button
            type="button"
            onClick={() => {
              requestScriptFocus(entityId);
              setLoaded('plain');
            }}
            className="rounded bg-zinc-800 px-2 py-1 text-zinc-300 hover:bg-zinc-700"
          >
            Write in a plain text field instead
          </button>
        )}
      </div>
    );
  }

  if (loaded === 'failed' || loaded === 'plain') {
    return (
      <div className="flex h-full flex-col">
        {loaded === 'failed' && <p role="status" className="border-b border-zinc-800 px-3 py-1.5 text-xs text-amber-400">
          The code editor could not be loaded, so this is a plain text field. You can edit and save your
          script as usual. To try again, save your project and reload the page.
        </p>}
        <textarea
          key={documentId}
          ref={(element) => { field.current = element; }}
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
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1">
        <LoadedMonacoEditor
          key={documentId}
          height="100%"
          defaultLanguage="typescript"
          value={value}
          onChange={(next = '') => onChange(next)}
          onMount={(editor, monaco) => {
            onMount(editor, monaco);
            field.current = editor;
            giveFocus();
          }}
          theme="vs-dark"
          // With its newer input method Monaco types into a plain `div`. The editor's shortcuts then
          // take the keys: X switched the axes and never reached the code, Delete deleted the object.
          options={{ ...options, editContext: false }}
        />
      </div>
      <p className="px-2 py-0.5 text-[10px] text-zinc-400">
        Tab moves the code in. To leave the code with Tab, press Ctrl+M first (Ctrl+Shift+M on a Mac).
      </p>
    </div>
  );
}
