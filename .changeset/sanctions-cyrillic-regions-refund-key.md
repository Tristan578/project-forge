---
"web": patch
---

Sanctions block (#9331): read Cyrillic Ukrainian and Russian region names in a billing address (Крым, Донецька, Луганська, Запорізька, Херсонська область, Севастополь) so they match the listed regions instead of normalising to nothing. A sanctions refund no longer uses the static key `sanctions-refund:<paymentIntent>`, whose cached transient failure was replayed on every webhook redelivery; it skips when a live refund already exists for the payment and otherwise refunds under a per-attempt key.

The billing tab's Manage Subscription button now retries with `?flow=cancel` when the portal answers 451, so a subscriber whose IP resolves to a listed region can still open the cancel flow (the server rule is unchanged), and it says that cancelling is all that is available there.
