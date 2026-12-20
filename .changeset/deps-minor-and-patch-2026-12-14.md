---
"web": patch
"@project-forge/mcp-server": patch
"@spawnforge/ui": patch
---

Routine minor and patch refresh of the npm dependencies in the Dependabot group (Next.js 16.5.1, Sentry 11.27, the AI SDK providers, AWS SDK, PGlite 0.6.3, fumadocs 16.20, jsdom 31.2, lucide-react, posthog-js, next-intl, turbo and others). The lockfile is relocked so PGlite sits at the root of `node_modules` next to `drizzle-orm`, which imports it; with PGlite nested under `web/` the database tests could not load it. No change to how the editor, published games or the docs site look or behave is intended.
