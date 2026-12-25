---
"web": patch
---

`forge.game.onWin` runs once for each game in the editor. When a script won the game and the engine reported a win afterwards, it used to run twice, so a win could be counted or announced twice.
