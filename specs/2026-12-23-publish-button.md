# The Publish button

**Status:** asked for by the lead on 2026-12-23 | **Issues:** #10653, #10651 | **Builds on:** #10600 (scenes in the cloud), #10628 (unsaved marks)

## What was wrong

Nothing in the editor opened the publish dialog. It also published the last save and not what was on the screen, asked for a "URL Slug", and refused to publish a game again because its own link was "taken".

## What happens now

1. **Publish** is in the bar at the top, in both layouts. It is off while the game runs, because the engine would export the running game. Without a project the dialog says how to get one, and to someone who is signed out it says so.
2. One click saves the project and then publishes that save. `lib/publishing/publishProject.ts` does both, for the dialog and for the assistant's `publish_game`.
3. The save is the same as with Ctrl+S (`lib/projects/saveOpenProject.ts`). What can come of it:

| Save | Then |
|---|---|
| Everything saved | Publish |
| There is a newer version | Ask which to keep. "Replace" saves again and goes on. "Cancel" publishes nothing |
| Partial, and the scene to publish is in it | Publish, and say afterwards what was left out |
| Partial, without the scene to publish | Stop with the reason |
| Failed | Stop with the reason |

4. The request has the number of the save. When another tab has saved since, the server refuses (409 `PROJECT_CHANGED`).
5. The game is the start scene (#10600). The dialog names it when another scene is open. A scene chosen there becomes the start scene before the save, so that the project in the cloud says the same as the game. If the save fails, it goes back.

## The link

It follows the title until the author types one. `check-slug` knows three answers: free, this game's own, or taken with a free one. A link that nobody typed is replaced by the free one, and otherwise it is offered. The server refuses to replace another published game of the same person (409 `LINK_TAKEN`). The link of a game that was taken down can be used again.

A game that is published already comes with its title, link, description and tags.

## What the link leaves out

The page of a published game has no scripts, sound, menus, HUDs or conversations yet. The dialog names those that this game has, before Publish can be pressed, and the assistant is told to say it. The list is `missingWhenPublished.ts`. `PUBLISHED_GAMES_TODAY` in `gameContents.ts` says what the page can do, and whoever teaches it more changes that.

## Holding back

Publish waits until the list of published games has arrived. Without it, a game that is published already would look new, and get a second link. When the plan is full, the dialog says so before it saves.

An edit and Publish in the same moment are in the game: the engine writes the export at the end of the frame, after every edit of that frame (#10628).

## Tests

- `publishProject.test.ts`: every outcome of the save.
- `cloudScenes.db.test.tsx`, "publishing": the editor, the real routes and a real Postgres.
- `PublishDialog.test.tsx`: the button, the link, and the end with Copy and Share.
- `e2e/tests/publish-and-play.spec.ts`: a creator publishes, and a stranger who is signed out opens the link and plays, with the real engine, server and database (engine journeys job).
- `e2e/tests/publish-button.spec.ts`: in a browser, from the toolbar to the link, wide and narrow. The engine and the server are replaced.
