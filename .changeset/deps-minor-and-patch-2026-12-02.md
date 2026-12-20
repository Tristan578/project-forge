---
"web": patch
"@project-forge/mcp-server": patch
"@spawnforge/ui": patch
---

Routine minor and patch refresh of the npm dependencies in the Dependabot group (Sentry 11.20, the AI SDK providers, AWS SDK, PGlite 0.6, Storybook 10.6.9, Vitest 5.1, Tailwind 4.3.5, Next 16.4.6, lucide-react, posthog-js, fumadocs and others). Stripe, Clerk and Playwright are deliberately held at their current versions and move in their own PRs, because each needs a coordinated code or override change. The Dependabot minor-and-patch group now excludes those three families so they arrive separately. No change to how the editor, published games or the docs site look or behave is intended.
