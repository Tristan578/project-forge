---
"web": patch
---

A script can move an object several times in one frame.

- `forge.translate` and `forge.rotate` add up. Of two calls in a frame, only the last one counted.
- `forge.translate` after `forge.setPosition` starts from the new place.
- `forge.getTransform` answers with the moves that scripts have made in this frame. The next frame starts from where the engine has the object.
