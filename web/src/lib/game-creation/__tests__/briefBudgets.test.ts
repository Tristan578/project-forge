// @vitest-environment node
/** The limits of a brief (idea.FR-1.OP-03, #10185). */
import { describe, expect, it } from 'vitest';
import winFixture from '../__fixtures__/idea-score3-v1-win.json';
import { checkBriefBudgets } from '../briefBudgets';
import { validateBrief, type GameBrief } from '../briefSchema';
import { estimateBrief } from '../estimateBrief';
import { ASSET_TIER_CAPS, buildPlan } from '../planBuilder';

const entity = (name: string) => ({ name, role: 'decoration', systems: [], appearance: 'primitive:cube' });
const asset = (description: string, priority = 'nice-to-have') => ({ type: 'sound', description, styleDirective: '', priority, fallback: 'builtin:x' });
const make = (change: object) => validateBrief({ ...winFixture, ...change }).brief as GameBrief;
/** A yard with so many posts that one asset fits under 100 tokens, and a second one does not. */
const nearTheLimit = (assets: number) => ({
  scenes: [{ ...winFixture.scenes[0], entities: [...winFixture.scenes[0].entities, ...Array.from({ length: 29 }, (_, i) => entity(`Post ${i}`))] }],
  assetManifest: Array.from({ length: assets }, (_, i) => asset(`Asset ${i}`)),
});
const check = (brief: GameBrief, tier: 'starter' | 'pro' | null = 'pro') => checkBriefBudgets(brief, estimateBrief(brief, tier ?? 'pro', 0), tier);

describe('checkBriefBudgets', () => {
  it('compares the token ceiling with the high bound, and shows the range', () => {
    expect(check(make(nearTheLimit(1)))).toEqual([]);
    const over = make(nearTheLimit(2));
    const { totalVarianceLow, totalVarianceHigh, totalEstimated } = buildPlan(over, 'p', 'pro', 0).tokenEstimate;
    expect(totalVarianceHigh).toBeGreaterThan(100);
    expect(check(over)).toEqual([{
      path: ['budgets', 'tokenCeiling'], code: 'BUDGET_EXCEEDED', severity: 'error',
      message: `This may cost ${totalVarianceLow} to ${totalVarianceHigh} tokens, and the limit is 100. Raise the limit or make the game smaller.`,
    }]);
    // The high bound alone is over it here.
    expect(check(make({ ...nearTheLimit(2), budgets: { tokenCeiling: totalEstimated } }))).toHaveLength(1);
    expect(check(make({ ...nearTheLimit(2), budgets: { tokenCeiling: totalVarianceHigh } }))).toEqual([]);
  });

  it('counts every kind of part, and reports each limit that is exceeded', () => {
    const at = { maxSystems: 4, maxScenes: 1, maxEntities: 3, maxAssets: 1 };
    expect(check(make({ budgets: at }))).toEqual([]);
    const issues = check(make({ budgets: { maxSystems: 3, maxScenes: 0, maxEntities: 2, maxAssets: 0 } }));
    expect(issues.map(({ path }) => path[1])).toEqual(Object.keys(at));
    expect(issues[2]!.message).toBe('The number of entities is 3, and the limit is 2. Raise the limit or make the game smaller.');
  });

  it('names the assets that a build would leave out', () => {
    const brief = make({ budgets: undefined, assetManifest: [...['A', 'B', 'C', 'D', 'E'].map((name) => asset(name)), asset('Needed', 'required')] });
    const [issue, ...others] = check(brief, 'starter');
    expect(others).toEqual([]);
    expect(issue).toMatchObject({ code: 'TIER_ASSET_CAP', path: ['assetManifest', 4], message: expect.stringContaining('would be left out: "E". Remove 1') as string });

    const built = buildPlan(brief, 'p', 'starter', 0).steps.filter(({ executor }) => executor === 'asset_generate').map(({ input }) => input.description);
    expect(built).toHaveLength(ASSET_TIER_CAPS.starter);
    expect(brief.assetManifest.map(({ description }) => description).filter((name) => !built.includes(name))).toEqual(['E']);

    expect(check(brief, 'pro')).toEqual([]);
    // Nothing is said about a plan that is not known yet.
    expect(check(brief, null)).toEqual([]);
  });
});
