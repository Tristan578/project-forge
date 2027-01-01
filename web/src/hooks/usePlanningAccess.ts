import { useEffect } from 'react';
import { GAME_PLAN_TOKEN_COST } from '@/lib/tokens/pricing';
import { useUserStore } from '@/stores/userStore';

export interface PlanningAccess {
  /**
   * Whether the account may have a game planned from a description. `unknown` until the profile
   * is there, and when it could not be loaded: the server decides then, as it always does.
   */
  access: 'yes' | 'no' | 'unknown';
  /** Tokens the account can spend, or `null` while that is not known. */
  balance: number | null;
  /** Planning must fail: the tokens are not enough, and the account cannot have a key of its own. */
  isTooShort: boolean;
  /** On a paid plan people can use an AI key of their own, and then planning costs no tokens. */
  canHaveOwnKey: boolean;
}

/** Read it from the store, where the profile has been loaded or not. */
export function usePlanningAccess(): PlanningAccess {
  // `profileLoaded` is also set when loading failed. Only a loaded profile has a date.
  const known = useUserStore((s) => s.profileLoaded && s.createdAt !== null);
  const allowed = useUserStore((s) => s.canUseAI());
  const balance = useUserStore((s) => s.spendableTokens);
  const isFree = useUserStore((s) => s.tier === 'starter');
  if (!known) return { access: 'unknown', balance: null, isTooShort: false, canHaveOwnKey: false };
  return { access: allowed ? 'yes' : 'no', balance, isTooShort: isFree && balance < GAME_PLAN_TOKEN_COST, canHaveOwnKey: !isFree };
}

/** Load the profile while `active`, and again when the person comes back from buying tokens in another tab. */
export function useFreshProfile(active: boolean): void {
  const fetchProfile = useUserStore((s) => s.fetchProfile);
  useEffect(() => {
    if (!active) return undefined;
    const refresh = () => { void fetchProfile(); };
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [active, fetchProfile]);
}
