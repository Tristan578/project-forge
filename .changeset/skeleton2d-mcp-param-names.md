---
"web": patch
"@project-forge/mcp-server": patch
---

Five 2D skeleton tools now accept the parameters the MCP manifest publishes, so the AI assistant and MCP clients can use them as documented.

- `add_bone2d` takes `boneName`. The manifest said `name`, which the editor rejected.
- `create_skeletal_animation2d` takes `animName` and honours `duration` (default 1 second). The manifest said `name`, which the editor rejected, and the requested duration was ignored. The never-read `tracks` parameter is gone; add keyframes with `add_keyframe2d`.
- `add_keyframe2d` takes `time` in seconds, as documented, and keeps the requested `easing`. The editor used to demand an undocumented `frame` index, so every documented call failed.
- `update_bone2d` now applies `scale`, which it used to drop while reporting success.
- `play_skeletal_animation2d` no longer lists `loop`, `speed` and `crossfade`, which it never applied.
- `create_ik_chain2d` now lists `chainName`, the alias for `name` it already accepted.
- `add_keyframe2d` and `update_bone2d` now report an error for an animation or bone name that does not exist, instead of reporting success without changing anything.
- `create_ik_chain2d` now requires only `entityId` in its published schema, so MCP clients can send `chainName` instead of `name`, or `startBone` and `endBone` instead of `bones`. The editor still checks that one of each pair is present.

Skeletal animations made through the AI assistant or MCP are now saved with the project. `create_skeletal_animation2d` and `add_keyframe2d` used to change only the editor's in-memory copy, so a saved and reopened project lost them; they now go to the engine, which is what a save writes. The engine holds one skeletal animation per entity, so creating a new one replaces the old one, and the tool says which one it replaced. On load, the engine reports each restored animation back to the editor, so the inspector and the assistant see it again. `play_skeletal_animation2d` now plays the 2D skeletal animation; it used to send the 3D animation command, which did nothing for a 2D rig.
