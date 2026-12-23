---
"web": patch
---

Importing a GLB or glTF model no longer stops the editor's engine. Every model import crashed it: nothing was drawn or saved afterwards until the page was reloaded, so work since the last save could be lost.
