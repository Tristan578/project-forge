'use client';

/**
 * 2D or 3D, for a scene that is still empty (#10671).
 *
 * The two views draw different things: a 2D view shows no cubes, and a 3D one no
 * sprites. With objects in the scene, a change would make all of them disappear, so
 * the choice is shown and cannot be made. The assistant has `set_project_type`.
 */

import { useId } from 'react';
import { Radio } from '@spawnforge/ui';
import { useEditorStore } from '@/stores/editorStore';

const SCENE_TYPES = [
  { type: '2d', label: '2D', description: 'Flat pictures, seen from the side or from above.' },
  { type: '3d', label: '3D', description: 'Objects with depth, seen through a camera in the world.' },
] as const;

/** The camera of the editor, and what a new 3D scene starts with (`starterScene.ts`). */
const STARTING_OBJECTS: ReadonlySet<string> = new Set(['Main Camera', 'Sun', 'Ground']);

/** `kept`: the scene has work in it. `starting`: only what a new scene brings. `empty`: nothing. */
type Contents = 'kept' | 'starting' | 'empty' | 'loading';

/**
 * Scene-level choice between the 2D and the 3D view.
 * @returns The picker section for the Scene Settings panel.
 */
export function SceneTypeSection() {
  const projectType = useEditorStore((s) => s.projectType);
  const setProjectType = useEditorStore((s) => s.setProjectType);
  const setSceneModified = useEditorStore((s) => s.setSceneModified);
  const newScene = useEditorStore((s) => s.newScene);
  const editing = useEditorStore((s) => s.engineMode === 'edit' && s.sceneLoadError === null);
  const contents = useEditorStore((s): Contents => {
    // Even an empty scene has the editor's own camera, which cannot be deleted.
    const nodes = Object.values(s.sceneGraph.nodes);
    if (nodes.length === 0) return 'loading';
    if (nodes.length === 1) return 'empty';
    // A step to undo means that somebody has worked here, perhaps on the ground.
    return nodes.every(({ name }) => STARTING_OBJECTS.has(name)) && !s.canUndo ? 'starting' : 'kept';
  });
  const open = editing && (contents === 'empty' || contents === 'starting');
  const choose = (type: '2d' | '3d') => {
    // A 2D view does not show them, and nobody has made anything of them yet.
    if (contents === 'starting' && !newScene()) return;
    setProjectType(type);
    setSceneModified(true);
  };
  // Scoped ids: the panel can be mounted more than once in a dock layout.
  const idBase = useId();
  const headingId = `${idBase}-heading`;
  const hintId = `${idBase}-hint`;

  return (
    <div className="mb-4">
      <h3 id={headingId} className="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--sf-text-secondary)]">
        2D or 3D
      </h3>
      <div role="radiogroup" aria-labelledby={headingId} aria-describedby={open ? undefined : hintId} className="space-y-1">
        {SCENE_TYPES.map(({ type, label, description }) => (
          <Radio
            key={type}
            id={`${idBase}-${type}`}
            label={label}
            description={description}
            name={`${idBase}-scene-type`}
            value={type}
            checked={projectType === type}
            disabled={!open}
            onChange={() => choose(type)}
          />
        ))}
      </div>
      {!open && (
        <p id={hintId} className="mt-1 text-[10px] text-[var(--sf-text-secondary)]">
          {editing ? 'Only an empty scene can change. Make a new scene to choose again.' : 'Stop the game to choose.'}
        </p>
      )}
    </div>
  );
}
