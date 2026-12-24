---
"web": patch
---

Undoing a delete now brings back everything the delete removed. Before this, deleting an object with children and undoing it brought back only that object: its children were lost, and a restored child came back outside its parent. Deleting several selected objects is now one undo step. Changes to game cameras can be undone too. Undo and redo now keep the camera panel in step with the game, and what a script does to a camera ends when you press Stop.
