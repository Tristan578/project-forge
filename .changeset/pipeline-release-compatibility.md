---
"web": patch
---

Finalize a pipeline reservation and its unused-token refund atomically. Repeated releases cannot revise the first settlement, including a release with no unused tokens, and the response reports only the credit actually committed by that invocation. Existing reservation creation and generation behavior are unchanged.

Preserve the existing mixed-pool rounding at half-token boundaries and use Drizzle for the atomic settlement and exact invocation recovery read.
