---
"web": patch
---

Combine, Union, Subtract and Intersect now tell you why they did nothing, for example because a light or an imported model has no shape to use, or because the two objects do not overlap. The AI assistant gets the same reason. Combine no longer replaces a single shape with a copy of itself, and subtracting an object that completely covers the first one is refused instead of deleting it and leaving the first one unchanged.
