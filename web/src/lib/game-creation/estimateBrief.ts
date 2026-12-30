/**
 * What building a brief is likely to cost, before anything is spent (idea.FR-1.OP-03, #10184).
 * It makes the plan that a build would make, so its numbers are the plan's.
 */
import { validateBrief, type BriefIssue } from './briefSchema';
import { buildPlan } from './planBuilder';
import type { TokenEstimate, UserTier } from './types';

export type BriefEstimate = ({ available: true } & TokenEstimate) | { available: false; issues: BriefIssue[] };

export function estimateBrief(input: unknown, tier: UserTier, balance: number): BriefEstimate {
  const { brief, issues } = validateBrief(input);
  // Before the plan: `buildPlan` throws on systems that need each other in a circle.
  const errors = issues.filter(({ severity }) => severity === 'error');
  if (!brief || errors.length > 0) return { available: false, issues: errors };
  return { available: true, ...buildPlan(brief, 'estimate', tier, balance).tokenEstimate };
}
