---
"web": patch
---

Update Clerk to @clerk/nextjs 7.13 and raise the root `overrides` for @clerk/nextjs and @clerk/shared to match. @clerk/nextjs 7.13, @clerk/react 6.21 and @clerk/backend 3.38 all require @clerk/shared ^4.53.1, but the old `^4.50.0` override let the lockfile keep @clerk/shared 4.50.0 underneath them; it now resolves to 4.53.3. Sign-in and sign-up behave as before.
