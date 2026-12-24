/** The last part of a published game's address, which the author sees as its "Link" (#10651). Shared by the dialog and the routes. */

export const MIN_LINK_LENGTH = 3;
export const MAX_LINK_LENGTH = 50;

/** Words that could collide with routes of the platform. */
const RESERVED: ReadonlySet<string> = new Set([
  'admin', 'api', 'auth', 'webhook', 'webhooks',
  'play', 'dev', 'login', 'logout', 'signup', 'sign-up', 'sign-in',
  'settings', 'account', 'billing', 'dashboard', 'help', 'support',
  'status', 'health', 'internal', 'system', 'static', 'assets', 'public',
]);

export const isReservedLink = (link: string): boolean => RESERVED.has(link);

export const isValidLink = (link: string): boolean =>
  link.length >= MIN_LINK_LENGTH && link.length <= MAX_LINK_LENGTH && /^[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(link);

/**
 * The link that a tool call asks for, as the server reads it, or `null` when it would refuse it. The question
 * whether to publish, the call itself and the comparison with published games all use this one.
 */
export function requestedLink(slug: unknown): string | null {
  const link = typeof slug === 'string' ? slug.trim() : '';
  return isValidLink(link) && !isReservedLink(link) ? link : null;
}

/** What a link can be made of, while the author types one. */
export const cleanLink = (text: string): string => text.toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, MAX_LINK_LENGTH);

/** The link for a title: "Café Run!" becomes "cafe-run". */
export function linkFromTitle(title: string): string {
  const words = cleanLink(title.normalize('NFKD').replace(/\p{M}/gu, '')).replace(/-+/g, '-').replace(/^-|-$/g, '');
  if (words === '') return 'my-game';
  return words.length < MIN_LINK_LENGTH || isReservedLink(words) ? `${words}-game` : words;
}

/** The first link like this one that is not taken. */
export function freeLink(link: string, taken: ReadonlySet<string>): string {
  for (let n = 1; ; n += 1) {
    const end = n === 1 ? '' : `-${n}`;
    const free = link.slice(0, MAX_LINK_LENGTH - end.length).replace(/-$/, '') + end;
    if (!taken.has(free) && !isReservedLink(free)) return free;
  }
}
