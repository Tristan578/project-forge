import type { ComponentPropsWithoutRef } from 'react';

/**
 * The ways out of a page of `/play`, which load the next page in full.
 *
 * A browser keeps the Content-Security-Policy of the document it loaded, and the one of
 * `/play` is stricter than the editor's: after a navigation inside the app the editor could
 * not store files or run its engine's scripts. So nothing under `/play` may use `next/link`
 * or the router; `LeavePlay.test.tsx` checks that.
 */
export function leavePlay(href: string): void {
  window.location.assign(href);
}

/** A link to a page outside `/play`. */
export function LeavePlayLink({ href, children, ...rest }: ComponentPropsWithoutRef<'a'> & { href: string }) {
  return <a href={href} {...rest}>{children}</a>;
}
