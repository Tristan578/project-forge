---
"web": patch
---

The Dialogue Trigger component now starts its dialogue. Before this it did nothing. It starts when the player comes near, or presses the interact action (E), and One Shot now also holds for triggers that start on their own. If another dialogue is running, the new one follows it.

The dialogue functions for scripts work: `getVariable` returns the value, `isActive` is right, and `onStart`, `onEnd` and `onChoice` call back. What a script does in one of these callbacks, in `onWin` or in a collision callback now always reaches the game: it could be lost between two frames.

A choice whose next node is "(End)" now ends the dialogue. It used to leave the player stuck. The AI's translation tools now include dialogue, and the text and button labels of the game UI.

The limits on scripts now count what callbacks do: one command limit for a whole frame, and a limit on how often scripts can use `forge.dialogue`. A script that is stopped, because it loops forever or takes too long, also loses its callbacks, and the script console now says when a script was stopped for an endless loop.

`forge.ui.hideAllScreens()` now hides the screens; it did nothing before. A script that registers something other than a function as a callback is told so.
