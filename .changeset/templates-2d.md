---
"web": minor
---

The six 2D starter games are now real 2D games that can be played to the end (#9815): platformer, top-down adventure, shoot-em-up, match-3 puzzle, two-player fighter and metroidvania. They were laid out with 3D physics, so characters could not jump, pickups were not collected and nothing but the background colour was close enough to see. They use the built-in pictures, open at a zoom that shows the game, and the view follows the player where the level is larger than the screen. The puzzle says what to do and how many points win, and the fighter and the shoot-em-up begin a new round after the last one.

- `forge.setColor` now colours sprites in a 2D project. It used to change nothing there.
- Add Entity in a 2D project offers sprites only. A mesh or a light added there could not be seen (#10671).
