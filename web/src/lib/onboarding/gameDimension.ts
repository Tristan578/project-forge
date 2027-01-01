import { looksLikeCameraName } from '@/lib/game-creation/cameraResolution';
import { FRESH_ENGINE_PROJECT_TYPE, type SceneProjectType } from '@/lib/scenes/sceneProjectType';

const SAYS_3D = /\b(?:3-?d|three[- ]dimensional|first[- ]person|third[- ]person)\b/i;
const SAYS_2D = /\b(?:2-?d|two[- ]dimensional)\b/i;
/** Kinds of games that people mostly picture as flat. "A 3D platformer" says otherwise, and that counts more. */
const MEANS_2D = /\b(?:platformers?|side[- ]?scroll(?:er|ers|ing)|top[- ]?down)\b/i;

/** What a description says outright. When it names both, `dimension` is the first. */
function statedDimension(text: string): { dimension: SceneProjectType; both: boolean } | null {
  const flat = text.search(SAYS_2D);
  const deep = text.search(SAYS_3D);
  if (flat < 0 && deep < 0) return null;
  return { dimension: deep < 0 || (flat >= 0 && flat < deep) ? '2d' : '3d', both: flat >= 0 && deep >= 0 };
}

/**
 * Whether a description sounds like a flat game or one with depth. What it says outright counts
 * most, and of two the first: "a 3D game with 2D sprites" is a 3D game.
 * @param otherwise For a description that gives no hint.
 */
export function dimensionFromDescription(text: string, otherwise: SceneProjectType = FRESH_ENGINE_PROJECT_TYPE): SceneProjectType {
  return statedDimension(text)?.dimension ?? (MEANS_2D.test(text) ? '2d' : otherwise);
}

/** The project that is open, as far as a new game in it is concerned. */
export interface OpenProject {
  projectType: SceneProjectType;
  sceneGraph: { nodes: Record<string, { name: string }> };
}

/** The engine's own camera is in every scene. */
const hasObjects = ({ sceneGraph }: OpenProject) => Object.values(sceneGraph.nodes).some(({ name }) => !looksLikeCameraName(name));

/**
 * For a request in the chat, where the choice is not on screen. A hint does not turn a project
 * around that has objects. A request that names both, such as "turn my 2D game into 3D", is not
 * clear enough, so it keeps the project's kind, and the answer says which one that is.
 */
export function dimensionForChat(text: string, project: OpenProject): SceneProjectType {
  const stated = statedDimension(text);
  if (stated) return stated.both ? project.projectType : stated.dimension;
  return hasObjects(project) ? project.projectType : dimensionFromDescription(text, project.projectType);
}

/** What a new game of another kind changes in the open project, before it does. `null` when there is nothing to say. */
export function describeNewGameIn(project: OpenProject, projectType: SceneProjectType): string | null {
  if (!hasObjects(project) || project.projectType === projectType) return null;
  const [from, to] = [project.projectType, projectType].map((type) => type.toUpperCase());
  return `The scene that is open now is ${from}. The ${to} game gets a scene of its own in this project, and the open one stays ${from}.`;
}
