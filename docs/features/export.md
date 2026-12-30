---
lastVerified: 2026-03-15
relatedCommands: [export_game, get_export_status]
relatedFiles: [web/src/lib/export/zipExporter.ts, web/src/lib/export/gameTemplate.ts, web/src/player/exported/main.ts, web/src/components/editor/ExportDialog.tsx]
---

# Export

Export your game as a standalone HTML file that runs in any browser.

## Overview
The Export system packages the open scene with its scripts, menus and a lightweight engine. As a **single HTML file** the game runs on its own, also from a disk. As a **ZIP**, **PWA** or **Embed** it is several files, which need a web server.

## Exporting

### Editor UI
1. Click **Export** in the toolbar
2. The Export Dialog opens with options:
   - **Title** — game title shown in the browser tab
   - **Width / Height** — canvas resolution
3. Click **Export** — a standalone `.html` file downloads

### MCP Commands
```json
{"command": "export_game", "params": {"title": "My Game", "width": 1280, "height": 720}}
{"command": "get_export_status", "params": {}}
```

## What's Included
- Scene entities and their full component data
- Scripts, menus and HUDs. They run in the same player as published games
- Physics configuration
- Input bindings
- Environment and post-processing settings
- Lightweight WASM runtime (stripped of editor systems)

## Runtime vs Editor
The exported game uses a **runtime build** of the engine:
- No selection, gizmos, or inspector
- No undo/redo or debug visualization
- No scene hierarchy panel
- Physics, scripts, input, menus and HUDs work as in Play
- Sound, conversations and other scenes of the project do not work in an exported game yet
- `forge.ai`, `forge.asset`, `forge.leaderboard` and `forge.multiplayer` need our servers, so they are not available. A script that calls them gets an error with the reason
- Significantly smaller than the editor WASM binary

## Tips
- Test your game in **Play mode** first. The export dialog lists what this game uses that an exported game cannot do yet
- Large textures increase the HTML file size — optimize images before importing
- Names of uploaded files and prompts for generated assets are not in the exported game. The names of objects and the text of scripts are
- An exported game cannot load anything from other websites
- Most of the file is the engine, which is in it twice, for WebGPU and for WebGL2. It is packed, and the export dialog says how large the file will be. Playing a single HTML file needs Chrome 80, Firefox 113, Safari 16.4 or newer to unpack it

## Related
- [Save & Load](./save-load.md) — saving the editable scene
- [Scripting](./scripting.md) — game logic that runs in exports
- [Physics](./physics.md) — physics in the runtime
- [Audio](./audio.md) — sounds in the editor; exported games are silent for now
