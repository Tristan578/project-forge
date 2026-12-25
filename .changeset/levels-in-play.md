---
"web": patch
---

Levels work in the editor's Play: `forge.scene.load("Level 2")` plays another scene of the project, and the score and `forge.state` go on to it. A save during the game still stores the scene you have open, and Stop brings it back. While another scene plays, its name is in the toolbar.

A scene that you open now shows its own sky. Before, it kept the sky of the scene before it.

The sounds of a scene play after you change to it. Before, each was silent until you selected its object.
