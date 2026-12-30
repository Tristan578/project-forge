---
"web": patch
---

The AI now asks before every tool that puts a script on an object, not only before `set_script`. That adds creating a script, applying a script template, attaching a library script, setting a visual script, configuring game mechanics and setting up a character. The question says on which object the script goes and that it runs when you press Play. You see the code itself, also the code made from a visual script, and the code you saw is what runs: if a library script changes in the meantime, it is not added. Duplicating, undo and redo can still bring back a script that is already in your scene.

An external agent connected over MCP can no longer use `configure_game_mechanics` or `load_scene`, because both can carry a script. The connection dialog already said that such an agent cannot author scripts.

A visual script that would take forever to compile is refused with a message instead of freezing the tab.
