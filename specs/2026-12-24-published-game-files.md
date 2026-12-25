# Spec: Visitors get the files of a published game

> **Status:** Accepted on 2026-12-24, after review by architect and security
> **Date:** 2026-12-24
> **Ticket:** #10654 (parent #10565). The player's half is #10691 for sounds
> **Builds on:** `specs/2026-12-22-project-assets.md`. This replaces its §8 on publishing and reading, and PR 3 in its §13
> **Scope:** What a visitor may load, from where and for how long, and what happens when the creator changes something. Remix and fork stay in PR 4 of that spec

## 1. In short

- Publishing records which stored files the game uses, in the table `published_game_assets`. It copies rows, not bytes.
- A visitor asks a new route for the files of the version they are playing. The answer has signed addresses that last 5 minutes.
- The files come straight from the private bucket. Nothing in it becomes public.

## 2. Which files

A file belongs to a game when both are true at the moment of publishing:

1. It has a row in `project_assets` for that project.
2. Its id appears in the text of `toPlayerScene(publishedScene)`, which is what a visitor gets.

**This changes the accepted §8 in two ways.** §8 looks for ids in the whole scene. That scene also holds the `assets` list with every file of the project, so every file would be published. §8 also compares whole string values. A script holds an id inside its text (`forge.audio.playOneShot('…')`), so its sound would be missing. We therefore search the text of the visitor's scene. An id that a script puts together from parts is not found; the dialog cannot know about it either.

| `published_game_assets` | |
|---|---|
| `game_id` | References `published_games`, goes with it |
| `asset_id` | The id in the scene. Key: `(game_id, asset_id)` |
| `blob_id` | References `asset_blobs`. This fixes the content |
| `kind`, `origin` | Copied from `project_assets`. There is no file name in this table |

One additive migration.

## 3. Publishing

`POST /api/publish` works out the files on the server, so the check and the publication cannot disagree.

**Which files are missing.** The text search finds only files that are stored. Files that could be missing come from the whole scene: the ids in its `assets` list, `tilesets[].assetId` and `environment.skyboxAssetId`, as `sceneFiles` in the editor does. Such an id counts when it is also in the text of the visitor's scene, and has no row in `project_assets`. Any other unknown id can be an object, and is ignored. Ids are compared in lower case.

- **A used file is not stored:** the answer is 409 `FILES_NOT_STORED` with the id and name of each. The names come from the scene and go only to the creator. Nothing is published yet. The dialog names them, and "Publish without them" sends the same request again, with those ids and the same `saveRevision` if the request has one. If another file is missing by then, it asks again.
- **The assistant** (`publish_game`) reports `FILES_NOT_STORED` to the person. It never sends "without them" itself.
- **Size:** each distinct file counts once. Above 250 MB the answer is 413. Above 100 MB the dialog says after publishing how much every visitor downloads.
- **Rows decide, not the switch.** If storage is off, files with rows are still recorded, so publishing during a mistake does not drop them. Files without rows are asked about as always, because the game lacks them either way.

**Writing.** The request first reads the pairs `(asset_id, blob_id)` that it will publish, and in one query the game's version and the blobs it uses now. All statements of a transaction are sent at once, so none can use what an earlier one returned. Then one transaction does this:

1. Lock the content hashes of those pairs and of the blobs used now, in the order that deletion uses.
2. Run the statement in `commitPublication`. It writes nothing unless every pair is still in `project_assets`. In the same statement it upserts the game's rows, and deletes those that are no longer in the list. Both depend on the row that the publication returns, so the loser of two requests changes nothing. No row is both deleted and inserted, so the order does not matter.
3. Mark those of the blobs used before that nothing uses any more. If another publication came between, step 2 has written nothing, and this marks only what is unused anyway. After the commit, `releaseAssetBlobs` deletes them. If the server stops in between, the mark is what the clean-up finds.

So the result is a complete game or none. If the version has changed, the answer is the 409 of today. If a pair is gone, the request reads the files again: a missing one gives `FILES_NOT_STORED`. If the id was stored again with other content, nothing is missing, so it tries once more, and then answers 409 "try again". While the lock is held and the row in `project_assets` exists, nobody can delete the object.

## 4. Reading

`GET /api/play/[userId]/[slug]/files?version=7&after=<id>`

```json
{ "files": [{ "id": "…", "kind": "audio", "contentType": "audio/mpeg", "size": 48213, "url": "https://…" }], "next": null }
```

- **Pages:** 100 files, in the order of their ids. `next` is the `after` of the next page. Anyone may ask, so one answer must not sign 2,000 addresses, and on a slow line they would expire unused.

- **Who:** anyone, as for the game. One query reads the game and its rows, and requires `status = 'published'`. A game that is missing, unpublished or held gives the same 404.
- **Which version:** `version` is required and a whole number. Whether the game is public is decided first, so a held game never gives a 409. If the game has been published again since, the answer is 409 and the player loads the game again. An old scene never gets new files.
- **No way to other files:** the request names no file and no project. Only rows of this game are read.
- **Addresses:** signed for reading one object, for 5 minutes. When one has expired, the player asks this route again. That checks the status again and does not count as another play.
- **Answer:** `private, no-store`, behind the egress guard. A test must show that the guard leaves signed addresses intact. Limit: 300 requests in 5 minutes for each address, as for `/api/play`, because a school can share one.
- **Policy and CORS:** the page policy for `/play` gets the bucket's origin in `connect-src`, in both places that write it: the proxy, with a nonce, and `next.config.ts`. The bucket's CORS rule already allows our own site. The page on our site loads the files and passes the bytes to the game's frame, so the frame never holds an address. The bucket's origin must never go into the policy of that frame: a script could send data out to a signed upload address that somebody gave it.

**What an address shows:** the bucket's name, our access key id (not the secret), and the object key with the file's SHA-256. It shows no file name, project or person. The same content in two games has the same key, so somebody can see that both use it.

**Not chosen**

| Option | Why not |
|---|---|
| Through our server | It could stop an unpublished game at once, but every play would use our bandwidth, and a response may have 4.5 MB unless it is streamed |
| One route for each file that redirects | A function call and a query for each file, up to 2,000, to win a few minutes |
| Addresses in the answer of `/api/play` | They expire during a slow load, and asking again would send the scene again and count a play |
| A public bucket | Unpublishing would not stop anything (`docs/decisions/2026-09-23-published-game-hosting.md`) |

## 5. When something changes

| The creator | What visitors get |
|---|---|
| Replaces or deletes a file in the project | The published one, until the game is published again |
| Publishes again | The new rows replace the old ones. Content that nothing uses is deleted. Someone who is still loading the old version gets a 409 or a missing object, and the player loads the game again |
| Unpublishes, or the game is held | No new addresses. Those already given stop within 5 minutes. Files already downloaded cannot be taken back. The rows stay, because the game can come back |
| Deletes the project or the account | The rows go with the game, then content that nothing uses |

- **Everything that asks whether content is used must know the new table**, in the change that adds it:

  | Where | What changes |
  |---|---|
  | `releaseSome` (`projectAssets/store.ts`) | A published row counts as a use |
  | `markBlobsOfProjects` (same file) | All three parts: the lock, what the project and its games use, and what others use |
  | `usedBytes` (same file) | See the quota below |
  | `deleteProject` (`projects/service.ts`) | Also collects the blobs that only its games use |
  | Account deletion (`auth/user-service.ts`) | The same, and it must lock and read before the statement that deletes the games, which takes their rows along |
  | `commitPublication` | §3. Also when a link that was taken down is used for another project |
  | The query for leftovers in `docs/operations/project-assets.md` | Otherwise it lists published files as unused |

- **Deleting one file** from a project comes later (PR 5 of the other spec). Removing a row from `project_assets` has to take the same lock on the hash.
- **Quota.** Published files count for their creator, once for each distinct content together with the project's. Otherwise publishing and then deleting the file would give free storage. Files of a remix do not count, as today.
- **Games from before** have no rows. They look as they do now until they are published again.

- **New parts of the visitor's scene.** `toPlayerScene` leaves out `gameUi` and conversations today, so their pictures and voices are not among the files. A comment at `PLAYER_SCENE_KEYS` will say that a new key can bring new files, and that games have to be published again for them.
- **Rollout.** Code from before does not know the new table, and could delete a published file. `PROJECT_ASSETS_ENABLED` stays off until every instance runs the new code. The switch does not help when going back: older code deletes stored content whether it is on or off. So once a game has files, nobody goes back to code from before this change; a problem is fixed forward. Both go into the runbook.

## 6. Work

`main` is merged first, because `toPlayerScene` is only there.

| Who | What |
|---|---|
| build-sprite-save | Table, publishing, route, deletion, quota, dialog, policy |
| build-public-play | Loading and passing on: sounds first (#10691), then models, textures and skyboxes through `restore_asset`. Progress, and a message when a file fails; the game starts anyway |

Tests, besides those for each row of §5:

- Given a project with a used and an unused file, when a signed-out visitor asks, then the answer has only the used one, and no file name anywhere.
- Given a sound that only a script names, when the game is published, then it is among the files.
- Given a version that is not the current one, a held game or another person's game id, then no address is returned.
- Given a file deleted from the project while the game is being published, when both are done, then the game is published with all its files or not at all. Two connections, real Postgres.
- Given a file that only the published game still uses, when the project is deleted, or the account, or the game is published again without it, then its object is deleted. While the game exists, it is not.
- Given two requests that publish the same game at once, when both are done, then the scene and the files are of the same one.
- Given an unknown id in the scene that belongs to an object, when the game is published, then nobody is asked about it.
- Given a published game with a texture, a model and a sound, when a signed-out visitor opens it in a real browser with local storage, then all three arrive.

## 7. Decided

1. **Five minutes after unpublishing** are accepted, and #10654 says so. Taking a file away at once, for moderation, has an issue of its own.
2. **What is inside a file.** We remove file names, but a photo can hold the place where it was taken, which can be someone's home. Models and sounds can hold an author's name. #10714 takes it out of photos and sounds in the browser, before the hash is made, and the server refuses a file that still has it (`lib/projectAssets/clean`). File storage is not switched on before that, so no stored file has to be cleaned. Names and notes inside a model stay, and the dialog says so: animations find parts by name, and many licences ask that the author is named.
