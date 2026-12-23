import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildCspRouteRules, buildPlayContentSecurityPolicy, playCspOptionsFromEnv } from '@/lib/security/csp';
import { gameLabel, playerForGame } from '../gamePlayer';
import { playerFrameSource, playerFromEnv } from '../playerOrigin';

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
  it.each(['https://player.example', 'https://a-b.player.example', 'http://localhost:4100'])('takes %s', (origin) => {
    // The site's own address on a development machine must not rule out names under localhost.
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'http://localhost:3000');
    set(origin, 'abc123');
    expect(playerFromEnv()).toEqual({ base: origin, build: 'abc123' });
  });

  it.each([[undefined, 'abc'], ['', 'abc'], ['https://player.example', undefined], ['https://player.example', '']])(
    'is off, without a complaint, for %j and %j', (origin, build) => {
      set(origin, build);
      expect(playerFromEnv()).toBeNull();
      expect(playerForGame('owner', 'game')).toBeNull();
      expect(playerFrameSource()).toBeUndefined();
      expect(console.error).not.toHaveBeenCalled();
    },
  );

  it.each([
    'player.example', 'http://player.example', 'https://player.example/', 'https://player.example/x', '*',
    'https://player.example; script-src *', 'https://*.example', 'https://player.example.', 'https://player_x.example',
    "https://player'.example", 'https://a;b.example', 'https://127.0.0.1', 'http://127.0.0.1:4100', 'https://[::1]',
    'https://spawnforge.ai', 'https://play.spawnforge.ai', 'https://www.spawnforge.ai', 'https://play.staging.example',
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

describe('playerForGame', () => {
  it('gives each game an origin of its own that says nothing readable', () => {
    vi.stubEnv('NEXT_PUBLIC_ENGINE_CDN_URL', 'https://cdn.example');
    vi.stubEnv('NEXT_PUBLIC_ENGINE_VERSION', 'abc');
    set('https://player.example', 'build1');
    const label = gameLabel('user_ada', 'my-game');
    expect(label).toMatch(/^g[0-9a-f]{40}$/);
    expect(playerForGame('user_ada', 'my-game')).toEqual({
      origin: `https://${label}.player.example`,
      url: `https://${label}.player.example/build1/index.html`,
      engineRoot: 'https://cdn.example/abc',
    });
    const others = [gameLabel('user_ada', 'my-game2'), gameLabel('user_bob', 'my-game'), gameLabel('user_adam', 'y-game')];
    expect(new Set([label, ...others]).size).toBe(4);
    expect(gameLabel('user_ada', 'my-game')).toBe(label);
  });
});

describe('the policies of the site', () => {
  const frames = (policy: string) => policy.split('; ').find((directive) => directive.startsWith('frame-src '));

  // A policy belongs to the document that was loaded, and the router can enter /play from any page.
  it('may frame the player on every page when it is set, and change in nothing else', () => {
    set();
    const before = [...buildCspRouteRules(playCspOptionsFromEnv()).map(({ headers }) => headers[0].value),
      buildPlayContentSecurityPolicy({ ...playCspOptionsFromEnv(), nonce: 'abc' })];
    set('https://player.example', 'abc123');
    const after = [...buildCspRouteRules(playCspOptionsFromEnv()).map(({ headers }) => headers[0].value),
      buildPlayContentSecurityPolicy({ ...playCspOptionsFromEnv(), nonce: 'abc' })];

    expect(after.length).toBeGreaterThan(10);
    after.forEach((policy, index) => {
      expect(policy.replace(' https://*.player.example', '')).toBe(before[index]);
      expect(frames(policy)).toMatch(/ https:\/\/\*\.player\.example$/);
    });
  });
});
