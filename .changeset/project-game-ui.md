---
"web": minor
---

Menus, HUDs and conversations now belong to the whole project. Make a HUD once and it is there in every scene, and an edit or a delete applies everywhere. New scenes, copies, scene switches, templates and the AI leave them alone.

Each screen has a new setting, "Show in": every scene, or the scenes you choose, for a main menu that does not belong in a level. A copy of a scene shows the same screens as the original. If you delete the only scene a screen showed in, the editor tells you.

If scenes in this browser had menus or conversations of their own, the UI Builder and the Dialogue Editor offer to add them to the project. Nothing is added or deleted by itself.

A scene file or checkpoint can have menus and conversations that differ from your project's. The editor now asks whether to keep both, only the project's, or only the ones in the file. A copy recovered after a crash brings its menus back, and opens the scene it was made in.

A published game, a remix or an export has only the screens that show in its scene. It has all conversations of the project, also those of other scenes.

"Show on start" now works when you press Play in the editor. It only worked in exported games. The Scene Browser now lists a project's scenes as soon as you open it.
