import type { OrchestratorPlan } from '@/lib/game-creation/types';

/** The kind of game that a plan makes, for the last look before it is built. */
export function GameKind({ plan }: { plan: OrchestratorPlan }) {
  // `setPlan` is public, so a plan is data from outside (see `FALLBACK_PLAN_GATE` in `QuickStartDialog`).
  const kind = (plan.gdd as Partial<OrchestratorPlan['gdd']> | undefined)?.projectType;
  if (!kind) return null;
  return (
    <p className="mb-3 text-sm text-[var(--sf-text)]">
      This will be a {kind === '2d' ? 'flat (2D) game.' : 'game with depth (3D).'}
    </p>
  );
}
