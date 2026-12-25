---
"web": patch
---

Combine, Union, Subtract and Intersect now tell you why they did nothing, for example because a light or an imported model has no shape to use, because the two objects do not overlap, or because the game is still running. The message stays until you close it, and the AI assistant gets the same reason. Combine no longer replaces a single shape with a copy of itself. Subtracting an object that completely covers the first one is refused instead of leaving the first one unchanged, and an object in the hole of a ring or above a valley stays whole. Two shapes that are too detailed to cut or unite are refused instead of freezing the tab, and the message says to use fewer segments. An object with a negative scale is cut like any other.
