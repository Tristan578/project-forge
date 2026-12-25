import { looksLikeCameraName } from '@/lib/game-creation/cameraResolution';
import { FRESH_ENGINE_PROJECT_TYPE, type SceneProjectType } from '@/lib/scenes/sceneProjectType';

const SAYS_3D = /\b(?:3-?d|three[- ]dimensional|first[- ]person|third[- ]person)\b/i;
const SAYS_2D = /\b(?:2-?d|two[- ]dimensional)\b/i;
/** Kinds of games that are mostly flat. */
const MEANS_2D = /\b(?:platformers?|side[- ]?scroll(?:er|ers|ing)|top[- ]?down)\b/i;

/** What a description says outright. */
function statedDimension(text: string): SceneProjectType | null {
  if (SAYS_2D.test(text)) return '2d';
  return SAYS_3D.test(text) ? '3d' : null;
}

/**
 * Whether a description sounds like a flat game or one with depth. What it says outright counts most.
 * @param otherwise For a description that gives no hint.
 */
export function dimensionFromDescription(text: string, otherwise: SceneProjectType = FRESH_ENGINE_PROJECT_TYPE): SceneProjectType {
  return statedDimension(text) ?? (MEANS_2D.test(text) ? '2d' : otherwise);
}

/** The project that is open, as far as a new game in it is concerned. */
export interface OpenProject {
  projectType: SceneProjectType;
  sceneGraph: { nodes: Record<string, { name: string }> };
  sceneModified: boolean;
  openSceneModified: boolean;
}

/** The engine's own camera is in every scene. */
const hasObjects = ({ sceneGraph }: OpenProject) => Object.values(sceneGraph.nodes).some(({ name }) => !looksLikeCameraName(name));

/** For a request in the chat, where the choice is not on screen: a hint does not turn a project around that has objects. */
export function dimensionForChat(text: string, project: OpenProject): SceneProjectType {
  return hasObjects(project) ? statedDimension(text) ?? project.projectType : dimensionFromDescription(text, project.projectType);
}

/**
 * What a new game changes in the open project, before it does. `null` when there is nothing to say.
 * The build makes a scene of its own, and leaves the open one as it was last saved.
 */
export function describeNewGameIn(project: OpenProject, projectType: SceneProjectType): string | null {
  if (!hasObjects(project)) return null;
  const parts: string[] = [];
  if (project.projectType !== projectType) {
    const [from, to] = [project.projectType, projectType].map((type) => type.toUpperCase());
    parts.push(`The scene that is open now is ${from}. The ${to} game gets a scene of its own in this project, and the open one stays ${from}.`);
  }
  if (project.sceneModified || project.openSceneModified) {
    parts.push('Save the project before you build the game, or your latest changes to the open scene are lost.');
  }
  return parts.length > 0 ? parts.join(' ') : null;
}
