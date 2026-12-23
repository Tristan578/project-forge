---
"web": patch
---

Dialogue trees are now saved with the project, and all its scenes share them. Before this, every project shared one set of trees, kept only in the browser: they were missing on another computer, in shared projects and in recovery copies, and a tree deleted in one project was gone from all of them. They are now part of cloud saves, auto-save, crash recovery, checkpoints, scene switching, remixes and `.forge` files, and a change made only in the dialogue editor marks the scene as unsaved.

Your existing dialogue is kept in this browser, but it is not added to any project by itself. The Dialogue Editor lists these conversations from before. Pick the ones that belong to this project. Then save.

A checkpoint made before this change has no dialogue, and restoring it leaves the project's conversations as they are.

People who remix or fork your published game get its dialogue. People who only play it do not, because published games have no dialogue player yet.

Playing the game no longer changes the variables you gave a dialogue tree. A dialogue still open when you press Stop is closed. Importing a tree that is nested too deeply to be saved is refused.

Names of dialogue trees and UI screens from someone else's scene can no longer pass as instructions to the AI.
