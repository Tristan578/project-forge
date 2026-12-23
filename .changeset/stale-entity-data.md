---
"web": patch
---

After a project is reopened, an AI edit to one property of a sprite keeps the rest of its look. Before this, the AI started from a default sprite unless the object had been selected, so changing the tint also removed the texture, size and layer. The AI now also finds saved 2D joints and reverb zones without the object being selected first.

Deleting an object now removes its script, components and sound from the editor. Before this, the script of a deleted object could still run in Play, and a deleted win condition still counted as one. Undoing the delete brings the object's data back.
