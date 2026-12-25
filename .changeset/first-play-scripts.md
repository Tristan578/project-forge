---
"web": patch
---

The first Play no longer stops with "It may have an endless loop" when the editor has not finished loading the part that runs scripts, as on a slow connection. The editor loads it as it opens. If Play comes first, the scripts start as soon as it is there, and if it does not arrive, the message says so.
