/** A name for a project that nobody has named yet. */
export const DEFAULT_PROJECT_NAME = 'My Game';

const MAX_WORDS = 6;
const MAX_LENGTH = 40;

/** "I want to make a game where ..." says nothing about the game. */
const LEAD_IN = /^(?:please\s+)?(?:(?:i\s+want(?:\s+to\s+(?:make|build|create))?|i(?:'|\u2019)d\s+like(?:\s+to\s+(?:make|build|create))?|make|build|create)(?:\s+me)?\s+)?(?:(?:a|an|the|my)\s+)?(?:game\s+(?:where|in\s+which|about|with)\s+)?(?:(?:a|an|the|my)\s+)?/i;

/** A name does not end on one of these. */
const DANGLING = new Set(['a', 'an', 'the', 'and', 'or', 'with', 'where', 'in', 'on', 'of', 'to', 'for', 'from', 'by', 'at', 'who', 'that', 'which', 'is', 'you', 'your']);

/** The first words of a description, as a project name. */
export function nameFromDescription(text: string): string {
  const sentence = text.trim().split(/[.!?;:,\n]/, 1)[0].trim();
  const subject = sentence.replace(LEAD_IN, '').split(/\s+(?:where|who|that|which)\s+/i, 1)[0];
  const words = subject.split(/\s+/).filter(Boolean).slice(0, MAX_WORDS);
  while (words.length > 1 && DANGLING.has(words[words.length - 1].toLowerCase())) words.pop();
  while (words.length > 1 && Array.from(words.join(' ')).length > MAX_LENGTH) words.pop();
  // By character, so that no emoji is cut in half.
  const [first, ...rest] = Array.from(words.join(' ')).slice(0, MAX_LENGTH);
  return first ? first.toUpperCase() + rest.join('') : DEFAULT_PROJECT_NAME;
}
