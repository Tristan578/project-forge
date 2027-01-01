'use client';

import { InlineAlert } from '@spawnforge/ui';
import { usePlanningAccess } from '@/hooks/usePlanningAccess';
import { SETTINGS_TOKENS_HREF } from '@/lib/navigation/settingsRoutes';
import { GAME_PLAN_TOKEN_COST } from '@/lib/tokens/pricing';

const LINK = 'underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-[var(--sf-accent)]';

/** In a new tab, so that what the person has typed stays here. */
function NewTabLink({ href, children }: { href: string; children: string }) {
  return (
    <a href={href} target="_blank" rel="noopener" className={LINK}>
      {children}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

/**
 * What it costs to have a game planned from a description, before it is planned, and what to do
 * without enough tokens (#10149).
 *
 * People on a paid plan can add an Anthropic key of their own, and then planning takes no tokens.
 * The browser does not know whether they have, so every text for them says both, and a small
 * balance is no warning: for some of them nothing is wrong.
 */
export function PlanningCost({ id }: { id: string }) {
  const { access, balance, canHaveOwnKey } = usePlanningAccess();
  const what = 'Work that AI does for you is paid with tokens.';
  const price = `Planning your game costs ${GAME_PLAN_TOKEN_COST}`;
  const afterwards = 'You then see the plan and what building it costs. Nothing is built until you agree.';

  if (access === 'no') {
    return (
      <InlineAlert id={id} variant="warning">
        {what} {price}, and you have none left. <NewTabLink href="/pricing">See the plans</NewTabLink> to go on
        with your idea. Templates and the editor itself are free to use.
      </InlineAlert>
    );
  }
  const isShort = balance !== null && balance < GAME_PLAN_TOKEN_COST;
  if (isShort && canHaveOwnKey) {
    return (
      <InlineAlert id={id} variant="info">
        {what} {price}, and you have {balance}. If you have added your own Anthropic key, planning takes none
        of them, and you can go on. If not, <NewTabLink href={SETTINGS_TOKENS_HREF}>buy tokens</NewTabLink> first.
      </InlineAlert>
    );
  }
  if (isShort) {
    return (
      <InlineAlert id={id} variant="warning">
        {what} {price}, and you have {balance}. <NewTabLink href="/pricing">See the plans</NewTabLink> to get more.
      </InlineAlert>
    );
  }
  return (
    <p id={id} className="text-xs text-[var(--sf-text-secondary)]">
      {what} {price}{canHaveOwnKey && ', or none with your own Anthropic key'}
      {balance === null ? '.' : `. You have ${balance}.`} {afterwards}
    </p>
  );
}
