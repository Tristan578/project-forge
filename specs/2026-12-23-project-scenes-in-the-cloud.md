# Every scene of a project in the cloud

- **Issue:** #10600 (P0). Related: #10571 (one set of menus and conversations), #10565 (project files), #10593 (what carries over between scenes).
- **Status:** built on `feat/cloud-scenes`, from `feat/project-game-ui`.

## The problem

A cloud save stores the scene that is open. The others exist only in the browser where they were made. On another computer they are missing, and nothing says so.

## What a creator gets

- A cloud save stores all scenes, with their names, order and start scene. Opening the project anywhere brings them back.
- A save either succeeds as a whole or changes nothing. The editor says why it failed, and names the scene if one is too big.
- When the project was saved somewhere else in the meantime, the editor asks before it replaces anything.
- What a browser has and the cloud does not is offered in the Scene Browser. It is never added, replaced or deleted by itself.

## Decisions

### 1. The open scene stays in `projects.scene_data`

It is a complete file with the menus and conversations, as today. A record of its own for them would be cleaner, but then everything that reads `scene_data` would have to change, and older versions of the editor would lose the menus. Publishing, remixes, forks, the project list and older versions of the editor go on reading it. There is one authoritative copy of the set.

### 2. All scenes get a table, one row for each version

`project_scenes(project_id, version, data, byte_size, stored_at)`. `version` is the SHA-256 of the content, worked out again by the server, and a row never changes. `projects.scenes` (jsonb) is the list: `{ saveId, openId, savedAt, items: [{ id, name, isStart, version }] }` in order. `version` is `null` for a scene that is still empty.

The open scene is stored here, too, without the menus and conversations. `scene_data` stays the one that counts for it. The copy is for a server from before (decision 5). Its last version goes at once when the next is saved, so it takes the space of one.

One document for everything was the alternative. Vercel accepts requests up to 4.5 MB, so a project of a few big levels could no longer be saved at all, and each save would send every level.

### 3. A save has two steps

1. Send each scene that the cloud does not have, in a request of its own.
2. Send the open scene and the list. One SQL statement checks the version of the project and that every listed scene is there, and then replaces both.

If step 1 fails, or the tab is closed in between, the project is as it was. Rows that no list names are deleted by a later save, a day after they were *stored*. There is no time to get a replaced version back: one that was stored last week goes with the save that replaces it.

An unchanged scene is not sent again. The browser remembers what the cloud has.

One scene still has to fit into one request, as today.

**Limits**, checked by the server. The message says which one was hit.

- 200 scenes in a project.
- 4.4 MB for one scene.
- 50 MB for all scenes in the list. A content counts as often as it is listed, because a browser that opens the project holds each scene.
- 100 MB stored, with versions that no list names: in all projects together for a free account, and for each project on a paid plan. Uploads without a save cannot fill the database: when it is full, such versions are removed after an hour. Uploads and saves of one person wait for each other, so that two at once cannot both take the last room, and a save cannot list a version that is being removed. Someone who is over the limit after a change of plan can still save what does not add to it.
- No NUL characters and no half emoji, which the database refuses. The message names the scene and the object.
- 240 uploads in a minute.

### 4. A save never replaces a newer one silently

`projects.save_revision` counts the saves of scenes. A tab remembers the number that it opened, in memory, because two tabs share the browser's storage. If the number is another one at the save, the server answers 409 and the editor asks:

- **Open the newer version.** The browser's own versions stay, and are offered (decision 6).
- **Replace it with mine.**
- **Cancel.**

The dialog says when the newer version was saved.

**Two tabs** share the browser's list of scenes, but each has a version of the project of its own. The list says which save it is based on (`basedOn`). A tab that is based on another one can neither read nor change it: it cannot switch, add, copy, rename or delete scenes, by hand or through the AI, and says why. This is checked in `sceneManager`, where every change goes through (`sceneListTab.ts`). A save changes the list only after the server has accepted it. A tab that was refused, and opens the newer version, puts its own scene aside (decision 6).

Tabs that are based on the same save can both change the list. Each knows which scene it has open, whatever the other one has. When one stores its scene over a version that it has not seen, that one is put aside first. When it has only looked at the scene, the stored version stays instead. Contents are compared without the order of keys and entities, which the database and the engine change.

The number never goes down: an answer that arrives after another tab's newer save changes nothing in the list.

A save whose answer got lost is recognised by its `saveId`, so the author is not asked about their own save. Saves of one tab run one after another.

### 5. Older versions of the editor

- A project from before has no list. Its first save from the browser that has its scenes sends them all, and says so once.
- Older tabs can go on saving a project that has no list. Once it has one, their save is refused. Such a tab does not know whether it replaces something newer, and it would leave the list and the open scene in disagreement. The answer is 409, which such a tab shows as "Cloud save error". Its last export stays in the browser's storage.
- **An older server**, after a rollback or while a release is rolling out, knows only `scene_data`. It can put another scene there, and does not count the save. When the project is opened, `scene_data` counts for the scene that it holds, whatever the list says. `savedAt` shows such a save when an open tab wants to replace it. The scene that was open before has its row, so it is not lost. What such a server itself saves over is gone, as it always was. An open tab is asked before it replaces what an older server has saved. In a project that has no list yet, `updatedAt` alone shows it. A rename from the dashboard looks the same, so the author can be asked once without need.
- **A scene that the list lacks** can come from such a server, too. It is added to the list on opening, as one more scene, and to the cloud's with the next save.
- **A page of the new version that an older server answers** says that only the open scene was saved, and keeps the unsaved mark.
- The migration only adds: two columns and a table. It has the next free number on its branch. Whichever of this and #10565 is merged second regenerates its own.

### 6. Opening a project

The browser's list says which save it is based on. Next to it, the browser notes the versions of all scenes at that save, to tell which ones were changed since.

- **The list is based on the cloud's save:** the browser's list is the project with later edits. It is used as it is.
- **It is based on another one, or there is none:** the cloud's list is the project. A scene here that was changed since the note, or that the cloud lacks, is put aside.
- **No list in the cloud:** the browser's list is used, as before.
- The open scene always comes from the cloud. If the browser has another version of it, changed since the last save, that is put aside too.

What is put aside is shown in the Scene Browser under "Only in this browser", with **Add as a scene** and **Delete**. A message on opening says so.

**Scene ids** come from the cloud's list. Two browsers with lists from before have other ids for the same scene. The first one that saves decides. In the other one, scenes with other content are offered, and keep their id when they are added, so that "Show in" and the menus that they had find them.

**Menus and conversations** that gave way to a newer save are offered like those from before #10571, as "Your earlier version".

**A recovery copy** is put aside, too, when the project was saved elsewhere since. Restoring it would put old menus and an old scene in the place of newer ones.

**Deleting a scene** does not change where screens show. The editor says when one shows nowhere now, and the author decides.

All scenes are loaded before the editor opens. If one cannot be loaded, the project does not open, and can be opened again. If they do not fit into the browser's storage, only the open scene can be edited there. The editor says so, and a save leaves the others in the cloud as they are, and says that, too.

If there is no room to put another version of the open scene aside, the project opens all the same, because the work in the cloud must not be locked. That version stays in the list, and no switch or save replaces it. The author cannot leave the scene until there is room. The Scene Browser says so, and offers to download that version and to try again after freeing up space. Each save says that it leaves it out.

In a project from before, only times could tell which version of the open scene is later, and clocks can be wrong. So the browser's version is offered whenever it differs.

A project from before says once, when it is opened, which scenes are only in this browser.

**The unsaved mark** is set again on opening when the browser's list differs from the cloud's in content, names, order or start scene, and in a project from before as long as it has several scenes that the cloud lacks.

Only full storage is called that. If the list cannot be opened for another reason, the editor says so, and the cloud's list stays as it is.

### 7. Publishing

A published game stays one scene, because `forge.scene.load` only plays a transition today. It is now the **start scene**, as last saved. The dialog names it when there are several, and lets the author choose another, which becomes the start scene when the game is published. Until now it was whichever scene was open at the last save. In a project from before, the scene that is published now becomes the start scene, if there is one. Otherwise it is the first in the list.

The picture of a game is a capture of the open canvas. It is used only when the open scene is the published one, because the picture is public. Otherwise the game keeps the picture that it has of the same scene, or gets none. A scene with the shared menus and conversations can be bigger than a response may be, so publishing, playing, remixing and forking refuse one over 4.4 MB.

A remix or fork is made from the published game, so it has that scene. ZIP and embed exports contain the scene that is open in the editor, as before.

A game that was published without a snapshot, before those existed, is read from the project each time. It is the start scene now, too, and no longer whatever was open at the last save.

When scenes can be loaded in Play, a published game can take all of them from the same list and table.

### 8. Deleting and exporting

- Rows go with their project (`ON DELETE CASCADE`), so deleting a project or an account deletes them.
- The export of a person's data had no scenes at all, not even the open one. It now has all, each content once, however many scenes have it, also versions that no list names. Above 3.5 MB it has a download address for each, because a response is limited as well.
- Playing, remixing and forking never return the list or another scene.

## Not in this change

- Loading scenes in Play, and what carries over (#10593).
- Editing together. Two people can still only take turns.
- Checkpoints stay in the browser.

## Tests

- Database (PGlite): both steps, a missing scene, two saves at once, cleaning up, older clients, deletion, export.
- PGlite has one connection, so these tests show that a save checks its base, and not that two at once wait for each other. `scenes.locks.db.test.ts` shows that, with several connections: two saves of one project, uploads and saves near the limit, and a save while the project is deleted. It runs in the engine-journeys job in CI, which has a Postgres of its own, and is skipped elsewhere. That job sets `LOCK_TESTS_REQUIRED`, so there it fails without its database.
- Two tabs, each with modules of its own and one shared storage: refused saves, all changes to the list, the same scene open in both.
- Client, with the real scene list and stores: another computer, first save of an older project, failure at each step, two tabs, lost answer, an old browser, full storage.
- Never run against a real database.
