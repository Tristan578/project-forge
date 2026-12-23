---
"web": minor
---

Menus, HUDs and conversations now belong to the whole project. Make a HUD once and it is there in every scene, and an edit or a delete applies everywhere. New scenes, copies, scene switches, templates and the AI leave them alone.

Each screen has a new setting, "Show in": every scene, or the scenes you choose, for a main menu that does not belong in a level. A copy of a scene shows the same screens as the original. If you delete the only scene a screen showed in, the editor tells you.

If your scenes had menus or conversations of their own, they are joined the first time you open the project. Nothing is lost, and each screen still shows only where it did. If two scenes had different versions of the same one, both are kept.

A scene file or checkpoint can have menus and conversations that differ from your project's. The editor now asks whether to keep both, only the project's, or only the ones in the file.

"Show on start" now works when you press Play in the editor. It only worked in exported games. The Scene Browser now lists a project's scenes as soon as you open it.
