# Levels in published and exported games (#10819)

`forge.scene.load` works in the editor's Play (#10817). A published game and an exported file hold one scene, so it says there that the game has only one. This is the other half.

## What there is

- `createGameSession` takes `levels` (find, enter, cover). Score, `forge.state`, restart, refusals and the limit for loops are in the session, for every host.
- Publishing stores one scene in `published_games.published_scene_data`. `/play` sends it in one answer of at most 4.4 MB, because Vercel ends a larger one.
- A project can have 200 scenes with 50 MB together. So the levels cannot travel in the first answer.

## Which scenes belong to the game

The start scene, and every scene that can be reached from it: a function of its own, `reachableScenes(start, project)`, used by the server, the publish dialog and the export.

- An enabled script with `forge.scene.load("Level 2")` reaches that scene. It is searched in the same way.
- A script that works the name out (`load("Level " + n)`, `load(next)`) can reach every scene of the project, so all belong to the game.
- A name that no scene has, an empty scene and a scene of the other dimension are left out, and the publish dialog says so.

No scene is published because it is in the project. The dialog lists the scenes that will be, before the creator publishes.

## Publishing

A new table, which only adds to the database:

`published_levels`: game id, position, scene id, name, scene data; unique by game and scene; deleted with the game.

- Each level goes through what the first scene goes through: `withOwnScreensOnly`, `makePlayerUi`, the 4.4 MB for one answer. Together they may have 25 MB and there may be 50 of them. The refusal names the scene that is too big.
- `commitPublication` replaces the levels in the same SQL statement that writes the game and raises its version. A game never has the levels of another version.
- The start scene stays where it is. A game with one scene is stored as it is today.
- Conversations belong to the project, so they are stored once, with the start scene, for all levels (#10650).
- R2 holds the start scene as today. Levels are only in Postgres at first, which is what counts when R2 is not there.

## `/play`

`GET /api/play/[userId]/[slug]` also sends the list of levels: id and name. `GET .../levels/[sceneId]?version=N` sends one.

- The same gate as the game itself (published, not held), `toPlayerScene`, `no-store`, the egress guard and a rate limit. It counts no play.
- When the game has been published again since, it answers 409. The visitor's game goes on in its level, and a load says "This game has been updated. Reload the page to go on."

The player's frame cannot ask our API, and that stays so. The page fetches the levels and gives them to the frame.

- After the game has started, the page loads the levels one after another, those that the scene names first. Not before: the first scene must not wait.
- A load of a level that is not there yet covers the game, says "Loading..." and waits. The page then loads that one first. After three failed attempts the game goes on where it was, and a message says that the level could not be loaded.
- Two new messages: `level` (page to frame: id, name, scene) and `level-wanted` (frame to page: id). The frame takes a level only when its id was in the list.

`levels.find` answers at once today. It may return a promise as well, which is a change in `gameSession.ts`:

- The game is covered and stands still while it waits, so the score and `forge.state` are both those of the call.
- `isLeaving` is set before the wait, so a second load or a restart by a script is ignored meanwhile. It is taken back when nothing comes.
- `attempt` is compared after the wait. After Stop or "Restart game" the answer does nothing.
- `isPlaying()` is asked again after the wait, and `mayStartAgain()` only then.
- A failed download is said to the visitor and can be tried again. Only a scene that the game does not have is refused for good.

## Exported games

All reachable scenes are in the export: in the page of a single HTML file, and as `levels/<id>.json` in the other formats, loaded when they are wanted. Each goes through the same clean-up as the first scene. Nothing waits for our servers.

## Remix and fork

A copy has only the start scene today. With levels that would be a broken game. The copy gets the project's list with all levels, each through `toRemixScene`, scripts off. This is a pull request of its own, and until it is in, the remix page says that only the first scene is copied.

## Order

1. `reachableScenes`, the table, publishing, and the list in the publish dialog.
2. The route for a level, the messages, and `levels` in `playedGame.ts`.
3. Exports, and the entry "Only one scene is exported" goes away.
4. Remix and fork.

It stands on #10794 and #10817.

## Tests

- `reachableScenes`: literal, computed, chains, circles, missing names, scripts that are off.
- The database: the levels change together with the version, a loser of two publications changes nothing, a held game gives no level, another person's scenes are never read.
- Private data: file names, prompts and screens of other scenes are in no level.
- The frame, in three browser engines: a level that is there, one that comes late, one that fails, one that was never announced.
- One game with two levels is won in the editor, on `/play` and in an exported file, in the real engine.

## To decide

- 25 MB and 50 levels for one game.
- Whether a creator can leave out a scene that a script reaches. Proposed: no, the game would break there.
