---
"web": patch
---

Menus and HUDs made in the UI builder are now saved with the project. Before this they existed only in memory: reopening a project lost them, and opening another project in the same tab kept the previous project's screens. They are now part of cloud saves, auto-save, crash recovery, checkpoints, scene switching and `.forge` files, and a change made only in the UI builder marks the scene as unsaved.

Scripts that change the UI during Play no longer change what you authored. A score shown in Play used to replace your own text after you pressed Stop.

All scenes of a project share them. A scene or checkpoint saved before this change has none, and opening or restoring it leaves the project's as they are.

The recovery copy offered after a crash now holds your edits to within 30 seconds, and includes music. `.forge` files and scene switching keep the music too. Before this, it could miss every edit made since the previous copy. It is no longer made during Play. The AI can also set a screen's transition again: the documented form was refused.
