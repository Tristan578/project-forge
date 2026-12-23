---
"web": patch
---

Models are checked in full before they are imported. A damaged file, or one that could stop the editor, is refused with a message that says what is wrong with it. A model can add up to 10,000 objects, 128 levels of nesting and about 16 million vertices, indices and keyframes. Models that need other files must be exported as one GLB file.

Cameras inside a model are left out. They could take over the editor's view.

Occlusion and clearcoat textures are no longer read as colours, which changed their strength.
