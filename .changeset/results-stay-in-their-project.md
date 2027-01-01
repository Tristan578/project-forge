---
'web': patch
---

Tracked generation jobs with an explicit project owner wait for their own project and its confirmed scene load before importing the result. Supported tracked submissions preserve the initiating project across asynchronous responses, including an explicitly unassigned origin. Rehydrating a tracked database row preserves its local job identity and known owner, including when its original submission acknowledgement is still pending. Live and hydrated durable completion share one import settlement; a stale provider failure checks the saved result before requesting a guarded refund. Direct synchronous and untracked manual generation paths, historical jobs without an owner field, transport-loss idempotency, and distinct unsaved or same-project scene identity remain separate recovery work.
