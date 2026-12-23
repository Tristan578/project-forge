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
- Tilesets
- Input bindings
- Environment settings
- Post-processing settings
- The project's dimension, 2D or 3D (see below)
- The scene's completion mode, when one has been chosen (see below)
- The scene's music arrangement
- The scene's game UI: the screens, widgets and theme made in the UI builder (see below)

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

### Sprite animation and tilesets
A sprite's sheet, its animator and its animation state machine are saved with the entity, as `spriteSheetData`, `spriteAnimatorData` and `animationStateMachineData`. They are also kept when a delete is undone and when the entity is duplicated, arrayed or made from a prefab. Tilesets are saved in the top-level `tilesets` key by asset id, and opening a scene replaces the tilesets of the scene that was open before.

The file holds what you set up, not the moment you saved. The frame on screen and the state that a state machine has reached are not saved, so a reopened scene starts each animation from its first settings, as it does when you press Stop. What a script, the AI or the panel changes during Play is dropped on Stop.

The keys are optional and need no `formatVersion` change. A file saved before they existed opens as before, without sheets, animators, state machines or tilesets. The images are not in the file: a sheet or a tileset names its image by asset id. When the image is missing, the sprite or the tilemap is blank, and the tileset panel says that the image is not available. Its settings are kept.

A number too large for the engine is replaced by a usable one when a scene is loaded, and refused when it is set.

## Models, Images and Sounds
The scene names the files it uses by id. The files themselves are stored with the project when you import them, and loaded again when you open it. The Assets panel shows what is being stored or loaded, and what failed, with a button to try again.

- This covers models (`.glb`, or `.gltf` with everything inside it), textures, sprite sheets and tilesets (PNG, JPEG), sounds (MP3, WAV, OGG, FLAC) and skies (PNG). It does not matter if you picked, dropped, drew or generated the file, or if the AI assistant added it.
- Published games, remixes and downloaded `.forge` files do not carry the files yet.
- A file can be up to 50 MB, or 10 MB for a sky, and an image up to 8192 pixels on each side. All your files together can take 500 MB on Starter, 5 GB on Hobbyist, 25 GB on Creator and 100 GB on Pro. Generated files count too. The dialogs that generate say how much is in use, and warn when there may be no room for the result. A file that could not be stored stays in the tab, and the Assets panel lets you retry or download it.
- A file that was imported before files were stored is listed in the Assets panel. Import it again there, and it comes back everywhere it was used. Skies and tileset images from before then are not listed. Import those where you did the first time.
- Deleting a project deletes its files, and any game published from it. The dashboard asks first when people can play such a game. A project cannot be deleted while a game made from it is under review after reports.

Where the server is not set up to store files, the editor says that they will not survive a reload.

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

## Related
- [Export](./export.md) — exporting as a playable game
- [Scene Management](./scene-management.md) — what's in a scene
