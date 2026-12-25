---
"web": patch
---

In 3D, the collision shape of an object is as large as the object you see.

- A stretch was counted twice: a box stretched to 4 had an invisible wall of 16, and a player sank into a thin platform.
- A flat Plane carried things only on its inner half, and a Capsule was 1 high instead of 1.5, so a capsule player stood a quarter unit deep in the ground.
- "Auto" now takes the shape of the object: a Sphere rolls like a ball, and Capsules, Cylinders and Cones no longer collide like boxes.
- Deleting an object in the moment it was selected no longer stops the engine.
