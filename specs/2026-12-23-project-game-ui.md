# One set of menus, HUDs and conversations per project

- **Issue:** #10571 (parent #9865). Owner decision, 2026-12-22.
- **Status:** approved direction; built on `feat/project-game-ui`, from `fix/save-dialogue`.
- **Replaces:** "each scene has its own" from #10558 and #10568.

"The set" below is all UI screens, the UI theme and all dialogue trees of a project.

## What a creator gets

- A menu, HUD or conversation is made once and is there in every scene. An edit or a delete applies everywhere.
- A new scene, a duplicate, a scene switch, a template or the AI never clears the set.
- Each screen has **Show in**: every scene (the default) or chosen scenes.
- Opening a file or a checkpoint that has a set of its own asks what to do. The default keeps everything.

## Decisions

### 1. The live stores are the set

`uiBuilderStore` and `dialogueStore` hold it. Loading a scene no longer touches them. Only these do: opening a project, restoring the recovery copy, and the author's choice in decision 5. Music, completion mode and prefab instances stay per scene.

### 2. The file format stays, with one new key

Every save still writes `gameUi` and `dialogue` into the scene file, so a file is complete by itself, and cloud saves, publishing, remixes and exports keep working. One key is new: `sceneId`, the scene's id in the project. The engine ignores it.

It is needed for two reasons:
- "Show in" stores scene ids. The list of scenes lives in the browser, so without the id in the file a screen limited to "Main" would be limited to nothing on another computer.
- The cloud holds only the scene that was open at the last save, and the browser can have moved on to another. Today the editor then stores the cloud's scene under the wrong name at the next switch. With the id it knows which one it opened.

An older version reads such a file as before.

### 3. The browser's scene list holds one set

`ProjectScenes.shared` = `{ gameUi?, dialogue? }`. `saveCurrentSceneData` moves the two keys out of the scene and into it, so the manual path, the AI's path and checkpoints all do the same. The key also marks the list as joined.

When a project opens, the file from the cloud decides. `shared` is not read then: what was never saved to the cloud is in the recovery copy, which the editor offers. Only the workspace without a project (`/dev`), which has no cloud file, takes its set from `shared`.

Opening a project now also fills the Scene Browser. It used to say "No scenes yet" until a scene was added.

### 4. Joining the old sets, once

On the first open with this version, the sets inside the browser's stored scenes are joined into the project's:
- Not there yet: added.
- The same id and the same content: one copy.
- The same id and different content: both are kept, the second under a new id. The scene it comes from is changed to use its own version (dialogue triggers, and tree ids in its scripts).
- **The game stays the same.** A screen shows only in the scene or scenes it was in. A screen that was in all of them shows in every scene. Without this, a main menu would appear over every level.
- The stored copy of the scene that is open is skipped when nothing in the list is newer than the cloud save: then it is an old version of the same scene, and joining it would bring back deleted screens.
- The theme of the open scene stays. Another scene's is used only if there is none.

A message says what was joined. The result counts as an unsaved change. After it, the copies are removed, so a screen deleted later cannot come back.

### 5. A file or checkpoint with a set of its own

No question when it has none, when the project has none (it is taken), or when they are the same. Otherwise the author chooses, before anything is loaded:

1. **Keep both** (default). Joined as in decision 4, except that a second version is named "… (from the file)".
2. **Keep only the project's.**
3. **Use only the file's / the checkpoint's.** For menus that broke since. This cannot be undone, and the dialog says so.

Cancel leaves everything as it is. The AI has the same three as a parameter (`menus`: `both`, `project`, `file`), with the same default, and its result says what happened.

Opening one's own backup: unchanged screens are recognised, and only what differs is kept twice. Opening it again adds nothing.

A screen in a foreign file that is limited to that file's scene is limited to the scene it is opened into. Scene ids that the project does not know are dropped.

The recovery copy is the project's own later state, so it replaces the set, unless the set was edited after the project was opened. Then both are kept.

A checkpoint holds one set. One from before is joined first. A restore that fails puts back the set, with its undo history.

### 6. "Show in" and scenes that change

`UIScreen.sceneIds`: `null` for every scene, or a list.
- Rename: nothing changes, because ids are stable.
- Duplicate: the copy shows the screens that its original shows.
- New scene: shows only screens set to every scene.
- Delete: a screen limited to that scene only does not start to appear everywhere. It shows nowhere, the editor says so at once, and its settings show a warning until another scene is chosen. The id stays, so restoring a checkpoint brings it back.

### 7. In Play

The screens as scripts changed them (a score, a hidden panel) stay for the whole Play session, also when the scene changes. Which screens show follows the open scene. A script cannot show a screen in a scene it is not set to show in. When two screens have the same name, a script gets the one that belongs to the open scene.

`forge.scene.load` today only plays a transition; it loads nothing. The rule above holds for when it does.

**Show on start** did nothing in the editor's Play, only in exported games. It is fixed here, because "Show in" means little for a menu that never shows.

### 8. Exports and published games

The scene inside carries the whole set and its `sceneId`. The exported game shows only the screens of its scene. Published pages draw no menus or dialogue yet; that is unchanged.

### 9. The AI

`create_ui_screen` and `update_ui_screen` take `scenes`: names or ids, or `"all"`. Lists and the context say where each screen shows. The descriptions of the scene, UI and dialogue tools say that the set belongs to the project.

### 10. Conversations from before (#10568)

Offered once per project instead of once per scene.

## Not in this issue

- The cloud stores one scene. The other scenes of a project exist only in the browser.
- Nothing reads **Show on key**.

## Tests

Through the real stores, export handler, scene loads, scene list and page: every rule above, each place that captures, restores or compares the set, and the refusals. One live-engine case: two scenes, a HUD made in the first, seen and edited in the second, saved, reloaded, still one set.
