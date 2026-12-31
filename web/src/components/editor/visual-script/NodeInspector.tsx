'use client';

import { useCallback } from 'react';
import { NODE_DEFINITION_MAP } from '@/lib/scripting/nodeDefinitions';
import type { VisualScriptNode } from '@/lib/scripting/visualScriptTypes';
import { useEditorStore } from '@/stores/editorStore';

interface NodeInspectorProps {
  node: VisualScriptNode | null;
  onNodeDataChange: (nodeId: string, data: Record<string, unknown>) => void;
  /** Inputs that get their value from another block. */
  connected?: string[];
}

/** An input that takes anything: a number that is typed is a number, and not a text. */
const parseAny = (text: string) => (text.trim() !== '' && Number.isFinite(Number(text)) ? Number(text) : text);

const toVec3 = (value: unknown): number[] => (Array.isArray(value) && value.length === 3 ? value.map(Number) : [0, 0, 0]);

const FIELD = 'min-w-0 flex-1 rounded border border-[var(--sf-border)] bg-[var(--sf-bg-elevated)] px-1 py-0.5 text-[10px] text-[var(--sf-text)] focus:border-[var(--sf-accent)] focus:outline-none';

export function NodeInspector({ node, onNodeDataChange, connected = [] }: NodeInspectorProps) {
  const objects = useEditorStore((s) => s.sceneGraph.nodes);
  const handleChange = useCallback((key: string, value: unknown) => {
    if (!node) return;
    onNodeDataChange(node.id, { ...node.data, [key]: value });
  }, [node, onNodeDataChange]);

  if (!node) {
    return (
      <div className="p-3 text-center text-xs text-zinc-400">
        Select a node to edit its properties
      </div>
    );
  }

  const def = NODE_DEFINITION_MAP[node.type];
  if (!def) return null;

  // Filter editable inputs (those with defaultValue or that accept user input)
  const editableInputs = def.inputs.filter(p => p.type !== 'exec' && !connected.includes(p.id));

  return (
    <div className="space-y-3 p-3">
      <div>
        <div className="text-xs font-semibold text-zinc-300" style={{ color: def.color }}>
          {def.label}
        </div>
        <p className="mt-0.5 text-[10px] text-zinc-400">{def.description}</p>
      </div>

      {editableInputs.length === 0 ? (
        <p className="text-[10px] text-zinc-400">No editable properties</p>
      ) : (
        <div className="space-y-2">
          {editableInputs.map(port => {
            const value = node.data[port.id] ?? port.defaultValue ?? '';

            return (
              // The fields keep what is typed, so another block needs other fields.
              <div key={`${node.id}/${port.id}`} className="flex items-center gap-2">
                <label className="w-16 shrink-0 text-[10px] text-zinc-400">{port.name}</label>
                {port.type === 'bool' ? (
                  <input
                    aria-label={port.name}
                    type="checkbox"
                    checked={Boolean(value)}
                    onChange={(e) => handleChange(port.id, e.target.checked)}
                    className="h-3 w-3 rounded border-zinc-600 bg-zinc-800"
                  />
                ) : port.type === 'float' || port.type === 'int' ? (
                  <input
                    aria-label={port.name}
                    type="number"
                    defaultValue={Number(value) || 0}
                    step={port.type === 'float' ? 'any' : 1}
                    onChange={(e) => handleChange(port.id, parseFloat(e.target.value) || 0)}
                    className="flex-1 rounded border border-zinc-700 bg-zinc-800 px-2 py-0.5 text-[10px] text-zinc-300 focus:border-blue-500 focus:outline-none"
                  />
                ) : port.type === 'vec3' ? (
                  toVec3(value).map((part, axis, vector) => (
                    <input
                      key={axis}
                      aria-label={`${port.name} ${'XYZ'[axis]}`}
                      type="number"
                      defaultValue={part}
                      step="any"
                      onChange={(e) => handleChange(port.id, vector.map((old, i) => (i === axis ? parseFloat(e.target.value) || 0 : old)))}
                      className={FIELD}
                    />
                  ))
                ) : port.type === 'entity' ? (
                  <select
                    aria-label={port.name}
                    value={String(value)}
                    onChange={(e) => handleChange(port.id, e.target.value || undefined)}
                    className={FIELD}
                  >
                    <option value="">This object</option>
                    {value !== '' && !objects[String(value)] && <option value={String(value)}>{String(value)}</option>}
                    {Object.values(objects).map((object) => (
                      <option key={object.entityId} value={object.entityId}>{object.name}</option>
                    ))}
                  </select>
                ) : (
                  <input
                    aria-label={port.name}
                    type="text"
                    defaultValue={String(value)}
                    onChange={(e) => handleChange(port.id, port.type === 'any' ? parseAny(e.target.value) : e.target.value)}
                    className="flex-1 rounded border border-zinc-700 bg-zinc-800 px-2 py-0.5 text-[10px] text-zinc-300 focus:border-blue-500 focus:outline-none"
                  />
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
