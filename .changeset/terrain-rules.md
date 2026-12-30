---
"web": patch
---

Layers of a tilemap can hold terrain rules: which tile a cell gets for the neighbors it has. Painting a region with a terrain sets every edge and corner at once, and is one step of Undo. The Tilemap inspector has an editor for the rules and a brush that paints them. The assistant can paint a terrain too, and a script with `forge.tilemap.paintTerrain`.
