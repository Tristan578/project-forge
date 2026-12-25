---
"web": minor
---

Exported games have all their levels. A file now contains every scene that a script opens with `forge.scene.load`, in each export format, and the score and `forge.state` go on from one to the next. Before, a game stayed in its first scene.

The export dialog says with which scene the game starts, which others are in it, and which scenes a script asks for that the project does not have. Scenes that no script opens stay out of the file.
