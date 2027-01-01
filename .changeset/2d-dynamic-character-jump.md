---
"web": patch
---

A 2D character can jump. It needs 2D Physics with the body type Dynamic; before, a jump lifted it by a hair, so no 2D platformer could be finished.

- Jump Height is the height of the jump in metres, in 2D as in 3D, and a character that you add starts with a jump of about one metre.
- A 2D character falls by the Gravity under 2D Physics. Its own Gravity Scale did nothing there and is no longer shown. With Gravity at 0, for a game seen from above, it moves in all four directions and does not jump.
- In a game seen from the side, the up and down keys no longer move the character.
- It is stopped by walls, does not stick to them, stays upright, and rides on a moving platform.
- A script's `setVelocity` on a character lasts until the next frame, and so does the sideways part of `applyImpulse`, because the character's own speed is set in every frame.

A 2D character without a dynamic body moves as before and makes only a small hop.
