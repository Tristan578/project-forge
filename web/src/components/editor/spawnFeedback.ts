import { addObject } from '@/lib/gameParts/gamePartActions';
import { showError } from '@/lib/toast';
import type { EntityType } from './AddEntityMenu';

/**
 * Add an object from a toolbar and say so when it did not happen. The menu is there before
 * the engine has loaded, and a click that does nothing looks like a broken menu.
 */
export async function addObjectWithFeedback(type: EntityType): Promise<void> {
  const result = await addObject(type);
  if (!result.ok) showError(result.error);
}
