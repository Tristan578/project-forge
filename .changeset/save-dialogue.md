---
"web": patch
---

Dialogue trees are now saved with the scene. Before this, every project shared one set of trees, kept only in the browser: they were missing on another computer, in shared projects and in recovery copies, and a tree deleted in one project was gone from all of them. They are now part of cloud saves, auto-save, crash recovery, checkpoints, scene switching, remixes and `.forge` files, and a change made only in the dialogue editor marks the scene as unsaved.

Your existing dialogue is kept. A scene saved before this change takes the trees stored in this browser when you open it. Save the project once, in the browser that has them, to store them with it. Older projects all start with the same trees, as before, so delete the ones a project does not need. New projects start without any.

Playing the game no longer changes the variables you gave a dialogue tree. A dialogue still open when you press Stop is closed. Importing a tree that is nested too deeply to be saved is refused.
