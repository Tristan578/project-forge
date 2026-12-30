/**
 * What a brief may cost and how big it may get (idea.FR-1.OP-03, #10185). Apart from
 * `validateBrief`, because the estimate starts with that one.
 */
import { TIER_DISPLAY_NAMES } from '@/lib/billing/tierPlans';
import { useUserStore } from '@/stores/userStore';
import { validateBrief, type BriefIssuePath, type GameBrief } from './briefSchema';
import type { BriefEditIssue } from './briefOps';
import { estimateBrief, type BriefEstimate } from './estimateBrief';
import { ASSET_TIER_CAPS, inBuildOrder } from './planBuilder';
import type { UserTier } from './types';

const RAISE = 'Raise the limit or make the game smaller.';

/**
 * Every limit that the brief is over, and the assets that a build would leave out.
 * @param estimate `null` when no estimate is needed: without a token ceiling.
 * @param tier `null` while it is not known, and then nothing is said about it.
 */
export function checkBriefBudgets(brief: GameBrief, estimate: BriefEstimate | null, tier: UserTier | null): BriefEditIssue[] {
  const { budgets = {}, systems, scenes, assetManifest } = brief;
  const issues: BriefEditIssue[] = [];
  const add = (code: 'BUDGET_EXCEEDED' | 'TIER_ASSET_CAP', path: BriefIssuePath, message: string) =>
    issues.push({ path, code, message, severity: 'error' });

  if (budgets.tokenCeiling !== undefined && estimate?.available && estimate.totalVarianceHigh > budgets.tokenCeiling) {
    add('BUDGET_EXCEEDED', ['budgets', 'tokenCeiling'],
      `This may cost ${estimate.totalVarianceLow} to ${estimate.totalVarianceHigh} tokens, and the limit is ${budgets.tokenCeiling}. ${RAISE}`);
  }
  const counts = [
    ['maxSystems', 'systems', systems.length],
    ['maxScenes', 'scenes', scenes.length],
    ['maxEntities', 'entities', scenes.reduce((sum, { entities }) => sum + entities.length, 0)],
    ['maxAssets', 'assets', assetManifest.length],
  ] as const;
  for (const [limit, noun, count] of counts) {
    const most = budgets[limit];
    if (most !== undefined && count > most) add('BUDGET_EXCEEDED', ['budgets', limit], `The number of ${noun} is ${count}, and the limit is ${most}. ${RAISE}`);
  }

  const leftOut = tier === null ? [] : inBuildOrder(assetManifest).slice(ASSET_TIER_CAPS[tier]);
  if (tier !== null && leftOut.length > 0) {
    add('TIER_ASSET_CAP', ['assetManifest', assetManifest.indexOf(leftOut[0]!)],
      `The ${TIER_DISPLAY_NAMES[tier]} plan builds ${ASSET_TIER_CAPS[tier]} assets at most. These would be left out: ${leftOut.map(({ description }) => `"${description}"`).join(', ')}. Remove ${leftOut.length} or take a bigger plan.`);
  }
  return issues;
}

/** The plan of the account, or `null` until it is known. */
export function knownTier(): UserTier | null {
  const { tier, profileLoaded } = useUserStore.getState();
  return profileLoaded ? tier : null;
}

/** All problems of a brief, for the account that is signed in. */
export function briefIssues(brief: GameBrief): BriefEditIssue[] {
  const estimate = brief.budgets?.tokenCeiling === undefined ? null : estimateBrief(brief, knownTier() ?? 'starter', 0);
  return [...validateBrief(brief).issues, ...checkBriefBudgets(brief, estimate, knownTier())];
}
