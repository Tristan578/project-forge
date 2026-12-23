---
"web": patch
---

The Dialogue Trigger component now starts its dialogue. Before this it did nothing. It starts when the player comes near, or presses the interact action (E), and One Shot now also holds for triggers that start on their own. If another dialogue is running, the new one follows it.

The dialogue functions for scripts work: `getVariable` returns the value, `isActive` is right, and `onStart`, `onEnd` and `onChoice` call back. What a script does in one of these callbacks, in `onWin` or in a collision callback now always reaches the game: it could be lost between two frames.

A choice whose next node is "(End)" now ends the dialogue. It used to leave the player stuck. The AI's translation tools now include dialogue, and the text and button labels of the game UI.
