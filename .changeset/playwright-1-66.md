---
"web": patch
---

Update Playwright to 1.66 (@playwright/test in web and the docs app). The lockfile is relocked so @playwright/test, playwright and the playwright-core copy that @axe-core/playwright shares all resolve to one 1.66.0 install at the root, so the accessibility audit spec type-checks against the same Playwright `Page` type as the rest of the E2E suite. Its WebKit runs the sandboxed game scripts, so the isolation tests now hold WebKit to the same refusals as Chromium and Firefox. Test tooling only; no runtime change.
