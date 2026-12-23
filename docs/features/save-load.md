# Save & Load

Save scenes as `.forge` files, auto-save to browser storage, and manage cloud projects.

## Overview
SpawnForge uses a JSON-based `.forge` file format for scene persistence. Scenes can be saved locally, auto-saved to browser storage, or stored in the cloud (with an account).

## Saving Scenes

### Editor UI
- **Ctrl+S** or click **Save** in the toolbar — downloads a `.forge` file
- Auto-save to browser storage happens on its own (see [Auto-Save](#auto-save))

### MCP Commands
```json
{"command": "save_scene", "params": {"name": "My Level"}}
{"command": "export_scene_data", "params": {}}
```

## Loading Scenes

### Editor UI
Click **Load** in the toolbar and select a `.forge` file.

**Scripts in a file start turned off.** Scripts run as you when you press Play and can use your tokens, and a file can come from anyone. If the file has scripts that were on, a notice says how many were turned off and offers to turn exactly those back on. Do that for your own backups, and for files from people you trust. Scenes that an AI assistant or a connected agent loads from JSON follow the same rule, without the offer: read them and turn on the ones you trust in the Scripts panel. If you use the offer while a game is running, the scripts turn on when it stops. Your cloud projects, recovery copies, checkpoints and scene switches keep their scripts as they were.

### MCP Commands
```json
{"command": "load_scene", "params": {"sceneData": "..."}}
```

## New Scene
Start fresh with a default scene:
```json
{"command": "new_scene", "params": {}}
```

## .forge File Format
The `.forge` file is a JSON document containing:
- Scene name and metadata
- All entities with their components (transforms, materials, lights, physics, audio, scripts, particles, etc.)
- Asset references
- Input bindings
- Environment settings
- Post-processing settings
- The project's dimension, 2D or 3D (see below)
- The scene's completion mode, when one has been chosen (see below)
- The scene's music arrangement
- The scene's game UI: the screens, widgets and theme made in the UI builder (see below)
- The scene's dialogue trees (see below)

### Project type (2D or 3D)
Whether the project is 2D or 3D. In 2D mode the engine renders through an orthographic 2D camera — the only camera sprites are visible through — and the editor shows the 2D inspector sections and the tilemap tools. It is set by the AI (`set_project_type`), by a generated game's brief, or by loading a 2D template.

It is stored as `metadata.projectType`, `"2d"` or `"3d"`, inside the `.forge` file. The engine writes it on every save from its own project-type state, and on every load applies the type the file states, so it travels with the scene everywhere the scene goes: the `.forge` download, auto-save, cloud save, scene switching, checkpoints, the publication snapshot a `/play` link serves, remixes, forks and the HTML/ZIP exports. A scene created inside a project (Scene Browser, the AI's `create_scene`, a generated game's first scene) states the project's current type from the start. After every load the engine reports the type now in force to the editor, so a reopened 2D project comes back with its 2D tools available without an AI turn (#10227).

**Rule for files without the key.** A file with no `metadata.projectType` — every scene saved before the key existed, at any `formatVersion`, and any scene written without one — does not change the project's type when it is loaded: the engine keeps whatever type the session is in, and reports that type. So switching to such a scene inside a 2D project keeps the project 2D, as does restoring an auto-save, restoring a checkpoint or importing an older `.forge` file mid-session. Opened cold — a fresh editor or `/play` session — the engine starts in 3D, so such a file comes up 3D, exactly as before the key existed; it gains the key on its next save. Opening a project in the editor always counts as a cold open, even when the tab's engine is still running from the previous project (the engine survives a client-side hop between projects): a project scene with no key is opened as 3D, never as the type the previous project left behind (#10374). A project created from the dashboard states `"3d"` from the start. (A 2D game published before the key existed therefore still plays in 3D until it is republished; tracked in #10368.) An explicit `null` counts as no key. A value that is not `"2d"` or `"3d"` is refused by the engine as an invalid scene file, in the same way as any other unknown value in the format; the type is never guessed from the entities. No `formatVersion` change: the key is optional, and a bump would be refused by every engine already deployed.

### Completion mode
How the game counts as complete: `win`, `endless`, `sandbox` or `narrative`. It is set from **Scene Settings → Completion mode** or by the AI (`set_completion_mode`, or a generated game's brief), and it decides whether **Play** and orchestrator verification require a win condition. Only `win` requires one; a win condition the scene does have is validated in every mode.

It is stored as an optional top-level `completionMode` key of the `.forge` file. The engine ignores the key, so it needs no `formatVersion` change, and every save path carries it: the `.forge` download, auto-save, cloud save, scene switching and checkpoints.

**Undo and redo.** Scene Settings has dedicated completion-mode Undo/Redo buttons. In-app AI uses `undo` or `redo` with `scope: "completion_mode"` to step the same history. Omitting the scope retains engine entity history; an empty completion-mode history returns an error without undoing an unrelated entity edit.

**Migration rule for older files.** A file with no `completionMode` key, at any `formatVersion`, is a `win` game. It opens in win mode, keeps the win-condition requirement it always had, and re-saves without gaining the key, so nothing is added and nothing is dropped. A value that is not one of the four modes is read as `win` and logged as a warning. The mode is never guessed from entity names.

### Game UI
The screens and theme made in the UI builder are stored in the top-level `gameUi` key, as a JSON string. The engine accepts the key but does not use it and always exports `null`, so the editor adds the UI to every save and reads it back on every load: the `.forge` download, auto-save, cloud save, scene switching and checkpoints. A file with no `gameUi`, or `null`, has no game UI, and opening it clears the screens of the scene that was open before. Each scene has its own UI.

Files can come from anyone, so the UI is checked on load. A widget without an id or a type, or a screen without an id, is left out and the editor says so. A value that could not be drawn becomes its default. Everything else is kept as it was, including fields this version does not know.

What scripts do to the UI during Play (`forge.ui`) is kept apart from what was authored. It is never saved, and it is dropped when Play stops. Once a script has changed the UI, edits made in the UI builder during that Play session are kept but appear in the game only after Stop.

### Dialogue
The dialogue trees are stored in the top-level `dialogue` key, as a JSON string: `{"version":1,"trees":{…}}`, by tree id. The engine ignores the key, so the editor adds the trees to every save and reads them back on every load: the `.forge` download, auto-save, cloud save, scene switching and checkpoints. Each scene has its own trees. A file with no `dialogue` key has none, and opening it clears the trees of the scene that was open before. Restoring a checkpoint made before scenes held dialogue clears them too.

**Who can see it.** People who remix or fork a published game get its dialogue with the rest of the scene. People who only play the game do not: the dialogue is not sent to them, because published games have no dialogue player yet. Exported HTML and ZIP games leave it out for the same reason.

**Dialogue made before this.** Dialogue used to be stored in the browser, under one key (`forge_dialogue_trees`) shared by every project. It is not added to any project by itself, because it can belong to any of them. While that key holds trees that are not in the open scene, the Dialogue Editor says how many "conversations from before" there are and lists them. Pick the ones to add to this scene, and repeat it in every scene that uses the conversation. They keep their ids, so scripts and triggers still find them. The browser key is never changed or removed, so the same tree can be added to any number of scenes and projects. **Hide in this project** puts the offer away; while no tree is selected, **Show conversations from before** brings it back.

Files can come from anyone, so the trees are checked on load. A tree that cannot be walked, or that is nested too deeply to be saved again, is left out and the editor says so. Text and links of the wrong type are repaired, and a tree whose id is not a plain identifier (letters, digits, `_` and `-`, at most 64) gets a new one.

What the game does to a tree's variables during Play, through action nodes or `forge.dialogue.setVariable`, lasts until Play stops. It is never saved. While the game runs, a dialogue keeps at most 1,000 items (`items`) and the latest 1,000 triggered events. Items past that are left out during Play only; the saved list is not changed.

## Auto-Save
While a project has unsaved edits, the editor keeps a recovery copy in the browser, at most 30 seconds old. If the tab closes before you save, the editor offers that copy when you open the project again. No copy is made during Play.

## Cloud Storage
With a SpawnForge account, scenes save to the cloud:
- Automatic cloud sync
- Access from any device
- Project dashboard for managing scenes

## Tips
- `.forge` files are human-readable JSON — you can inspect or edit them in a text editor
- Auto-save is browser-local — clearing browser data loses auto-saved work
- Save frequently to `.forge` files for reliable backups
- All entity state is preserved: transforms, materials, physics config, scripts, audio settings, particle settings, and more
- A reopened project can be played at once. Nothing has to be selected first for its scripts and win condition to work

## Related
- [Export](./export.md) — exporting as a playable game
- [Scene Management](./scene-management.md) — what's in a scene
