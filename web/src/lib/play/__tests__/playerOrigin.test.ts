import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { playCspOptionsFromEnv, buildCspRouteRules, buildPlayContentSecurityPolicy } from '@/lib/security/csp';
import { playerFromEnv } from '../playerOrigin';

const set = (origin?: string, build?: string) => {
  vi.stubEnv('PLAYER_ORIGIN', origin);
  vi.stubEnv('NEXT_PUBLIC_PLAYER_BUILD', build);
};

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('playerFromEnv', () => {
  it('gives the address of the uploaded build', () => {
    set('https://player.example', 'abc123');
    expect(playerFromEnv()).toEqual({ origin: 'https://player.example', url: 'https://player.example/abc123/index.html' });
    set('http://127.0.0.1:4100', 'dev');
    expect(playerFromEnv()?.origin).toBe('http://127.0.0.1:4100');
  });

  it.each([[undefined, 'abc'], ['', 'abc'], ['https://player.example', undefined], ['https://player.example', '']])(
    'is off, without a complaint, for %j and %j', (origin, build) => {
      set(origin, build);
      expect(playerFromEnv()).toBeNull();
      expect(console.error).not.toHaveBeenCalled();
    },
  );

  it.each([
    'player.example', 'http://player.example', 'https://player.example/', 'https://player.example/x', '*',
    "https://player.example; script-src *", 'https://spawnforge.ai', 'https://play.spawnforge.ai', 'https://www.spawnforge.ai',
    'https://play.staging.example',
  ])('refuses %s and says why', (origin) => {
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://www.staging.example');
    set(origin, 'abc');
    expect(playerFromEnv()).toBeNull();
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('PLAYER_ORIGIN is ignored'));
  });

  it.each(['..', 'a/b', 'a b', 'x'.repeat(65)])('refuses the build %j', (build) => {
    set('https://player.example', build);
    expect(playerFromEnv()).toBeNull();
  });
});

describe('the policy of /play', () => {
  it('may frame the player when it is set, and changes in nothing else', () => {
    set();
    const before = buildPlayContentSecurityPolicy({ ...playCspOptionsFromEnv(), nonce: 'abc' }).split('; ');
    const rulesBefore = buildCspRouteRules(playCspOptionsFromEnv());
    set('https://player.example', 'abc123');
    const after = buildPlayContentSecurityPolicy({ ...playCspOptionsFromEnv(), nonce: 'abc' }).split('; ');
    const rulesAfter = buildCspRouteRules(playCspOptionsFromEnv());

    expect(after.filter((directive) => !before.includes(directive))).toEqual(["frame-src 'self' https://player.example"]);
    expect(after).toHaveLength(before.length);
    // The static rule and the proxy must agree, and no other route may frame it.
    expect(rulesAfter.filter((rule, index) => rule.headers[0].value !== rulesBefore[index].headers[0].value)
      .map(({ source }) => source)).toEqual(['/play/:path*']);
  });
});
