---
"web": patch
---

The player no longer falls through the ground when a game starts. A player that is placed exactly on the ground, or partly inside it, is put on top of it before it moves.

- The collision shape of a flat Plane lies on its visible surface and is as large as the Plane. Before, it stood half a unit above it, so the player floated and walked over coins.
- The collision shape of a stretched object is as large as the object. Before, the stretch was counted twice: a box stretched to 4 had an invisible wall of 16, and a player sank into a thin platform. Games that were built around the old, wrong sizes can play differently.
- Ticking Physics on a Plane, or on a wide flat box, makes a ground that stays in place instead of one that falls.
- Objects that arrive just after Play has started get their physics too, so an exported game no longer starts now and then with a player that walks through everything.
