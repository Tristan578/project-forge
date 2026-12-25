---
"web": patch
---

The player no longer falls through the ground when a game starts. A player that is placed exactly on the ground, or partly inside it, is put on top of it before it moves.

- The collision shape of a flat Plane lies on its visible surface. Before, it stood half a unit above it, so the player floated and walked over coins.
- Ticking Physics on a Plane, or on a wide flat box or cylinder, makes a ground that stays in place instead of one that falls.
- Objects that arrive just after Play has started get their physics too, so an exported game no longer starts now and then with a player that walks through everything.
- An object or a player that a script, a teleporter or a respawn puts somewhere else arrives there, also past a wall. An object that was moving stops there.
