---
"web": patch
---

A quick key tap or click now always counts. When a game ran slowly, a tap could begin and end between two frames, and scripts that ask `forge.input.isPressed` or `getAxis`, and the built-in character movement, missed it.
