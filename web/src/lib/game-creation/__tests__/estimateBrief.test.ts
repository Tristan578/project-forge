// @vitest-environment node
/** What building a brief is likely to cost (idea.FR-1.OP-03, #10184). */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as Pricing from '@/lib/tokens/pricing';
import winFixture from '../__fixtures__/idea-score3-v1-win.json';
import { validateBrief } from '../briefSchema';
import { estimateBrief } from '../estimateBrief';
import { AVAILABLE_ASSET_TYPES } from '../executors/assetGenerateExecutor';
import { buildPlan } from '../planBuilder';
import type { AssetNeed, OrchestratorGDD } from '../types';

const DIR = path.resolve(__dirname, '../__fixtures__');
const FIXTURES = fs.readdirSync(DIR).filter((file) => file.endsWith('.json'))
  .map((file) => [file, JSON.parse(fs.readFileSync(path.join(DIR, file), 'utf8')) as OrchestratorGDD] as const)
  .filter(([, gdd]) => validateBrief(gdd).issues.every(({ severity }) => severity !== 'error') && validateBrief(gdd).brief);

const asset = (type: AssetNeed['type']) => ({ type, description: type, styleDirective: '', priority: 'nice-to-have', fallback: 'builtin:stand-in' });
const withAssets = (...types: Array<AssetNeed['type']>) => ({ ...winFixture, assetManifest: types.map(asset) });
const estimate = (brief: unknown, balance = 1000) => {
  const result = estimateBrief(brief, 'hobbyist', balance);
  if (!result.available) throw new Error('no estimate');
  return result;
};

afterEach(() => {
  vi.doUnmock('@/lib/tokens/pricing');
  vi.resetModules();
});

describe('estimateBrief', () => {
  it('reads the fixtures', () => expect(FIXTURES.length).toBeGreaterThan(3));

  it.each(FIXTURES)('has the numbers of the plan: %s', (_file, gdd) => {
    const { totalEstimated, totalVarianceLow, totalVarianceHigh } = buildPlan(gdd, 'p', 'hobbyist', 1000).tokenEstimate;
    const result = estimate(gdd);
    expect(result).toMatchObject({ totalEstimated, totalVarianceLow, totalVarianceHigh });
    // The lines are what the total is made of.
    expect(result.lines!.reduce((sum, { tokens }) => sum + tokens, 0)).toBe(totalEstimated);
    const off = Math.sqrt(result.lines!.reduce((sum, { tokens, variance }) => sum + (tokens * variance) ** 2, 0));
    expect(Math.round(totalEstimated + off)).toBe(totalVarianceHigh);
  });

  it('says who would make an asset, that its price is an average, and that it cannot be made yet', () => {
    const { lines } = estimate(withAssets('sound', 'sound', '3d-model', 'sprite'));
    const line = (what: string) => lines!.find((l) => l.what === what);
    expect(line('Sound effects')).toMatchObject({ count: 2, tokens: 30, provider: 'ElevenLabs', available: false, basis: expect.stringContaining('average') as string });
    expect(line('3D models')).toMatchObject({ provider: 'Meshy', available: false });
    expect(line('Sprites')).toMatchObject({ provider: 'Replicate', available: false });
    expect(line('Setting up the game')).toMatchObject({ provider: null, available: true });
  });

  it('takes what can be made from the step that makes it', () => {
    const types = AVAILABLE_ASSET_TYPES as Set<AssetNeed['type']>;
    types.add('sound');
    try {
      const { lines } = estimate(withAssets('sound', 'music'));
      expect(lines!.filter(({ available }) => !available).map(({ what }) => what)).toEqual(['Music']);
    } finally {
      types.delete('sound');
    }
  });

  it('gives the issues of a brief that cannot be planned, and does not throw', () => {
    const [first, second, ...others] = winFixture.systems;
    const circle = { ...winFixture, systems: [{ ...first, dependsOn: ['input'] }, { ...second, dependsOn: ['movement'] }, ...others] };
    expect(estimateBrief(circle, 'hobbyist', 0)).toEqual({ available: false, issues: [expect.objectContaining({ code: 'DEPENDENCY_CYCLE' })] });
    expect(estimateBrief({ title: 'x' }, 'hobbyist', 0).available).toBe(false);
  });

  it('is nothing, without a warning, when no step has a price', async () => {
    // Today every plan has one: the last step, which polishes the game.
    vi.doMock('@/lib/tokens/pricing', async (original) => ({
      ...await original<typeof Pricing>(),
      TOKEN_COSTS: { plan_auto_polish: 0, plan_entity_setup: 0, plan_asset_generate: 0, plan_script_generate: 0, chat_long: 0 },
    }));
    vi.resetModules();
    const { estimateBrief: free } = await import('../estimateBrief');
    const result = free(winFixture, 'hobbyist', 0);
    expect(result).toMatchObject({ available: true, lines: [], totalEstimated: 0, totalVarianceLow: 0, totalVarianceHigh: 0, sufficientBalance: true });
    expect(result).toHaveProperty('warningMessage', undefined);
  });
});
