---
'web': patch
---

Tracked generation jobs with an explicit project owner wait until their own project is active before importing the result. Supported tracked submissions preserve the initiating project across asynchronous responses, including an explicitly unassigned origin. Direct synchronous and untracked manual generation paths, and historical jobs without an owner field, remain separate recovery work.
