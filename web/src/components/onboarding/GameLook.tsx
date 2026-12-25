import { useId, type ReactNode } from 'react';
import type { SceneProjectType } from '@/lib/scenes/sceneProjectType';
import { Choice } from './Choice';

/** How a game looks. The pictures are a level from the side, and a block with depth. */
const LOOKS: ReadonlyArray<{ projectType: SceneProjectType; label: string; description: string; picture: ReactNode }> = [
  {
    projectType: '2d',
    label: 'Flat (2D)',
    description: 'Seen from the side or from above, like a drawing.',
    picture: <path d="M3 28h34M20 18h14M7 28v-8h6v8M24.5 11a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0" />,
  },
  {
    projectType: '3d',
    label: 'With depth (3D)',
    description: 'A world that you can move around in and see from all sides.',
    picture: <path d="M20 3l13 7v13l-13 7-13-7V10zM7 10l13 7 13-7M20 17v13" />,
  },
];

interface GameLookProps {
  value: SceneProjectType;
  disabled?: boolean;
  onChoose: (projectType: SceneProjectType) => void;
}

/** The choice between a flat game and one with depth, wherever a game is described. */
export function GameLook({ value, disabled = false, onChoose }: GameLookProps) {
  const id = useId();
  return (
    <fieldset className="pt-2">
      <legend className="mb-2 text-sm font-medium text-[var(--sf-text)]">How should it look?</legend>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {LOOKS.map(({ projectType, label, description, picture }) => (
          <Choice
            key={projectType}
            name={id}
            label={label}
            description={description}
            picture={picture}
            checked={value === projectType}
            disabled={disabled}
            onChoose={() => onChoose(projectType)}
            testId={`game-look-${projectType}`}
          />
        ))}
      </div>
    </fieldset>
  );
}
