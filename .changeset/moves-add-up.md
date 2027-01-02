---
"web": patch
---

The shared script worker used by the editor and hosted player now accumulates several moves of an object in one frame.

- `forge.translate` and `forge.rotate` add up. Of two calls in a frame, only the last one counted.
- `forge.translate` after `forge.setPosition` starts from the new place.
- `forge.getTransform` answers with the moves that scripts have made in this frame. The next frame starts from where the engine has the object.

The legacy standalone HTML/ZIP export shim is separate work and does not yet share this guarantee.
