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

It is a complete file with the menus and conversations, as today. Publishing, remixes, forks, the project list and older versions of the editor go on reading it. There is one authoritative copy of the set.

### 2. The other scenes get a table, one row for each version

`project_scenes(project_id, version, data, stored_at)`. `version` is the SHA-256 of the content, and a row never changes. `projects.scenes` (jsonb) is the list: `{ saveId, items: [{ id, name, isStart, version }] }` in order. `version` is `null` for the open scene, whose content is `scene_data`, and for a scene that is still empty.

One document for everything was the alternative. Vercel accepts requests up to 4.5 MB, so a project of a few big levels could no longer be saved at all, and each save would send every level.

### 3. A save has two steps

1. Send each scene that the cloud does not have, in a request of its own.
2. Send the open scene and the list. One SQL statement checks the version of the project and that every listed scene is there, and then replaces both.

If step 1 fails, or the tab is closed in between, the project is as it was. Rows that no list names are deleted by a later save, a day after they were stored.

An unchanged scene is not sent again. The browser remembers what the cloud has.

One scene still has to fit into one request, as today. If it does not, the message names it.

### 4. A save never replaces a newer one silently

`projects.save_revision` counts the saves of scenes. A tab remembers the number that it opened, in memory, because two tabs share the browser's storage. If the number is another one at the save, the server answers 409 and the editor asks:

- **Open the newer version.** The browser's own versions stay, and are offered (decision 6).
- **Replace it with mine.**
- **Cancel.**

A save whose answer got lost is recognised by its `saveId`, so the author is not asked about their own save. Saves of one tab run one after another.

### 5. Older versions of the editor

- A project from before has no list. Its first save from the browser that has its scenes sends them all, and says so once.
- Older tabs can go on saving a project that has no list. Once it has one, their save is refused. Such a tab does not know whether it replaces something newer, and it would leave the list and the open scene in disagreement.
- The migration only adds: two columns and a table.

### 6. Opening a project

The browser notes, for each project, the number and the versions of its last save or opening.

- **Same number:** the browser's list is the project with later edits. It is used. A scene that it lacks, because of cleared storage for example, is loaded.
- **Another number, or no note:** the cloud's list is the project. A scene here that was changed since the note, or that the cloud lacks, is put aside.
- **No list in the cloud:** the browser's list is used, as before.
- The open scene always comes from the cloud. If the browser has a later version of it, that is put aside too.

What is put aside is shown in the Scene Browser under "Only in this browser", with **Add as a scene** and **Delete**. A message on opening says so.

All scenes are loaded before the editor opens. If one cannot be loaded, the project does not open, and can be opened again. If they do not fit into the browser's storage, only the open scene can be edited there. The editor says so, and a save leaves the others in the cloud as they are.

### 7. Publishing

A published game stays one scene, because `forge.scene.load` only plays a transition today. It is now the **start scene**, as last saved, and the dialog names it when there are several. Until now it was whichever scene was open at the last save.

A remix or fork is made from the published game, so it has that scene. ZIP and embed exports contain the scene that is open in the editor, as before.

When scenes can be loaded in Play, a published game can take all of them from the same list and table.

### 8. Deleting and exporting

- Rows go with their project (`ON DELETE CASCADE`), so deleting a project or an account deletes them.
- The export of a person's data had no scenes at all, not even the open one. It now has all. Above 3.5 MB it has a download address for each scene, because a response is limited as well.

## Not in this change

- Loading scenes in Play, and what carries over (#10593).
- Editing together. Two people can still only take turns.
- Checkpoints stay in the browser.

## Tests

- Database (PGlite): both steps, a missing scene, two saves at once, cleaning up, older clients, deletion, export.
- Client, with the real scene list and stores: another computer, first save of an older project, failure at each step, two tabs, lost answer, an old browser, full storage.
- Never run against a real database.
