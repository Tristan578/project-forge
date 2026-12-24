---
"web": patch
---

Fix templates that ended with "still waiting for the engine" after ten seconds and had no scripts. All eleven starter games open completely again, also when the engine takes longer, and Play starts each of them. Nine were refused with "This game can't be won yet".

- 3D Platformer, Arena Shooter and Block Puzzle can be won. Block Puzzle has a new room: its third plate, the door and the exit were behind a wall, and the door did not notice the plates. In WebGL2 the player can still walk through walls and doors, so the puzzle can also be left without solving it, until the engine is repaired.
- 2D Platformer has a goal, but the six 2D games do not have their 2D physics yet, so their characters cannot jump.
- Endless Runner, 2D Shoot-em-up, 2D Puzzle and 2D Fighter go on without an end. Walking Simulator tells a story. 2D Top-Down RPG and 2D Metroidvania are places to explore.
