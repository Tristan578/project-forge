---
"web": minor
"@project-forge/mcp-server": minor
---

The assistant does what you ask of it in many places where nothing happened, or where the wrong object changed.

- "Move it to 3, 1, 0", "turn it by 90 degrees" and "make it bigger" work. The editor refused the way the assistant sends them.
- "Make it rougher", "blur the background", "raise the camera", "a brighter sky" and "put it second in the list" take effect. The assistant was told that they had.
- "Make the tree green" changes only the colour of the tree, also when another object is selected. It used to give the tree the other values of the selected object. This holds for materials, lights and particle effects, and styles no longer reset the materials of a scene.
- The assistant can read the physics, joint, particles and animation of any object, not only of the selected one, and is told when an object has none.
- Ambient occlusion, depth of field and motion blur can be turned off again.
- The sliders of the particle inspector work.
- Forces push objects while the game plays, and the assistant is told when an object has no physics.
- Adaptive music, scene transitions, UI screen transitions and 2D camera limits can be set up as described.
- While the editor tab is in the background, the assistant says that a change shows once you come back, and no longer that it failed.
- Replacing the model of an object asks for your approval first.
- A physics change to an object without physics is refused with the reason. It was reported as done and changed nothing.

A value that a tool does not know is now named in the answer to the assistant instead of being dropped without a word. Tests run every tool with a call as published, and look for values of another object.

A tool that is asked to change an object that does not exist says so, for every tool that names an object. Many of them reported that all went well.
