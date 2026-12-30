---
"web": minor
"@project-forge/mcp-server": patch
---

The blocks of a visual script stay with the object. The graph editor kept them only while it was open, so they were gone when you came back, and it saved the code of the blocks before your last change. They are now saved with the script.

The assistant sees these blocks and connections, and can build a visual script or change yours. It used to be told that every object had an empty one. When it asks for a single block or connection to be added, which does not work yet, it is told so and how to do it. It was told that it had worked. A visual script without blocks is refused with the reason and no longer crashes.
