# Save & Load

Save scenes as `.forge` files, auto-save to browser storage, and manage cloud projects.

## Overview
SpawnForge uses a JSON-based `.forge` file format for scene persistence. Scenes can be saved locally, auto-saved to browser storage, or stored in the cloud (with an account).

## Saving Scenes

### Editor UI
- **Ctrl+S** (**Cmd+S** on a Mac) or click **Save** in the toolbar — saves the whole project to the cloud (see [Cloud Storage](#cloud-storage)). In the workspace without a project it downloads a `.forge` file
- Saving also takes the value that you are still typing, and code in the script and shader editors that you have not saved. During Play, script code is not saved: press Stop first
- Switching to another scene saves script code that you have not saved into the scene you leave. Opening a file or making a new scene drops it
- **Download as a file** in the toolbar — downloads the open scene as a `.forge` file. The project still counts as not saved
- Auto-save to browser storage happens on its own (see [Auto-Save](#auto-save))
- While a game runs or is paused, every save, publish and export stores the scene as it was before you pressed Play. Changes made during Play are not saved: not what the game moves, makes or deletes, and not your own changes to objects or to the audio mixer. Stop undoes them. Quality, environment, ambient light, input and post-processing settings are different: a change you make to them during Play stays, and is saved
- If you open another scene during Play, that scene is what is saved, and what Stop goes back to
- When AI builds a game, the open scene is stored in the project's scene list before the new scene takes its place. That is in this browser: save the project to have it in the cloud, too

### MCP Commands
```json
{"command": "save_scene", "params": {"name": "My Level"}}
{"command": "export_scene_data", "params": {}}
```

## Loading Scenes

### Editor UI
Click **Load** in the toolbar and select a `.forge` file.

**Scripts in a file start turned off.** Scripts run as you when you press Play and can use your tokens, and a file can come from anyone. If the file has scripts that were on, a notice says how many were turned off and offers to turn exactly those back on. Do that for your own backups, and for files from people you trust. Scenes that the AI assistant loads from JSON follow the same rule, without the offer: read them and turn on the ones you trust in the Scripts panel. If you use the offer while a game is running, the scripts turn on when it stops. Your cloud projects, recovery copies, checkpoints and scene switches keep their scripts as they were.

### AI assistant
The assistant in the editor can load scene JSON, after you approve it. An agent connected over MCP cannot, because a scene file can hold scripts.
```json
{"command": "load_scene", "params": {"json": "..."}}
```

## New Scene
Start fresh with a default scene, which also has the default audio mixer:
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
- The audio mixer: the buses with their volume, mute, solo and effects
- The project's game UI: the screens, widgets and theme made in the UI builder (see below)
- The project's dialogue trees (see below)
- The scene's id in the project, `sceneId`

### Project type (2D or 3D)
Whether the project is 2D or 3D. In 2D mode the engine renders through an orthographic 2D camera — the only camera sprites are visible through — and the editor shows the 2D inspector sections and the tilemap tools. It is set by the AI (`set_project_type`), by a generated game's brief, or by loading a 2D template.

It is stored as `metadata.projectType`, `"2d"` or `"3d"`, inside the `.forge` file. The engine writes it on every save from its own project-type state, and on every load applies the type the file states, so it travels with the scene everywhere the scene goes: the `.forge` download, auto-save, cloud save, scene switching, checkpoints, the publication snapshot a `/play` link serves, remixes, forks and the HTML/ZIP exports. A scene created inside a project (Scene Browser, the AI's `create_scene`, a generated game's first scene) states the project's current type from the start. After every load the engine reports the type now in force to the editor, so a reopened 2D project comes back with its 2D tools available without an AI turn (#10227).

**Rule for files without the key.** A file with no `metadata.projectType` — every scene saved before the key existed, at any `formatVersion`, and any scene written without one — does not change the project's type when it is loaded: the engine keeps whatever type the session is in, and reports that type. So switching to such a scene inside a 2D project keeps the project 2D, as does restoring an auto-save, restoring a checkpoint or importing an older `.forge` file mid-session. Opened cold — a fresh editor or `/play` session — the engine starts in 3D, so such a file comes up 3D, exactly as before the key existed; it gains the key on its next save. Opening a project in the editor always counts as a cold open, even when the tab's engine is still running from the previous project (the engine survives a client-side hop between projects): a project scene with no key is opened as 3D, never as the type the previous project left behind (#10374). A project created from the dashboard states `"3d"` from the start. (A 2D game published before the key existed therefore still plays in 3D until it is republished; tracked in #10368.) An explicit `null` counts as no key. A value that is not `"2d"` or `"3d"` is refused by the engine as an invalid scene file, in the same way as any other unknown value in the format; the type is never guessed from the entities. No `formatVersion` change: the key is optional, and a bump would be refused by every engine already deployed.

### Completion mode
How the game counts as complete: `win`, `endless`, `sandbox` or `narrative`. It is set from **Scene Settings → Completion mode** or by the AI (`set_completion_mode`, or a generated game's brief), and it decides whether **Play** and orchestrator verification require a win condition. Only `win` requires one; a win condition the scene does have is validated in every mode.

It is stored as an optional top-level `completionMode` key of the `.forge` file. The engine ignores the key, so it needs no `formatVersion` change, and every save path carries it: the `.forge` download, auto-save, cloud save, scene switching and checkpoints.

**Undo and redo.** Scene Settings has dedicated completion-mode Undo/Redo buttons. In-app AI uses `undo` or `redo` with `scope: "completion_mode"` to step the same history. Omitting the scope retains engine entity history; an empty completion-mode history returns an error without undoing an unrelated entity edit.

**Migration rule for older files.** A file with no `completionMode` key, at any `formatVersion`, is a `win` game. It opens in win mode, keeps the win-condition requirement it always had, and re-saves without gaining the key, so nothing is added and nothing is dropped. A value that is not one of the four modes is read as `win` and logged as a warning. The mode is never guessed from entity names.

### Menus, HUDs and dialogue belong to the project
All scenes of a project share one set of screens, one UI theme and one set of dialogue trees. Every save writes the whole set into the scene file, so a file is complete by itself. Switching to another scene, making or copying one, or loading a template does not change the set.

**Opening something with a set of its own.** When a `.forge` file or a checkpoint has screens or conversations that differ from the project's, the editor asks before it opens anything:

- **Keep both** (default): adds what your project does not have. Where the two differ, the second version gets "(from the file)" or "(from the checkpoint)" in its name, and the scene from the file goes on using it. Your project keeps its theme. Two versions of a HUD can show on top of each other: delete one, or change **Show in**.
- **Keep only the project's.**
- **Use only the file's** (or the checkpoint's): replaces the project's in every scene. Choose this to go back to how menus were. It cannot be undone.

There is no question when the project has none yet, or when a file has nothing that the project lacks. A file without any never clears the project's. The AI's `load_scene` and `restore_checkpoint` have the same choice, `menus`: `both`, `project` or `incoming`.

A second version of a screen takes the place of the first in the scripts of the scene it came with. A file cannot bring that along, because anyone could have made it. So if you open a backup of your own in a new project, scripts that ask for "HUD" get the first one there. Name the second one in the script instead.

After a crash, the recovery copy brings back the menus and conversations as they were. If you have already changed some since you opened the project, the editor asks the same question.

**Projects from before.** For a short time each scene had a set of its own. Opening a project adds none of them. The UI Builder and the Dialogue Editor list what other scenes in this browser still have and your project does not. **Add to this project** adds a scene's. Its screens show only in that scene, and in others that had the same one, or in every scene if its scene was deleted. The copy stays in this browser until the project is saved to the cloud. **Not now** hides the list, and nothing is deleted.

The screens of the scene that was open at the last save are the project's now, so they show in every scene. Change **Show in** for those that should not, such as a main menu.

If the editor cannot tell which of your scenes the one from the cloud is, it adds it to the list as one more, for example "Main (from the cloud)", and says so. Compare the two, and delete the one that you do not need.

**Who gets them.** A published game, a remix, a fork and an export are one scene. They have only the screens that show in it. Conversations are not sorted by scene, because a script can start any of them. So people who remix or fork a published game get all conversations of the project, and its data has them, although the game page does not show them yet. HTML and ZIP exports leave them out, because they have no dialogue player yet. Do not keep secrets in a conversation.

**The scene's id.** `sceneId` tells the editor which scene of the project a file is, because a screen can be limited to chosen scenes. The engine ignores it.

### Game UI
The screens and theme made in the UI builder are stored in the top-level `gameUi` key, as a JSON string. The engine accepts the key but does not use it and always exports `null`, so the editor adds the UI to every save and reads it back on every load: the `.forge` download, auto-save, cloud save and checkpoints. A file with no `gameUi`, or `null`, has no game UI.

A screen shows in every scene, unless **Show in** in its settings names some. It is stored as `sceneIds`, a list of scene ids, or `null` for every scene. If all of them were deleted, the screen shows nowhere until you choose again.

Files can come from anyone, so the UI is checked on load. A widget without an id or a type, or a screen without an id, is left out and the editor says so. A value that could not be drawn becomes its default. Everything else is kept as it was, including fields this version does not know.

What scripts do to the UI during Play (`forge.ui`) is kept apart from what was authored. It is never saved, and it is dropped when Play stops. Once a script has changed the UI, edits made in the UI builder during that Play session are kept but appear in the game only after Stop.

### Sprite animation and tilesets
A sprite's sheet, its animator and its animation state machine are saved with the entity, as `spriteSheetData`, `spriteAnimatorData` and `animationStateMachineData`. They are also kept when a delete is undone and when the entity is duplicated, arrayed or made from a prefab. Tilesets are saved in the top-level `tilesets` key by asset id, and opening a scene replaces the tilesets of the scene that was open before.

The file holds what you set up, not the moment you saved. The frame on screen and the state that a state machine has reached are not saved, so a reopened scene starts each animation from its first settings, as it does when you press Stop. What a script, the AI or the panel changes during Play is dropped on Stop.

The keys are optional and need no `formatVersion` change. A file saved before they existed opens as before, without sheets, animators, state machines or tilesets. The images are not in the file: a sheet or a tileset names its image by asset id. When the image is missing, the sprite or the tilemap is blank, and the tileset panel says that the image is not available. Its settings are kept.

A number too large for the engine is replaced by a usable one when a scene is loaded, and refused when it is set.

## Models and Textures
The scene names its models and textures by id. The files themselves are stored with the project when you import them, and loaded again when you open it. The Assets panel shows what is being stored or loaded, and what failed, with a button to try again.

- This covers models (`.glb`, or `.gltf` with everything inside it) and textures (PNG, JPEG) imported in the Assets panel, the material inspector or the sprite inspector.
- Sounds, custom skyboxes, generated files, sprite sheets and tileset images are not stored yet. They are gone after a reload.
- Published games, remixes and downloaded `.forge` files do not carry the files yet.
- A file can be up to 50 MB, and an image up to 8192 pixels on each side. All your files together can take 500 MB on Starter, 5 GB on Hobbyist, 25 GB on Creator and 100 GB on Pro.
- A file that was imported before files were stored is listed in the Assets panel. Import it again there, and it comes back everywhere it was used.
- Deleting a project deletes its files, and any game published from it. The dashboard asks first when people can play such a game. A project cannot be deleted while a game made from it is under review after reports.

Where the server is not set up to store files, the editor says that they will not survive a reload.

### Dialogue
The dialogue trees are stored in the top-level `dialogue` key, as a JSON string: `{"version":1,"trees":{…}}`, by tree id. The engine ignores the key, so the editor adds the trees to every save and reads them back on every load: the `.forge` download, auto-save, cloud save and checkpoints. A file with no `dialogue` key has none.

**Who can see it.** See "Who gets them" above.

**Dialogue made before this.** Dialogue used to be stored in the browser, under one key (`forge_dialogue_trees`) shared by every project. It is not added to any project by itself, because it can belong to any of them. While that key holds trees that are not in the open project, the Dialogue Editor says how many "conversations from before" there are and lists them. Pick the ones to add to this project. They keep their ids, so scripts and triggers still find them. The browser key is never changed or removed, so the same tree can be added to any number of projects. **Hide in this project** puts the offer away; while no tree is selected, **Show conversations from before** brings it back.

Files can come from anyone, so the trees are checked on load. A tree that cannot be walked, or that is nested too deeply to be saved again, is left out and the editor says so. Text and links of the wrong type are repaired, and a tree whose id is not a plain identifier (letters, digits, `_` and `-`, at most 64) gets a new one.

What the game does to a tree's variables during Play, through action nodes or `forge.dialogue.setVariable`, lasts until Play stops. It is never saved. While the game runs, a dialogue keeps at most 1,000 items (`items`) and the latest 1,000 triggered events. Items past that are left out during Play only; the saved list is not changed.

## Auto-Save
While a project has unsaved edits, the editor keeps a recovery copy in the browser, at most 30 seconds old. If the tab closes before you save, the editor offers that copy when you open the project again. No copy is made during Play. The last one can miss what you changed in the seconds before Play.

## Cloud Storage
With a SpawnForge account, projects are stored in the cloud. **Save** (Ctrl+S) stores the whole project: all its scenes, with their names, their order and the start scene, and its menus and conversations. Opening the project on another computer brings all of it back.

- **Save to be safe.** Nothing is sent to the cloud by itself. Scenes that you edited and did not save are only in this browser.
- **All or nothing.** If a save fails, what was stored before is unchanged, and the editor says why. Two exceptions store only the open scene, and the editor tells you: when this browser has no room for the list of scenes, and while SpawnForge is being updated.
- **Limits.** A project can have 200 scenes. The open scene, together with the project's menus and conversations, can be up to about 4.4 MB, and so can each other scene. All scenes together can be up to 50 MB. The editor says which limit was hit, and names a scene that is too big.
- **Storage.** A free account can store 100 MB of scenes in all its projects together. A paid plan has 100 MB for each project. Versions that you replaced in the last hour can count, too.
- **Unsaved changes.** An asterisk (*) next to the scene's name means that the cloud lacks something. It is there again when you close the project without saving and open it later. Changes to the list of scenes count, such as a new scene or another start scene.

**Projects from before.** The cloud used to store only the scene that was open. The others are still in the browser where you made them. Open the project there and save it once. The editor names the scenes that are only in this browser, and tells you when all scenes are in the cloud.

**Two tabs or computers.** If the project was saved somewhere else after you opened it, a save asks first:

- **Open the newer version** reloads the page. Your own version of the scene stays in this browser.
- **Replace it with mine** saves your version over it. What was changed there can be lost, and this cannot be undone.

Until you decide, an older tab cannot switch, add or delete scenes, because all tabs share the browser's list. Save in that tab before you reload it: a reload can lose its latest changes.

If an old tab says that the project could not be saved, reload it: it can be from before this change.

**During Play or Pause.** Opening another scene, or a new one, ends the game after the engine accepts the scene. You are then in the new scene, ready to edit. If the engine refuses the scene, the current game keeps running. This is the same for the Scene Browser, a file, a template and the assistant. When the assistant replaces a playing or paused scene with new objects, keep the editor tab visible so it can finish. A hidden tab refuses a new replacement request before clearing anything. If you switch tabs after the engine has accepted the replacement, it waits for the editor to return before continuing. If the remote MCP command times out in the meantime, check the scene before retrying.

**Only in this browser.** The Scene Browser lists versions of scenes that this browser has and the project does not, for example after you opened a newer version. **Add as a scene** puts one into the project, next to the others. **Delete** removes it for good. Nothing is added or deleted by itself.

**When the browser is full.** The project still opens. If this browser holds another version of a scene and there is no room to keep both, the editor says so and replaces neither. You cannot go to another scene until there is room, and saves leave that version out. In the Scene Browser you can **Download** it, delete old checkpoints to free up space, and **Try again**.

**Publishing.** A published game is one scene: the start scene, as you last saved it to the cloud. The publish dialog names it, and you can choose another there, which becomes the start scene when you publish. The others are not part of the game. In a project from before, the scene that is published now becomes the start scene.

## Tips
- `.forge` files are human-readable JSON — you can inspect or edit them in a text editor
- Auto-save is browser-local — clearing browser data loses auto-saved work
- Save frequently to `.forge` files for reliable backups
- All entity state is preserved: transforms, materials, physics config, scripts, audio settings, particle settings, and more
- A reopened project can be played at once. Nothing has to be selected first for its scripts and win condition to work

## Related
- [Export](./export.md) — exporting as a playable game
- [Scene Management](./scene-management.md) — what's in a scene
