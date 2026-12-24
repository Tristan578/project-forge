---
"web": patch
---

Sprite sheets, sprite animations, animation state machines and tilesets are now saved with the scene, and the panels show them again after a load. Before this, saving dropped them, and so did undoing a delete, duplicating, arraying and placing a prefab. Exported and published games get them too. Tilemaps are also drawn after a load when their image is still in the editor; before, they stayed blank until they were edited.

The images themselves are not saved with the project yet (#10565), so after a full reload an imported sheet or tileset keeps its settings but has no picture.

Sprite sheets and state machines now reach the engine at all. The editor sent them in a form that the engine refused, so they appeared in the panel but had no effect.

Changing one parameter of a running state machine no longer restarts it, and neither does changing the speed of a clip. A trigger fires once.

Previewing an animation in the editor no longer changes what is saved. Pressing Stop puts animations back to how you set them up, in the panel too, so a value that a script set during Play is not saved by your next edit. Stopping one clip in the panel, or with `forge.sprite.stopAnimation`, now goes back to its start frame instead of holding the current one.

A duplicate, an array copy or a placed prefab can be inspected and scripted straight away.
