---
"web": minor
---

A 2D game made from a description is now a real 2D game that can be played and won (#10464). "A platformer where a fox collects berries" gives a fox, berries on platforms the fox can jump to, a floor with a wall at each end, and a view that follows the fox. Before, a 2D game was built from flat 3D shapes with 3D physics, everything stood on one spot, and the player could not jump.

- 13 built-in pictures (hero, fox, person, slime, berry, coin, gem, star, flag, door, spikes, crate, tree) ship with the engine, so a 2D game needs no art to begin with. Choose one under Sprite > Built-in picture, or ask the assistant.
- Add Entity offers Sprite in a 2D project. The assistant's `create_sprite` tool now makes a sprite that can be seen; it used to make a shape that a 2D view does not draw. Its `entityType` option is gone, and it has a new `size` option.
- In Play the 2D view follows what the game camera follows. Zoom, bounds and pixel snapping are now saved with a 2D scene.
- The Physics Feel panel now also changes 2D bodies.
- Hiding an object now works in Play and in published and exported games, 2D and 3D. A script's `forge.setVisibility` used to change nothing on screen there, and an object saved hidden was drawn in the published game.
