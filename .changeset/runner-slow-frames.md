---
"web": patch
---

Endless Runner works on slow computers: a lane change no longer throws the player out of the level when a frame takes long. The runner also keeps its speed while it changes lanes.

Scripts in every game now get at most 0.1 seconds as the length of a frame, in the editor and in published and exported games. On a slow computer such a game runs slower, instead of throwing things out of the level.
