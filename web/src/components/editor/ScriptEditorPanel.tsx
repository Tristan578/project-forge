'use client';

import { useState, useCallback, useEffect, useRef, useMemo } from 'react';
import dynamic from 'next/dynamic';
import { Trash2, Save, FileCode } from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { useEditorStore } from '@/stores/editorStore';
import { SCRIPT_TEMPLATES } from '@/lib/scripting/scriptTemplates';
import { FORGE_TYPE_DEFINITIONS } from '@/lib/scripting/forgeTypes';
import type { VisualScriptGraph } from '@/lib/scripting/visualScriptTypes';
import { compileGraph } from '@/lib/scripting/graphCompiler';
import { showInfo } from '@/lib/toast';
import { COMMIT_EDITS_EVENT } from '@/lib/workspace/commitPendingEdits';

// Dynamic import Monaco with SSR disabled (it accesses browser APIs)
const MonacoEditor = dynamic(() => import('@monaco-editor/react'), { ssr: false });

// Dynamic import VisualScriptEditor with SSR disabled (React Flow doesn't support SSR)
const VisualScriptEditor = dynamic(
  () => import('./VisualScriptEditor').then(mod => ({ default: mod.VisualScriptEditor })),
  { ssr: false, loading: () => <div className="flex h-full items-center justify-center text-zinc-400 text-xs">Loading graph editor...</div> }
);

const DEFAULT_SCRIPT = `function onStart() {
  forge.log("Script started!");
}

function onUpdate(dt) {
  // Write your game logic here
}
`;

interface ScriptDraft {
  source: string;
  /** The stored script that the author started from. */
  base: string;
}

/** Ids come from scene files, so an inherited key must not read as a script. */
const ownScript = <T,>(scripts: Record<string, T>, id: string): T | undefined =>
  Object.hasOwn(scripts, id) ? scripts[id] : undefined;

export function ScriptEditorPanel() {
  const primaryId = useEditorStore((s) => s.primaryId);
  const primaryName = useEditorStore((s) => s.primaryName);
  const primaryScript = useEditorStore((s) => s.primaryScript);
  const allScripts = useEditorStore((s) => s.allScripts);
  const scriptLogs = useEditorStore((s) => s.scriptLogs);
  const setScript = useEditorStore((s) => s.setScript);
  const removeScript = useEditorStore((s) => s.removeScript);
  const applyScriptTemplate = useEditorStore((s) => s.applyScriptTemplate);
  const clearScriptLogs = useEditorStore((s) => s.clearScriptLogs);

  const [viewMode, setViewMode] = useState<'code' | 'graph'>('code');
  const [graphData, setGraphData] = useState<VisualScriptGraph>({ nodes: [], edges: [] });
  // Code that is typed and not saved yet, by the object it belongs to.
  const [drafts, setDrafts] = useState<ReadonlyMap<string, ScriptDraft>>(new Map());
  const [showConsole, setShowConsole] = useState(true);
  const consoleRef = useRef<HTMLDivElement>(null);
  const monacoSetup = useRef(false);

  const currentScript = primaryId ? ownScript(allScripts, primaryId) ?? primaryScript : null;
  const storedSource = currentScript?.source ?? '';
  const enabled = currentScript?.enabled ?? true;
  // A script that was changed elsewhere, such as by the assistant, replaces the draft.
  const draft = primaryId ? drafts.get(primaryId) : undefined;
  const isDirty = draft !== undefined && draft.base === storedSource;
  const source = isDirty ? draft.source : storedSource;

  const dropDraft = useCallback((entityId: string) => {
    setDrafts((all) => new Map([...all].filter(([id]) => id !== entityId)));
  }, []);

  // Auto-scroll console
  useEffect(() => {
    if (consoleRef.current) {
      consoleRef.current.scrollTop = consoleRef.current.scrollHeight;
    }
  }, [scriptLogs]);

  const handleSave = useCallback(() => {
    if (!primaryId) return;
    setScript(primaryId, source, enabled);
    dropDraft(primaryId);
  }, [primaryId, source, enabled, setScript, dropDraft]);

  // Ctrl+S and Ctrl+P save the drafts first, each one to the object it was typed for.
  useEffect(() => {
    if (drafts.size === 0) return;
    const commit = (e: Event) => {
      const state = useEditorStore.getState();
      const stored = (id: string) => ownScript(state.allScripts, id) ?? (id === state.primaryId ? state.primaryScript : null);
      const valid = [...drafts].filter(([id, { base }]) => stored(id)?.source === base);
      if (valid.length === 0) return;
      // Stop puts the scripts from before Play back, so a draft would be lost (#10584).
      if (state.engineMode !== 'edit') {
        showInfo('Your script changes are not saved yet. Press Stop, then save again.');
        return;
      }
      e.preventDefault();
      for (const [id, { source: code }] of valid) setScript(id, code, stored(id)?.enabled ?? true);
      setDrafts(new Map());
    };
    window.addEventListener(COMMIT_EDITS_EVENT, commit);
    return () => window.removeEventListener(COMMIT_EDITS_EVENT, commit);
  }, [drafts, setScript]);

  const handleAddScript = useCallback(() => {
    if (!primaryId) return;
    setScript(primaryId, DEFAULT_SCRIPT, true);
    dropDraft(primaryId);
  }, [primaryId, setScript, dropDraft]);

  const handleRemoveScript = useCallback(() => {
    if (!primaryId) return;
    removeScript(primaryId);
    dropDraft(primaryId);
  }, [primaryId, removeScript, dropDraft]);

  const handleApplyTemplate = useCallback(
    (templateId: string) => {
      if (!primaryId) return;
      const template = SCRIPT_TEMPLATES.find((t) => t.id === templateId);
      if (!template) return;
      applyScriptTemplate(primaryId, templateId, template.source);
      dropDraft(primaryId);
    },
    [primaryId, applyScriptTemplate, dropDraft]
  );

  // Monaco editor mount handler — register forge.* type definitions
  const handleEditorDidMount = useCallback((_editor: unknown, monaco: unknown) => {
    if (monacoSetup.current) return;
    monacoSetup.current = true;

    const m = monaco as {
      languages: {
        typescript: {
          typescriptDefaults: {
            addExtraLib: (content: string, filePath: string) => void;
            setCompilerOptions: (options: Record<string, unknown>) => void;
            setDiagnosticsOptions: (options: Record<string, unknown>) => void;
          };
          ScriptTarget: { ES2020: number };
          ModuleResolutionKind: { NodeJs: number };
          ModuleKind: { CommonJS: number };
        };
      };
    };

    // Register forge.* type definitions for autocomplete
    m.languages.typescript.typescriptDefaults.addExtraLib(
      FORGE_TYPE_DEFINITIONS,
      'ts:filename/forge.d.ts'
    );

    // Configure TypeScript compiler for script editing
    m.languages.typescript.typescriptDefaults.setCompilerOptions({
      target: m.languages.typescript.ScriptTarget.ES2020,
      allowNonTsExtensions: true,
      moduleResolution: m.languages.typescript.ModuleResolutionKind.NodeJs,
      module: m.languages.typescript.ModuleKind.CommonJS,
      noEmit: true,
      allowJs: true,
    });

    // Enable full diagnostics
    m.languages.typescript.typescriptDefaults.setDiagnosticsOptions({
      noSemanticValidation: false,
      noSyntaxValidation: false,
    });
  }, []);

  // Monaco editor options
  const editorOptions = useMemo(() => ({
    minimap: { enabled: false },
    fontSize: 12,
    lineNumbers: 'on' as const,
    scrollBeyondLastLine: false,
    automaticLayout: true,
    tabSize: 2,
    wordWrap: 'on' as const,
    renderLineHighlight: 'all' as const,
    quickSuggestions: true,
    suggestOnTriggerCharacters: true,
    folding: true,
    bracketPairColorization: { enabled: true },
    padding: { top: 8 },
    overviewRulerLanes: 0,
    hideCursorInOverviewRuler: true,
    scrollbar: { verticalScrollbarSize: 8, horizontalScrollbarSize: 8 },
  }), []);

  const hasScript = primaryId ? !!allScripts[primaryId] || !!primaryScript : false;

  // No entity selected
  if (!primaryId) {
    return (
      <div className="flex h-full flex-col items-center justify-center bg-zinc-900 p-4">
        <FileCode size={32} className="mb-2 text-zinc-400" />
        <p className="text-xs text-zinc-400">Select an entity to edit its script</p>
        <p className="mt-2 text-[10px] text-zinc-400">
          Or open the Script Explorer to manage standalone scripts
        </p>
        <div className="mt-4 w-full max-w-xs rounded border border-zinc-800 bg-zinc-800/50 px-3 py-2">
          <p className="mb-1.5 text-[10px] font-medium text-zinc-400">
            <span className="rounded bg-blue-900/40 px-1 py-0.5 text-blue-400">TypeScript</span>
            {' '}forge.* API
          </p>
          <div className="space-y-0.5 text-[10px] text-zinc-400">
            <p><span className="text-zinc-400">forge.transform</span> — position, rotation, scale</p>
            <p><span className="text-zinc-400">forge.input</span> — keyboard, mouse, gamepad</p>
            <p><span className="text-zinc-400">forge.physics</span> — forces, collisions, raycast</p>
            <p><span className="text-zinc-400">forge.audio</span> — play, stop, spatial audio</p>
            <p><span className="text-zinc-400">forge.scene</span> — spawn, destroy, find</p>
            <p><span className="text-zinc-400">forge.ui</span> — HUD text, bars, widgets</p>
          </div>
        </div>
      </div>
    );
  }

  // Entity selected but no script
  if (!hasScript) {
    return (
      <div className="flex h-full flex-col bg-zinc-900 p-4">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-zinc-300">Script</h2>
          <span className="text-xs text-zinc-400">{primaryName}</span>
        </div>
        <div className="flex flex-1 flex-col items-center justify-center gap-4">
          <EmptyState
            icon={FileCode}
            title="No scripts"
            description="Add a script to this entity to start coding game logic"
            action={{ label: 'Add Script', onClick: handleAddScript }}
          />
          <div className="w-full">
            <p className="mb-1.5 text-center text-[10px] uppercase tracking-wider text-zinc-400">
              Or start from a template
            </p>
            <div className="grid grid-cols-2 gap-1">
              {SCRIPT_TEMPLATES.map((t) => (
                <button
                  key={t.id}
                  onClick={() => handleApplyTemplate(t.id)}
                  className="rounded border border-zinc-700 bg-zinc-800 px-2 py-1.5 text-left hover:border-zinc-600 hover:bg-zinc-700"
                >
                  <div className="text-xs text-zinc-300">{t.name}</div>
                  <div className="mt-0.5 text-[10px] text-zinc-400 line-clamp-2">{t.description}</div>
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Entity has script — show Monaco editor
  const filteredLogs = scriptLogs.filter((l) => l.entityId === primaryId || l.entityId === '*');

  return (
    <div className="flex h-full flex-col bg-zinc-900">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-zinc-800 px-3 py-1.5">
        <div className="flex items-center gap-2">
          <h2 className="text-xs font-semibold text-zinc-300">{primaryName}</h2>
          {isDirty && <span className="text-[10px] text-amber-400">unsaved</span>}
        </div>
        <div className="flex items-center gap-1">
          {/* Template dropdown */}
          <select
            aria-label="Apply script template"
            className="rounded bg-zinc-800 px-1 py-0.5 text-[10px] text-zinc-400 outline-none"
            value=""
            onChange={(e) => {
              if (e.target.value) handleApplyTemplate(e.target.value);
            }}
          >
            <option value="">Template...</option>
            {SCRIPT_TEMPLATES.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>

          {/* Enable toggle */}
          <label className="flex items-center gap-1 text-[10px] text-zinc-400">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => {
                if (primaryId) {
                  setScript(primaryId, source, e.target.checked);
                  dropDraft(primaryId);
                }
              }}
              className="h-3 w-3"
            />
            On
          </label>

          {/* Save */}
          <button
            onClick={handleSave}
            disabled={!isDirty}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-700 hover:text-zinc-300 disabled:opacity-30"
            title="Save (Ctrl+S)"
          >
            <Save size={14} />
          </button>

          {/* Remove */}
          <button
            onClick={handleRemoveScript}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-700 hover:text-red-400"
            title="Remove script"
          >
            <Trash2 size={14} />
          </button>
        </div>
      </div>

      {/* View mode tabs */}
      <div className="flex items-center gap-1 border-b border-zinc-800 px-2 py-1">
        <button
          onClick={() => setViewMode('code')}
          className={`rounded px-2 py-0.5 text-xs ${viewMode === 'code' ? 'bg-zinc-700 text-zinc-200' : 'text-zinc-400 hover:text-zinc-300'}`}
        >
          Code
        </button>
        <button
          onClick={() => setViewMode('graph')}
          className={`rounded px-2 py-0.5 text-xs ${viewMode === 'graph' ? 'bg-zinc-700 text-zinc-200' : 'text-zinc-400 hover:text-zinc-300'}`}
        >
          Graph
        </button>
      </div>

      {/* Editor area */}
      <div className="flex-1 overflow-hidden">
        {viewMode === 'graph' ? (
          <VisualScriptEditor
            graph={graphData}
            onGraphChange={setGraphData}
            onCompile={() => {
              const result = compileGraph(graphData);
              if (result.success && primaryId) {
                setScript(primaryId, result.code, enabled);
                dropDraft(primaryId);
              }
              if (result.errors.length > 0) {
                result.errors.forEach((e) => console.warn('[VisualScript]', e.message));
              }
            }}
          />
        ) : (
          <MonacoEditor
          height="100%"
          defaultLanguage="typescript"
          value={source}
          onChange={(value) => {
            if (!primaryId) return;
            const code = value ?? '';
            if (code === storedSource) dropDraft(primaryId);
            else setDrafts((all) => new Map(all).set(primaryId, { source: code, base: storedSource }));
          }}
          onMount={handleEditorDidMount}
          theme="vs-dark"
          options={editorOptions}
        />
        )}
      </div>

      {/* Console */}
      {showConsole && (
        <div className="border-t border-zinc-800">
          <div className="flex items-center justify-between px-2 py-0.5">
            <span className="text-[10px] font-medium uppercase tracking-wider text-zinc-400">
              Console
            </span>
            <div className="flex items-center gap-1">
              <button
                onClick={clearScriptLogs}
                className="text-[10px] text-zinc-400 hover:text-zinc-400"
              >
                Clear
              </button>
              <button
                onClick={() => setShowConsole(false)}
                className="text-[10px] text-zinc-400 hover:text-zinc-400"
              >
                Hide
              </button>
            </div>
          </div>
          <div
            ref={consoleRef}
            className="max-h-24 overflow-y-auto px-2 pb-1"
          >
            {filteredLogs.length === 0 ? (
              <p className="text-[10px] italic text-zinc-700">No output yet</p>
            ) : (
              filteredLogs.map((log, i) => (
                <div
                  key={i}
                  className={`text-[10px] font-mono ${
                    log.level === 'error'
                      ? 'text-red-400'
                      : log.level === 'warn'
                        ? 'text-amber-400'
                        : 'text-zinc-400'
                  }`}
                >
                  {log.message}
                </div>
              ))
            )}
          </div>
        </div>
      )}
      {!showConsole && (
        <button
          onClick={() => setShowConsole(true)}
          className="border-t border-zinc-800 px-2 py-0.5 text-left text-[10px] text-zinc-400 hover:text-zinc-400"
        >
          Show Console ({filteredLogs.length})
        </button>
      )}
    </div>
  );
}
