---
"web": patch
---

Upgrade the Stripe SDK from 23.1.0 to 23.2.0 and move SpawnForge's pinned Stripe API version from `2026-10-28.endive` to `2026-11-18.endive`, the version 23.2.0 types against. The release's changes are additive or type-only for the calls SpawnForge makes (checkout sessions, payment intent retrieval, charge retrieval, webhook signature verification): the new `automatic_tax.address_collection_precision` field is optional and unused, the dispute, issuing and payment-record fields that became required are not read, and the SDK only improves its signature-verification error messages. Webhook payloads still follow the Dashboard endpoint's own API version.
