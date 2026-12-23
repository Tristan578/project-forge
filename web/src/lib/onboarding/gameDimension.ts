import { FRESH_ENGINE_PROJECT_TYPE, type SceneProjectType } from '@/lib/scenes/sceneProjectType';

const SAYS_3D = /\b(?:3-?d|three[- ]dimensional|first[- ]person|third[- ]person)\b/i;
const SAYS_2D = /\b(?:2-?d|two[- ]dimensional)\b/i;
/** Kinds of games that are mostly flat. */
const MEANS_2D = /\b(?:platformers?|side[- ]?scroll(?:er|ers|ing)|top[- ]?down)\b/i;

/** Whether a description sounds like a flat game or one with depth. What it says outright counts most. */
export function dimensionFromDescription(text: string): SceneProjectType {
  if (SAYS_2D.test(text)) return '2d';
  if (SAYS_3D.test(text)) return '3d';
  return MEANS_2D.test(text) ? '2d' : FRESH_ENGINE_PROJECT_TYPE;
}
