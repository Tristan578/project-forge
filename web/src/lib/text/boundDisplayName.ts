/** The longest name shown in a message before it is cut. */
const MAX_DISPLAY_NAME = 60;

/**
 * A name that a person gave, for a message: cut to 60 characters with an ellipsis, so that
 * a long one cannot swamp a toast. The one bound for all messages that hold such a name.
 */
export function boundDisplayName(name: string): string {
  const chars = [...name];
  return chars.length > MAX_DISPLAY_NAME ? `${chars.slice(0, MAX_DISPLAY_NAME).join('')}…` : name;
}
