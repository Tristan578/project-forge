---
"web": patch
"@project-forge/mcp-server": patch
---

The assistant's requests now take effect as asked. Many tools published a parameter under a name that the editor did not read, so the value was dropped while the tool reported success.

- Moving an object in the hierarchy keeps the requested position (`insertIndex`), and an object can be moved to the top level.
- Material roughness, the rotation of the sky light, the skybox brightness and rotation, and every setting of the game camera are applied.
- Adaptive music can be set up from the published description of the tool.
- A single particle or post-processing value can be changed; the engine used to refuse the incomplete set. This also makes the fields of the particle inspector work.
- Forces reach the engine while the game plays, and the tool says so when the game is not playing.
- Terrain takes a name and position, combined shapes take a name, animation clips take a speed and autoplay, and selecting can add to the selection.
- Asking for the physics, joint, particles or animation of an object that is not selected is refused, instead of answered with the values of the selected one.
- Changing to an existing skin of a 2D skeleton keeps what is attached to it.

Parameters that never did anything are no longer published. A test compares the parameter names of every tool with what its handler reads.
