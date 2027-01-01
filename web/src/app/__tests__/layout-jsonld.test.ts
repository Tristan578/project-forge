// @vitest-environment jsdom
/** Render the actual root layout, replacing only unrelated provider boundaries. */
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const { siteUrl, commandCount } = vi.hoisted(() => ({
  // Treat a malformed build-time setting as data, not HTML markup.
  siteUrl: 'https://example.test/</script><script type=application/json id=jsonld-probe>probe</script>',
  commandCount: 1234,
}));

vi.mock('next/font/google', () => ({
  Geist: () => ({ variable: '--test-sans' }),
  Geist_Mono: () => ({ variable: '--test-mono' }),
}));
vi.mock('@clerk/nextjs', () => ({ ClerkProvider: ({ children }: { children: ReactNode }) => children }));
vi.mock('@clerk/themes', () => ({ dark: {} }));
vi.mock('@vercel/speed-insights/next', () => ({ SpeedInsights: () => null }));
vi.mock('next-intl', () => ({ NextIntlClientProvider: ({ children }: { children: ReactNode }) => children }));
vi.mock('sonner', () => ({ Toaster: () => null }));
vi.mock('@/components/providers/CapabilitiesAuthSync', () => ({ CapabilitiesAuthSync: () => null }));
vi.mock('@/components/ServiceWorkerRegistration', () => ({ ServiceWorkerRegistration: () => null }));
vi.mock('@/components/AnalyticsProvider', () => ({ AnalyticsProvider: () => null }));
vi.mock('@/components/providers/PostHogProvider', () => ({ PostHogProvider: () => null }));
vi.mock('@/components/CookieConsent', () => ({ CookieConsent: () => null }));
vi.mock('@/lib/auth/clerkKey', () => ({ hasValidClerkKey: () => false }));
vi.mock('@/lib/constants', () => ({ SITE_URL: siteUrl }));
vi.mock('@/lib/mcp/manifestStats', () => ({ MCP_COMMAND_COUNT: commandCount }));

import RootLayout from '../layout';

function renderLayout() {
  const markup = renderToStaticMarkup(createElement(RootLayout, null, createElement('main', null, 'page')));
  return new DOMParser().parseFromString(markup, 'text/html');
}

describe('root layout JSON-LD', () => {
  it('renders two independent object roots with the original schema data', () => {
    const doc = renderLayout();
    const scripts = [...doc.querySelectorAll('script[type="application/ld+json"]')];
    expect(scripts).toHaveLength(2);
    const roots = scripts.map((script) => JSON.parse(script.textContent ?? ''));
    expect(roots).toEqual([
      {
        '@context': 'https://schema.org',
        '@type': ['WebApplication', 'SoftwareApplication'],
        name: 'SpawnForge',
        url: siteUrl,
        description: 'AI-Powered Game Creation Platform — build 2D and 3D games in your browser with natural language and a visual editor.',
        applicationCategory: ['GameApplication', 'DeveloperApplication'],
        operatingSystem: 'Web Browser',
        browserRequirements: 'WebGPU or WebGL2 capable browser',
        featureList: [
          'AI-powered game creation from natural language prompts',
          '2D and 3D game engine (Rust/WASM, WebGPU + WebGL2)',
          'Visual scripting with 73 node types',
          `${commandCount} MCP commands for AI-assisted editing`,
          'One-click browser game publishing',
          'Real-time physics simulation (Rapier)',
          'AI asset generation (3D models, textures, audio, music)',
        ],
      },
      {
        '@context': 'https://schema.org',
        '@type': 'Organization',
        name: 'SpawnForge',
        url: siteUrl,
        logo: `${siteUrl}/favicon.ico`,
        description: 'AI-Powered Game Creation Platform — build 2D and 3D games in your browser with natural language and a visual editor.',
      },
    ]);
    for (const root of roots) {
      expect(Array.isArray(root)).toBe(false);
      expect(typeof root['@context']).toBe('string');
    }
  });

  it('keeps closing-script text inside the JSON data boundary and round-trips it', () => {
    const doc = renderLayout();
    expect(doc.querySelector('#jsonld-probe')).toBeNull();
    const scripts = [...doc.querySelectorAll('script[type="application/ld+json"]')];
    expect(scripts).toHaveLength(2);
    for (const script of scripts) {
      expect(script.textContent).not.toContain('<');
      expect(JSON.parse(script.textContent ?? '').url).toBe(siteUrl);
    }
  });
});
