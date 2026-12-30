# Levels in Play (#10786)

`forge.scene.load("Level 2")` and `forge.scene.restart()` do what they say in the editor's Play, in a published game and in an exported one.

## What there is

- **Restart** stops the engine and plays again inside one session (`gameSession.ts`). It works in the editor and in the player on the branch of the game UI (#10763).
- **Load** in the editor plays the transition and opens nothing (`startSceneTransition`). The player says that it does not work: a published game holds one scene.
- The engine can open a scene during Play (`apply_scene_load`), but takes it for a scene that the author opened. It becomes the one that Stop restores and that a save stores, and the undo history is cleared.

## Why not "stop, open the other scene, play"

It is the shortest way, and it puts the author's work at risk. While Level 2 is open in Edit mode, autosave, the recovery copy and the Save button would store it as the scene the author has open. Undo history and selection are gone after Stop. Each of these needs a lock of its own, and a missed one loses a scene.

## Design

**Engine.** `play` takes an optional `level`, the text of another scene. It is checked as `load_scene` checks it, and refused whole. In the frame of Play the engine takes the snapshot of the author's scene as always, and then puts the objects of the level in its place, before physics and the other systems of a game look at what there is (`core/level.rs`). So a level starts like any other game.

- The author's scene stays in the snapshot. A save during Play stores it (#10615), and Stop brings it back, with history and selection.
- Environment, ambient light, post-processing, quality, input bindings, assets, tilesets, the custom shader source and the name are kept in the snapshot too while a level runs. The zoom and the limits of the 2D view join them when #10695 is on main.
- To go on to the next level, or to start one again, the session sends `stop` and `play` with the level. It does so for a restart already. In between the author's scene is there for a frame or two, which the transition covers.

**Session** (`gameSession.ts`, on #10770). It gets `load(name)` and knows the level that runs. The host gives the scene of a level. Scripts, components, cameras and tilemaps of a level are read from its file, as the player does, and never written to the editor's store. In the editor `ui()`, `scripts()` and `valueOfCollectible` answer for the level that runs.

| | Next level, `forge.scene.load` | `forge.scene.restart` | "Restart game", "Play again", "Main menu" |
|---|---|---|---|
| Scene | the named one | the one that runs | the first one |
| Score | kept | 0 | 0 |
| `forge.state` | kept (see below) | empty | empty |
| HUDs that show on start | as they are | from the beginning | from the beginning |
| Menus, health, win | from the beginning | from the beginning | from the beginning |

- A load is accepted while a menu pauses the game, as a restart is. The new level plays.
- `host.restarting()` and `host.ready()` are used for a load too: the player needs a new, checked worker for each run.
- Two levels that load each other without end have the limit of quick restarts.
- A level of the other dimension (2D and 3D) is refused with a reason.
- A scene that does not exist is named in the script console, once, and the game goes on.

**Published and exported games** need all scenes that can be reached in what is published. That changes publishing, its size limits and what private data is left out. It is a pull request of its own.

## Order

1. Engine: `play` with a level, the wider snapshot, native tests.
2. Session and editor, with an engine test that plays two levels, saves during the second, and compares the author's scene after Stop to the last digit. Until 3, a published game goes on saying that it has one scene.
3. Published and exported games, with the same tests.

## Decided

- `forge.state` (#10593) is kept across a load, because without it a script cannot pass lives or items on. The worker sends it with `scene_load`, the session treats it as untrusted, with a limit on its size, and gives it to the next worker.

## To decide

- Which of the other scenes are published, and whether a creator chooses them.
