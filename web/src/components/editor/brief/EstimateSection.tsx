'use client';

/** What building the brief is likely to cost, as it is now (idea.FR-1.OP-03, #10184). Worked out here, without a request. */
import { useEffect, useMemo, useState } from 'react';
import type { GameBrief } from '@/lib/game-creation/briefSchema';
import { estimateBrief } from '@/lib/game-creation/estimateBrief';
import { useUserStore } from '@/stores/userStore';
import { EstimateAssumptions } from '../TokenCostBar';

/** Long enough that typing and ticking do not make a plan each time. */
const DELAY_MS = 300;

export function EstimateSection({ brief }: { brief: GameBrief }) {
  const tier = useUserStore((s) => s.tier);
  const balance = useUserStore((s) => s.tokenBalance?.total);
  const [settled, setSettled] = useState(brief);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(brief), DELAY_MS);
    return () => clearTimeout(timer);
  }, [brief]);
  const estimate = useMemo(() => estimateBrief(settled, tier, balance ?? 0), [settled, tier, balance]);

  if (!estimate.available) {
    const count = estimate.issues.length;
    return <p className="text-xs text-[var(--sf-text-secondary)]">Fix {count} {count === 1 ? 'issue' : 'issues'} to estimate the cost.</p>;
  }
  return (
    <div className="text-xs text-[var(--sf-text-secondary)]">
      <p>
        Likely cost to build: <span className="text-[var(--sf-text)]">{estimate.totalEstimated} tokens</span>, between {estimate.totalVarianceLow} and {estimate.totalVarianceHigh}.
        {/* Nothing is known of the balance before the profile is there. */}
        {balance !== undefined && !estimate.sufficientBalance && ' This may be more than you have.'}
      </p>
      {estimate.lines && <EstimateAssumptions lines={estimate.lines} />}
    </div>
  );
}
