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

`uiBuilderStore` and `dialogueStore` hold it. Loading a scene no longer touches them. Only these do: opening a project, restoring the recovery copy, and the author's choice in decisions 4 and 5. Music, completion mode and prefab instances stay per scene.

### 2. The file format stays, with one new key

Every save still writes `gameUi` and `dialogue` into the scene file, so a file is complete by itself, and cloud saves, publishing, remixes and exports keep working. One key is new: `sceneId`, the scene's id in the project. The engine ignores it.

It is needed for two reasons:
- "Show in" stores scene ids. The list of scenes lives in the browser, so without the id in the file a screen limited to "Main" would be limited to nothing on another computer.
- The cloud holds only the scene that was open at the last save, and the browser can have moved on to another. Today the editor then stores the cloud's scene under the wrong name at the next switch. With the id it knows which one it opened.

An older version reads such a file as before.

### 3. The browser's scene list holds one set

`ProjectScenes.shared` = `{ gameUi?, dialogue? }`. `saveCurrentSceneData` moves the two keys out of the scene and into it, so the manual path, the AI's path and checkpoints all do the same.

When a project opens, the file from the cloud is the set, and nothing is added to it. `shared` is read in two places only: a checkpoint is a copy of the list and has its set there, and the workspace without a project (`/dev`) has no cloud file.

Opening a project now also fills the Scene Browser. It used to say "No scenes yet" until a scene was added.

A cloud file without a `sceneId` is from before. It is matched to the scene in the list with the same content. A name alone counts only for the scene that was open last, only when no other has it, and never for the engine's default name "Untitled". Otherwise the file becomes one more scene in the list, named "Main (from the cloud)" when there is a "Main". That can be a duplicate, but it never writes over another scene, and it is added once.

### 4. What scenes had of their own is offered, never joined

For a short time each scene had a set of its own. An earlier version of this branch joined those when a project was opened. Review showed three ways in which that lost work or brought back deleted screens, all for data that hardly anyone has. So:

- The old copies move out of the scenes into `ProjectScenes.earlierSets`, where leaving a scene does not erase them.
- The UI Builder and the Dialogue Editor offer what the project does not have, by scene, with **Add to this project** and **Not now**. A message on opening says so.
- Adding takes the path of "Keep both" below. The screens show in the scene they come from and in others that had the same one. If that scene was deleted, they show in every scene, and the offer says so.
- Adding is an unsaved edit. The copy stays stored, marked as added, until a cloud save that contains it is confirmed. When the tab is closed before, it is offered again.
- A conversation that gets a new id gets it in every scene that had the same one.
- When a project opens, whatever the cloud has as well is dropped from the copies. What cannot be read stays, and is reported once.
- "Not now" hides the offer in this project, with a way back. The copies stay stored.

### 5. A set that is not the project's

A file or a checkpoint can have one. There is no question when it has none, when the project has none (it is taken), or when a file has nothing that the project lacks. Otherwise the author chooses, before anything is loaded:

1. **Keep both** (default). What the project lacks is added. The same id with different content is kept as a second version, named "… (from the file)", "… (from the checkpoint)" or "… (recovered)". The project keeps its theme.
2. **Keep only the project's.**
3. **Use only the file's / the checkpoint's.** For menus that broke since. This cannot be undone, and the dialog says so.

The dialog names what would be added, and warns when two versions of a screen can show on top of each other. Cancel leaves everything as it is. The AI has the same three as a parameter (`menus`: `both`, `project`, `incoming`), with the same default, and its result says what happened.

**The scene goes on with its own version.** Dialogue triggers, `forge.dialogue` calls and ids that the editor made are changed to the second conversation's id. Any other text in a script is left alone, and the author is told to check. For screens nothing is rewritten in scripts, because a name like "HUD" can mean anything: the second version remembers, by scene, which screen it stands for (`UIScreen.standsFor`), and a script that asks for that one there gets the second, as long as the second shows in that scene. A file cannot bring this itself, except for what the project says already: otherwise a stranger's screen could take the place of the author's. The scene that the project was opened in does not get it from its own earlier copy either, because it uses the project's version. Its copy is marked when the project opens, so it does not matter which scene is open when the author adds it. Buttons of the incoming screens are changed to the new ids.

Opening one's own backup again adds nothing. A screen that the project has already goes on showing in the scene that the file is opened into. Each screen and conversation is compared as text once, so a file with thousands of them takes no time.

A screen in a foreign file that is limited to that file's scene is limited to the scene it is opened into. Scene ids that the project does not know are dropped.

**The recovery copy** is the project's own later state. It replaces the set and opens its own scene. Only when the author has really edited since opening, which saving does not reset, does the editor ask as above.

**A checkpoint** holds one set. One from before has a set in each scene: that of its open scene is the checkpoint's, and the others are offered. A restore that fails puts back the set, with its undo history.

### 6. "Show in" and scenes that change

`UIScreen.sceneIds`: `null` for every scene, or a list.
- Rename: nothing changes, because ids are stable.
- Back to every scene: the settings remember what was chosen before.
- A screen that is called a main menu gets a hint that one scene is usually enough.
- Duplicate: the copy shows the screens that its original shows.
- New scene: shows only screens set to every scene.
- Delete: a screen limited to that scene only does not start to appear everywhere. It shows nowhere, the editor says so at once, and its settings show a warning until another scene is chosen. The id stays, so restoring a checkpoint brings it back.

### 7. In Play

The screens as scripts changed them (a score, a hidden panel) stay for the whole Play session, also when the scene changes. Which screens show follows the open scene. A script cannot show a screen in a scene it is not set to show in. When two screens have the same name, a script gets the one that belongs to the open scene.

`forge.scene.load` today only plays a transition; it loads nothing. The rule above holds for when it does.

**Show on start** did nothing in the editor's Play, only in exported games. It is fixed here, because "Show in" means little for a menu that never shows.

### 8. Exports and published games

A game is one scene. What is published, remixed, forked or exported has only the screens that show in that scene, because the others are the author's own business. Conversations go along as a whole, because a script can start any of them. Published pages draw no menus or dialogue yet; that is unchanged.

### 9. The AI

`create_ui_screen` and `update_ui_screen` take `scenes`: names or ids, or `"all"`. Lists and the context say where each screen shows. The descriptions of the scene, UI and dialogue tools say that the set belongs to the project.

### 10. Conversations from before (#10568)

Offered once per project instead of once per scene.

## Not in this issue

- The cloud stores one scene. The other scenes of a project exist only in the browser. (Since then: `2026-12-23-project-scenes-in-the-cloud.md`.)
- Nothing reads **Show on key**.

## Tests

Through the real stores, export handler, scene loads, scene list and page: every rule above, each place that captures, restores or compares the set, and the refusals. One live-engine case: two scenes, a HUD made in the first, seen and edited in the second, saved, reloaded, still one set.
