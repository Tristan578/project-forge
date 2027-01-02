---
"web": patch
---

Emit the existing site-wide WebApplication/SoftwareApplication and Organization JSON-LD as two separate `<script type="application/ld+json">` elements rather than a top-level array. Each root now exposes `@context`, addressing the JSON-LD shape described in the Sentry SPAWNFORGE-AI-A report. The existing structured-data values are preserved, with literal less-than characters escaped before HTML embedding. The original injected Safari script and crawler behavior were not independently reproduced.
