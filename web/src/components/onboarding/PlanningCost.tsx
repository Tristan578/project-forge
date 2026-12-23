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
 * without enough tokens (#10149). A small balance is a warning and no block: with an AI key of
 * their own people pay no tokens, and the browser does not know whether they have one.
 */
export function PlanningCost({ id }: { id: string }) {
  const { access, balance, canHaveOwnKey } = usePlanningAccess();
  const price = `Planning your game costs ${GAME_PLAN_TOKEN_COST} tokens`;

  if (access === 'no') {
    return (
      <InlineAlert id={id} variant="warning">
        {price}, and you have none left. <NewTabLink href="/pricing">See the plans</NewTabLink> to go on
        with your idea. Templates and the editor itself are free to use.
      </InlineAlert>
    );
  }
  if (balance !== null && balance < GAME_PLAN_TOKEN_COST) {
    return (
      <InlineAlert id={id} variant="warning">
        {price}, and you have {balance}. <NewTabLink href={canHaveOwnKey ? SETTINGS_TOKENS_HREF : '/pricing'}>
          {canHaveOwnKey ? 'Buy tokens' : 'See the plans'}
        </NewTabLink>
        {canHaveOwnKey ? ' first, unless you have added an AI key of your own.' : ' to get more.'}
      </InlineAlert>
    );
  }
  return (
    <p id={id} className="text-xs text-[var(--sf-text-secondary)]">
      {price}{balance === null ? '.' : `. You have ${balance}.`} You then see the plan and what building it
      costs. Nothing is built until you agree.
    </p>
  );
}
