---
"web": patch
---

Menus and HUDs made in the UI builder are now saved with the scene. Before this they existed only in memory: reopening a project lost them, and opening another project in the same tab kept the previous project's screens. They are now part of cloud saves, auto-save, crash recovery, checkpoints, scene switching and `.forge` files, and a change made only in the UI builder marks the scene as unsaved.

Scripts that change the UI during Play no longer change what you authored. A score shown in Play used to replace your own text after you pressed Stop.

Each scene has its own UI. A scene saved before this change has none, and opens without any.
