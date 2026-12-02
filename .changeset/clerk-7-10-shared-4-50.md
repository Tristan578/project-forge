---
"web": patch
---

Update Clerk to @clerk/nextjs 7.10 and align the root `overrides` for @clerk/nextjs and @clerk/shared with the versions Clerk now depends on (@clerk/shared 4.50). The old override pinned @clerk/shared at 4.36, older than what @clerk/nextjs 7.10 imports, which broke `next build` with a missing `__internal_useClerkSignal` export. Sign-in and sign-up behave as before.
