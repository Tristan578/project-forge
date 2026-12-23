---
"web": patch
---

Make generation job status monotonic on `PATCH /api/jobs/[id]` (#10277). The client fires unawaited, unordered sync writes, so a late `downloading` PATCH could land after `completed` or `failed` and leave the row non-terminal, which `GET /api/jobs?status=active` then reported as active forever. A non-terminal status (pending, processing, downloading) no longer overwrites a terminal one (completed, failed, cancelled), and neither does its progress. The check is part of the UPDATE statement itself, so there is no read-then-write window. The other fields in the same request still apply, and a stale status write still returns 200 `{ updated: true }`, so clients see no new error.
