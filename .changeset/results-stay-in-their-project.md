---
'web': patch
---

Tracked generation jobs with an explicit project owner wait until their own project is active before importing the result. Supported tracked submissions preserve the initiating project across asynchronous responses, including an explicitly unassigned origin. Rehydrating an already tracked database row preserves its local job identity and known owner rather than creating a duplicate poller. Direct synchronous and untracked manual generation paths, and historical jobs without an owner field, remain separate recovery work.
