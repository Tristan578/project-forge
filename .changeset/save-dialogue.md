---
"web": patch
---

Dialogue trees are now saved with the scene. Before this, every project shared one set of trees, kept only in the browser: they were missing on another computer, in shared projects and in recovery copies, and a tree deleted in one project was gone from all of them. They are now part of cloud saves, auto-save, crash recovery, checkpoints, scene switching, remixes and `.forge` files, and a change made only in the dialogue editor marks the scene as unsaved.

Your existing dialogue is kept in this browser, but it is not added to any project by itself. Open the Dialogue Editor in the project it belongs to, open "Conversations saved in this browser before they belonged to a project", pick the conversations and add them. Then save the project.

Playing the game no longer changes the variables you gave a dialogue tree. A dialogue still open when you press Stop is closed. Importing a tree that is nested too deeply to be saved is refused.

Names of dialogue trees and UI screens from someone else's scene can no longer pass as instructions to the AI.
