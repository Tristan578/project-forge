---
"web": patch
---

Moving objects in the hierarchy is safe now. Two moves at the same moment could put two objects into each other, and a scene saved like that could not be opened again. The editor camera can no longer be put into an object, because it disappeared with that object when another scene was opened. A move that is not possible says why, and an object that is dragged down inside the same parent lands where it was dropped.
