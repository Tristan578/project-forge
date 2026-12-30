---
"web": patch
---

Combining or cutting shapes no longer destroys the children of the original objects: they move under the new object and stay where they are in the world. Undo brings back the original objects with their children. If you keep the originals, undo no longer adds a second copy of them. An original that is inside another object is now combined where you see it. The Combine button now works: the engine refused the command when it did not say what to do with the originals. Lights and imported models in the selection are no longer deleted by Combine: they stay, and the editor tells you which ones were left out.
