---
"web": patch
---

An exported game always has both files of one engine build. When one file could not be downloaded, the export could mix two builds, and the game did not start. When there is no engine at all, ZIP, PWA and Embed exports now stop with a message. They used to give you a file that could not run.
