---
"web": patch
---

Update Playwright to 1.65 (@playwright/test in web and the docs app). The lockfile resolves a single playwright-core copy that @axe-core/playwright shares, so the accessibility audit spec type-checks against the same Playwright `Page` type as the rest of the E2E suite. Test-tooling only; no runtime change.
