---
"web": minor
"@project-forge/mcp-server": patch
---

"Modify Game" works. It could not read the answer of the AI, and it asked the AI for commands that do not exist. Its changes now run as the tools of the assistant do, so each object keeps its other values. Before you apply a plan, it names the objects that will be deleted and the changes that it cannot make; afterwards it says which changes were not made, and why. The assistant can also set up an input axis with a key for each direction.
