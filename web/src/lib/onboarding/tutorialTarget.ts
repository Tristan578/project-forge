import type { TutorialStep } from '@/data/tutorials';

/**
 * The element that a step points at: the first of its targets that is there and not in a closed
 * section or a closed drawer.
 */
export function findTutorialTarget(target: TutorialStep['target']): HTMLElement | null {
  for (const selector of target === undefined ? [] : [target].flat()) {
    for (const element of document.querySelectorAll<HTMLElement>(selector)) {
      if (!element.closest('[hidden], [inert]')) return element;
    }
  }
  return null;
}
