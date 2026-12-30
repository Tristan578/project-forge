---
"web": minor
"@project-forge/mcp-server": patch
---

"Modify Game" works, on every plan with AI, and on the desktop too: open it from the list of panels.

- It could not read the answer of the AI, and it asked for commands that do not exist. Its changes now run as the tools of the assistant do, so each object keeps its other values.
- It works in large scenes, and the AI sees the current values, so "faster" starts from the speed that is there.
- Before you apply a plan, it says in plain words what each step does, and names what will be deleted and what it cannot change. With "Selected", nothing else is touched, and with nothing selected it asks you to select something.
- Afterwards it says which changes were not made, and why. "Try again" keeps what you typed.
- Scripts are not changed here. Ask in the chat, which shows you the code first.

The assistant can also set up an input axis with a key for each direction.
