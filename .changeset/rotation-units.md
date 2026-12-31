---
"web": patch
---

The script editor and the documents say the right unit for `forge.setRotation`: radians, the same as `forge.getTransform` gives. They said degrees, so `forge.setRotation(entityId, 0, 45, 0)` turned an object by seven turns and a bit. `forge.rotate` still takes degrees.
