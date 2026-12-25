---
"web": patch
---

Emit the site-wide WebApplication and Organization JSON-LD as two separate `<script type="application/ld+json">` tags instead of one top-level array. A script that Safari injects into pages read `@context` from the root of each JSON-LD block and threw a `TypeError` on the array (Sentry SPAWNFORGE-AI-A). Search engines read the same structured data as before.
