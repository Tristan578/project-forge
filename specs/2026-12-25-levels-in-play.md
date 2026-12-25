# Levels in Play (#10786)

`forge.scene.load("Level 2")` and `forge.scene.restart()` do what they say in the editor's Play, in a published game and in an exported one.

## What there is

- **Restart** stops the engine and plays again inside one session (`gameSession.ts`). It works in the editor and in the player on the branch of the game UI (#10763).
- **Load** in the editor plays the transition and opens nothing (`startSceneTransition`). The player says that it does not work: a published game holds one scene.
- The engine can open a scene during Play (`apply_scene_load`), but takes it for a scene that the author opened. It becomes the one that Stop restores and that a save stores, and the undo history is cleared.

## Why not "stop, open the other scene, play"

It is the shortest way, and it puts the author's work at risk. While Level 2 is open in Edit mode, autosave, the recovery copy and the Save button would store it as the scene the author has open. Undo history and selection are gone after Stop. Each of these needs a lock of its own, and a missed one loses a scene.

## Design

**Engine.** A new command `load_level { json }`, accepted only while a game runs or is paused. It checks the scene as `load_scene` does, and refuses it whole. Then it removes the objects of the running game and makes those of the level. The author's snapshot stays as it is, so a save during Play still stores the author's scene (#10615) and Stop puts it back, with history and selection.

The snapshot holds the objects and the audio buses. A level also replaces environment, ambient light, post-processing, quality, input bindings, assets, tilesets, the custom shader source, the name, and the 2D view. Before the first level these go into the snapshot too, Stop puts them back, and `apply_scene_export` reads them from there. `SCENE_FILE_PARTS` in the parity tests already demands an answer for each part.

A level of the other dimension (2D and 3D) is refused with a reason.

**Session.** `gameSession.ts` gets `load(name)`. It ends the scripts, sends `load_level`, and starts a run on the scene of the level. The host gives that scene. Scripts, components, cameras and tilemaps of a level are read from its file, as the player does (`readPlayDataFromSceneData`, `readSceneScripts`), and never written to the editor's store.

| | Next level | Restart |
|---|---|---|
| Objects, scripts, `forge.state` | from the level | from the current level |
| Menus and HUDs | those of the project, for this scene | the same |
| Score | kept | 0 |
| Health | from the level | from the level |

Keeping the score is the one thing that carries over; a script passes anything else on by itself. TO DECIDE: whether `forge.state` should carry over as well.

**Editor.** The scenes come from the project's list. The open one is taken as it is on the screen, unsaved changes included, because it is the snapshot. Reports of the engine about a level do not reach the stores that hold the author's scene.

**A scene that does not exist** is named in the script console, once, and the game goes on.

**Published and exported games** need all scenes that can be reached in what is published. That is a change to publishing, its size limits and the private data that is left out of a scene. It is a pull request of its own.

## Order

1. Engine: `load_level`, the wider snapshot, native tests, and an engine test that plays a level, saves during it, and compares the author's scene after Stop to the last digit.
2. Session and editor. Until 3, a published game goes on saying that it has one scene.
3. Published and exported games, with the same tests.

## Open questions

- `forge.state`: kept or not (above).
- Who publishes the other scenes, and whether a creator chooses them.
