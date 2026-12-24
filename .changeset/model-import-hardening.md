---
"web": patch
---

Models are checked in full before they are imported. A damaged file, or one that could stop the editor, is refused with a message that says what is wrong with it. A model can add up to 10,000 objects, 128 levels of nesting and about 16 million vertices, indices and keyframes. Models that need other files must be exported as one GLB file. Textures, in a model or alone, can be up to 8,192 pixels wide and high, and at most 64 textures of a model can use the same image.

If a model passes the check and still cannot be shown, a notice now says so. Before, an empty object appeared without a word. Another model put in its place is now shown. Models whose JPEG textures are called `image/jpg` now load.

Cameras inside a model are left out, and a notice says so. They could take over the editor's view.

The sprite sheet dialog stays open with a message when the sheet is refused. A notice appears when a sheet, or the scene, has too many frames. A sheet is now cut from its own image when the sprite has another one.

A change that can be undone, or one to a sprite animation or a tileset, now always marks the scene as changed. Before, a scene where only a colour or a speed was changed got no recovery copy, and New Scene dropped it without asking.

Tangents of models that have none of their own are made with a corrected method, so normal maps on them can look slightly different.

Occlusion and clearcoat textures are no longer read as colours, which changed their strength.
