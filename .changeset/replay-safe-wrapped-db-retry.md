---
"web": patch
---

Classify wrapped database transport errors by their driver cause rather than query text or bindings. Existing writers do not automatically gain wrapped retries; only replay-safe operations may opt in.
