---
"web": patch
---

The Dialogue Trigger component now starts its dialogue when you press Play in the editor. Before this it did nothing. Published and exported games do not show dialogue yet. It starts when the player comes near, or presses the interact action (E by default), and One Shot now also holds for triggers that start on their own. If another dialogue is running, the new one follows it. A trigger or a script that cannot start its dialogue now says why in the script console.

The Action of a Dialogue Trigger is now chosen from the input actions of the scene. It used to ask for a key. Older triggers that say `e` still work. If yours names any other key, the inspector shows a warning: choose the action again.

Pausing Play no longer starts the game over. The score, collected items, platforms, spawners and one-shot triggers carry on, and scripts no longer get the length of the pause as one long frame.

While a dialogue is open, Escape closes only the dialogue and no longer stops Play, and Space goes on with the text without making the character jump. Typing in the chat no longer moves the dialogue on.

The dialogue functions for scripts work: `getVariable` returns the value, `isActive` is right, and `onStart`, `onEnd` and `onChoice` call back. What a script does in one of these callbacks, in `onWin` or in a collision callback now always reaches the game: it could be lost between two frames.

A choice whose next node is "(End)" now ends the dialogue. It used to leave the player stuck. The AI's translation tools now include dialogue, and the text and button labels of the game UI.

The limits on scripts now count what callbacks do: one command limit for a whole frame, and a limit on how often scripts can use `forge.dialogue`. A script that is stopped, because it loops forever or takes too long, also loses its callbacks, and the script console now says when a script was stopped for an endless loop.

`forge.ui.hideAllScreens()` now hides the screens; it did nothing before. A script that registers something other than a function as a callback is told so.
