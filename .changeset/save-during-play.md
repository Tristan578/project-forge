---
"web": patch
---

Saving while a game runs no longer replaces your project with what the game did to it. Ctrl+S, the AI's save, publishing and exports now store the scene as it was before you pressed Play, also when the game is paused. Changes made during Play are not saved. If you open another scene during Play, Stop keeps that scene.

The audio mixer is now saved with the project: volumes, mute, solo, new and deleted buses, and effects. Before this, they were lost when you opened the project again. Stop puts the mixer back as it was before Play, so balance the sound before you press Play or after you press Stop.

After a script hangs, the editor now really leaves Play, so your next changes are saved.
