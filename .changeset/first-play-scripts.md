---
"web": patch
---

The first Play no longer stops with "It may have an endless loop" when the editor has not finished loading the part that runs scripts, as on a slow connection. The editor loads it as it opens. If Play comes first, the editor says "Loading your scripts…", and they start as soon as it is there. If it does not arrive, the message says so, and the next Play loads it anew.
