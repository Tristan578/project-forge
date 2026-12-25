---
"web": minor
---

Exported games run in the same player as published games. Before, a file had a small copy of the script functions, so scripts that spawned or destroyed objects, changed colors, or used menus, 2D physics or the win state worked in Play and failed in the exported game.

- Menus, HUDs, conversations, score, health, winning and "Play again" work in every export format, from a server, and for a single HTML file also from a disk.
- A script that never ends no longer freezes the page. The game stops with a message.
- The export dialog says what this game uses that a file cannot do, such as leaderboards or sound.
- Names of uploaded files and prompts for generated assets are no longer in the exported game, and its scripts cannot reach other websites.
