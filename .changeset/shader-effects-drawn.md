---
"web": patch
---

Shader effects such as Hologram, Dissolve and Toon are drawn again. Before, the first one stopped the picture until you reloaded the editor. They are also there after you open a project again, undo or copy an object.

Your own WGSL is drawn on every object with the type Custom WGSL, also without WebGPU. Code that is not a shader is refused, with the line and the reason.
