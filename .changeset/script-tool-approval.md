---
"web": patch
---

The AI now asks before every action that can turn a script on, not only before `set_script`. That adds creating a script, applying a script template, attaching a library script, setting a visual script, configuring game mechanics and setting up a character. The question says on which object the script goes and that it runs when you press Play. For a library script it also shows the code.

An external agent connected over MCP can no longer use `configure_game_mechanics` or `load_scene`, because both can carry a script. The connection dialog already said that such an agent cannot author scripts.
