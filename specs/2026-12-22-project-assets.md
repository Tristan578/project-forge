# Spec: Imported files are stored with the project

> **Status:** Accepted on 2026-12-22. The decisions are in §12. PR 1 is being built.
> **Date:** 2026-12-22
> **Ticket:** #10565 (parent #10153)
> **Related:** #10408 (generated sheets are never sliced), #10560 (`/api/play` leaves out the asset list), `specs/2026-12-22-published-game-runtime.md` (#10564), #9883 (complete exports)
> **Scope:** Where imported models, textures and sounds live, how they get there and back, who may read them, and when they are deleted. No code.

## 1. Problem

A scene stores an imported file's id, name and size, never its bytes. The bytes stay in the tab that imported it. After a reload the models are missing, the textures are blank and the sounds are silent. Published games never have them.

## 2. What the code does today

1. **Three places hold bytes, all in memory:** `GltfMemoryDir` (models) and `TextureHandleMap` (textures) in the engine, and `audioManager` in the web app.
2. **A model without bytes is given up on.** `apply_gltf_scene_spawn` marks the entity `GltfSceneSpawned` when it finds none, and never looks again. Bytes that arrive later do nothing.
3. **`load_texture` cannot put a texture back.** It makes a new id each time, and needs an entity and a slot. `import_gltf` and `import_audio` already accept an id from the caller.
4. **Neither runs in the player.** The systems that handle `load_texture` and `import_gltf` are left out of the `runtime` build.
5. **The format checks assume files stay with one person.** `asset_import_guard.rs` says so. It blocks KTX2 images, whose decoder can use unlimited memory. Stored files cross between people, so these checks must run on the server and in the player too.
6. **The Assets panel is empty after a reload.** Nothing fills `assetRegistry` from a loaded scene.
7. **Generated sounds are attached by name, not id** (`attachGeneratedAudio.ts`). The link from name to id is in memory only.
8. **Only the open scene is in the cloud.** A project's other scenes, checkpoints and recovery copies are in the browser, so the server cannot tell from `sceneData` that a file is unused.
9. **The marketplace upload sends files of up to 100 MB through a Vercel function**, whose body limit is 4.5 MB. Large ones must fail in production. It can use §5 later.

## 3. Decisions

| Question | Decision | Why |
|---|---|---|
| Where | The existing private assets bucket, under two new prefixes | Same credentials, client and health check. No public access |
| Naming | One object per distinct content, shared by everyone who has it | Re-imports and remixes store nothing new |
| Upload | From the browser to R2 with a presigned URL, into a holding area | Vercel accepts 4.5 MB. A 20 MiB limit is in beta, and is still too small |
| Trust | The server reads the uploaded bytes, checks them, then moves them to their final key | Nothing unchecked is ever served |
| Download | Presigned GET URLs that last 15 minutes | R2 charges nothing for download. Through a function, every play would use Vercel bandwidth |
| Into the engine | A new command, `restore_asset`, in every build | §7 |
| Record | Four new tables | Quotas, access and deletion need rows, not a guess from scene JSON |

**Not chosen**

- **Bytes inside the scene JSON.** Every save would resend them, past the 4.5 MB limit and the engine's 50 MiB scene limit.
- **A public bucket with unguessable names.** A leaked address would work for ever, and unpublishing would not stop it.
- **Vercel Blob.** A second store with its own bill, credentials and deletion path.
- **Separate copies per user.** Simpler to delete, but every remix would copy every file.

## 4. Storage

### 4.1 Tables

One additive migration. No existing table changes.

| Table | Columns | Notes |
|---|---|---|
| `asset_blobs` | `id` uuid, `sha256`, `byte_size`, `content_type`, `object_key`, `deleting_at`, `created_at` | One row per content. `sha256` is unique among rows where `deleting_at` is null |
| `project_assets` | `project_id`, `asset_id` uuid, `blob_id`, `kind`, `name`, `origin`, `created_at` | Key: `(project_id, asset_id)`. Goes when its project goes |
| `published_game_assets` | `game_id`, `asset_id`, `blob_id`, `kind` | Key: `(game_id, asset_id)`. No name |
| `asset_uploads` | `id`, `user_id`, `project_id`, `asset_id`, `kind`, `name`, `byte_size`, `sha256`, `expires_at`, `claimed_at`, `closed` | Uploads in progress. They count towards the quota until their object is empty (§5) |

- `asset_id` is the id that the scene already uses, unique per project only. A remix keeps the same ids, so its scene needs no edits.
- `kind` is `model`, `texture`, `data_texture`, `audio` or `skybox`. `data_texture` is for normal, roughness and similar maps, which the engine must not decode as colour. Today that comes from the material slot, which is not known when a file is put back.
- `origin` is `upload`, `generated` or `remix`. The server sets it.

### 4.2 Object keys

- `uploads/<upload id>`: unchecked bytes. An R2 lifecycle rule deletes them after a day, so abandoned uploads clean themselves up.
- `blobs/<sha256>/<blob id>`: checked bytes, never overwritten. The blob id is in the key so that deleting an old object can never remove a new one with the same content.

## 5. Upload

1. The editor makes the asset id, hands the file to the engine at once, and computes its SHA-256. Importing feels as fast as now.
2. `POST /api/projects/[id]/assets` with the id, kind, name, type, size and hash. The server checks ownership, type, size and quota, then returns a presigned PUT that lasts 5 minutes. If **this user** already has a checked file with that hash, it links it and no upload is needed.
3. The browser sends the bytes to R2.
4. `POST /api/projects/[id]/assets/uploads/[uploadId]`. The server reads the object, checks it (§5.2), copies it to its final key unless that content is stored already, and adds the rows. It claims the upload in SQL before reading it, and checks two files of a person at a time.

An upload that has ended, was refused, expired or was replaced leaves an **empty object** under its key. The signed address accepts nothing over an object, so it cannot be used again, and the row can go.

The hash shortcut in step 2 is limited to the user's own files. Otherwise anyone who knew a file's hash could claim it, or find out that it exists.

### 5.1 The presigned PUT

The signature must cover `content-type`, `content-length`, `if-none-match: *` and `x-amz-checksum-sha256`. With the installed AWS SDK, `content-type` is **not** signed by default, and the checksum moves into the URL. Both need explicit options.

I tested this on 2026-12-22 with the repo's SDK against Wrangler 4.177's local R2. This is Cloudflare's local simulation, **not production R2**:

| Request | Result |
|---|---|
| As signed | 200 |
| Same URL used again | 412 |
| Another `content-type` | 403 |
| A longer body | 403 |
| Other bytes of the same length | 400 `BadDigest` |

Cloudflare's docs confirm the signed `content-type` and `if-none-match: *`. They do not say that a signed length or SHA-256 is enforced for a single PUT. The design does not depend on either, because the server measures and hashes the bytes itself. The copy names the ETag that was checked, so bytes cannot be swapped in between.

### 5.2 Server checks

| Kind | Accepted | Largest file |
|---|---|---|
| Model | GLB, or glTF with everything embedded | 50 MB (the engine's limit) |
| Texture, data texture | PNG, JPEG | 50 MB, 8192 px a side |
| Audio | MP3, WAV, OGG, FLAC | 50 MB |
| Skybox | PNG | 10 MB (the engine's limit), 8192 px a side |

- The type comes from the first bytes, not from the name or the header.
- Models get the checks of `inspect_gltf_bytes`, ported to TypeScript, with one set of test files run by both. A glTF that points to outside files is refused, because the engine could not load it.
- The pixel limit also covers images inside models. A small PNG can decode to gigabytes and crash a visitor's tab.
- **Sheets and tilesets need a lower tile limit first.** The engine allows up to 1,048,576 tiles for each sheet and tileset (`MAX_ATLAS_TILES` in `sprite_animation.rs`), and builds the list only when the image is loaded. Images are missing after a reload today, so that rarely happens. Once they are stored, one small image and a scene with thousands of sheets, each at the limit, would use about 16 MB for each sheet in every visitor's tab. PR 1 must limit the total for a scene, and refuse tiles that lie outside the image.
- R2 calls in `r2.ts` stop after 3 seconds. Reading and copying a file needs a longer limit of its own.

### 5.3 Settings outside the code

- **CSP:** `connect-src` gains the exact bucket host, `https://<bucket>.<account>.r2.cloudflarestorage.com`, and only while the feature is on. No wildcard. It is on every page but `/play`, because the editor is opened by navigating inside the app, and the browser keeps the policy of the page that was loaded first. For the same reason, everything under `/play` leaves with a full page load (`LeavePlay.tsx`). Presigned URLs do not work on a custom domain.
- **Bucket CORS:** `GET` and `PUT` from our own origins, with the four signed headers. An expired URL answers without CORS headers, so the browser sees only a network error. The client must then ask for a new URL once.
- **`infra/asset-postprocess`:** if it is deployed, it reads every new object in the bucket and writes a `.status.json` beside it. Its notifications should be limited to `assets/`. Deletion covers those files regardless, through `withStatusSidecars`.

## 6. The editor

One module, `lib/assets/projectAssets.ts`, is the only way in: pickers, drag and drop, generation, chat tools, the pixel editor, sprite sheets, tilesets and skyboxes. Each stored file is `uploading`, `stored`, `failed` or `local only`.

**Saving.** A cloud save waits for uploads in progress and shows them. If one fails, the scene is still saved, because losing scene edits would be worse. But the editor does not say "Saved". It says:

> Your scene is saved, but 2 files are not: `hero.glb`, `jump.wav`. They will be missing when you reopen it. **Retry**

Retry works while the tab is open. Closing the tab with files not stored shows the browser's leave warning.

**Other messages**

| Case | Message |
|---|---|
| No storage, or no project (`/dev`) | "Files you import here will not survive a reload." Once per session, and a mark on each file |
| Over quota | How much is used, the plan's limit, and what to do |
| Refused file | The file's name and the reason, as import refusals do now |

**Sheets and tilesets.** With the id made first, a sheet names its texture by the real id, which fixes #10408. The sheet and tileset import dialogs use the same call. Today neither gives its image to the engine.

## 7. Putting files back

### 7.1 `restore_asset`

`{ assetId, kind, name, dataBase64 }`. It registers bytes under an existing id. It creates no entity, adds no undo step and does not change the asset list. It runs in all four builds, after the same format checks as an import. The engine reports `ASSET_RESTORED` or `ASSET_RESTORE_FAILED` with the id.

- **Texture:** added to `TextureHandleMap`. Materials that use the id are marked changed, because `sync_material_data` runs only then. The same goes for sprites. Tilemaps and sprite sheets already pick up a late texture.
- **Model:** added to `GltfMemoryDir`. Each entity whose `AssetRef` names the id then loads it. The entity already exists, with its transform, scripts and physics, so nothing is spawned or replaced. This is why `import_gltf` with `targetEntityId` is the wrong tool: it handles one entity, and refuses one that has children. "No bytes yet" also gets its own marker, so an entity is no longer given up on (§2, item 2).
- **Skybox:** applied if the environment names the id.
- **Audio** does not go to the engine. The web app calls `audioManager.loadBuffer`, then `syncEntitiesUsingAudioAsset`.

`load_texture` and `set_custom_skybox` also start to take a UUID from the caller, as `import_gltf` does.

Bytes travel as base64, as in every import now. A 50 MB model costs several times that in memory for a moment, so files over 10 MB are restored one at a time. If measurements show a problem, a separate WASM entry point that takes raw bytes is the next step.

### 7.2 Order

1. The scene is sent to the engine as now.
2. After `SCENE_LOADED`, `GET /api/projects/[id]/assets` returns the files with their URLs. `assetRegistry` is filled from the scene.
3. Files download four at a time, those used in the open scene first. Each is applied on arrival.

The scene is usable at once and fills in. `restore_asset` also works before the scene is loaded, so a slow or repeated `SCENE_LOADED` cannot lose a file. Results for a project that is no longer open are dropped. Bytes are kept across scene switches in one project and released when the project changes; today they are never released.

A small status shows "Loading files, 3 of 12". A failure names the file and offers Retry. A file that the scene lists but the server does not have was imported before this change. It is listed as "not stored, import it again", and importing it from that list keeps its id, so every entity gets it back.

## 8. Published games

> Publishing and reading are replaced by `specs/2026-12-24-published-game-files.md`, a draft (#10654). Remix and fork below still hold.

**Publishing** copies the rows of the files that the scene uses into `published_game_assets`, inside the single statement in `commitPublication`. A file is used if its id appears anywhere in the scene as a string value. That needs no list of fields to maintain. A later edit or deletion in the project does not affect the published game.

If a used file is not stored, publishing stops, names it, and asks. The creator can publish without it. Projects from before this change need that way out.

**Reading.** `/api/play` gains `assets: [{ id, kind, size, url }]`, built from `published_game_assets`. It has no names, prompts or source, so #10560's fix stands.

- Only that game's rows are read, so no other file can be reached.
- The URLs are made after the existing check that the game is published and not held. Unpublishing stops new URLs at once, and old ones within 15 minutes.
- The URLs carry the R2 access key id, as every presigned URL does. `redactSecrets` must leave it alone, or R2 answers 403. A test must cover this route.
- The response stays `no-store`. The proxy needs no new public route.

**The separate player domain.** The outer page on `spawnforge.ai` downloads the files and passes the bytes to the frame, as it does with the scene. The frame's policy then needs no storage host, the bucket's CORS names only our own site, and the frame never holds a URL. This fits §5.4 of the runtime spec without changing it.

**Loading.** The player shows progress and starts when every file has loaded or failed. A game with a failed file still starts and says that something is missing.

**Total size.** Publishing warns above 100 MB and refuses above 250 MB, because every visitor downloads it all.

**Remix and fork** copy the rows of `published_game_assets` into the new project, in the statement that creates it. No bytes move, and the scene keeps its ids. The blob stays while any row points to it, so a remix outlives the original.

## 9. Quotas

Nothing on the site promises storage today. The limits (§12) are in one constant, `web/src/lib/config/projectAssets.ts`. The cost uses R2's new rate of $0.0185 per GB-month, which applies to existing customers from March 2027:

| Plan | Total | Cost to us if full, per month |
|---|---|---|
| Starter | 500 MB | $0.01 |
| Hobbyist | 5 GB | $0.09 |
| Creator | 25 GB | $0.46 |
| Pro | 100 GB | $1.85 |

Every project also has a limit of 2,000 files.

- **What counts:** each distinct file once per user, however many projects use it, plus uploads in progress.
- **Remixed files do not count.** They cost nothing extra while the original exists, and a remix must not fail because of someone else's file sizes.
- **Generated files count but are never refused.** The person has paid for them. Over the limit, further uploads are refused.
- **After a downgrade** nothing is deleted. New uploads are refused until the total fits.
- The check and the reservation run in one transaction, behind a lock per user, so parallel uploads cannot pass the limit together.
- The Assets panel shows the use (PR 5).

## 10. Deletion

**One rule:** a blob with no row in `project_assets` or `published_game_assets` is deleted.

One function, called after every operation that removes rows, does it:

1. Set `deleting_at` on the blobs that nothing uses.
2. Delete the objects.
3. Delete the rows.

If step 2 fails, the row remains and a daily cron tries again. An object is therefore never forgotten, and nothing has to list the bucket. Adding and removing links both take a lock on the content hash first. Otherwise a link could be added to a blob that is being deleted.

| Event | What happens |
|---|---|
| File deleted in the Assets panel | The row goes. The panel first says which entities use it, and that other scenes and checkpoints may too |
| Project deleted | Its rows go, then unused blobs |
| Game republished or unpublished | Republishing replaces its rows. Unpublishing keeps them, because it can be published again |
| Account deleted | All of the user's rows go in the existing transaction, then unused blobs and uploads. Files over the sweep limit stay marked, and the cron finishes them |
| Data export | Lists each file's name, type and size, with a link that lasts an hour |

- **Unused files are never deleted automatically.** The server cannot see the scenes and checkpoints kept in the browser (§2, item 8). The panel marks a file "not used in this scene" and the person decides.
- **Remixes after an account is deleted.** Another person's remix keeps the files, as it keeps the scene. Terms §5.2 already excepts content shared publicly.
- **Published projects could not be deleted.** `published_games.project_id` has no cascade and `deleteProject` deleted only the project row, so the request failed. PR 1 fixes this, because the same function now deletes files. It asks first when the game is public.
- The cron needs `CRON_SECRET`. `CLAUDE.md` records it as unset in production on 2026-09-05.

## 11. Without storage, and tests

**No storage configured.** The upload route answers 503 with `ASSET_STORAGE_UNAVAILABLE`. Importing works as now, with the message in §6. Saving says that the files are not stored. Nothing is recorded as stored.

**Local development and CI** can use Wrangler's local R2, which serves an S3 API and accepts presigned URLs. The probe in §5.1 used it. It needs Wrangler 4.115 or later; `infra/engine-cdn` pins 4.116, which I have not tried. Three limits:

- It is marked experimental, so the version must be pinned. MinIO in a container is the fallback.
- It accepts browser requests only from `localhost`, `127.0.0.1` and `[::1]`, so not from `spawnforge.localhost`.
- It ignored the response header overrides I sent. The design does not use any.

`ASSET_R2_ENDPOINT` points the client at it. It follows the rules of `E2E_NEON_HTTP_ENDPOINT`: ignored in a real production build, and loopback addresses only.

| Level | What it proves |
|---|---|
| Rust, native | `restore_asset` for each kind, before and after the entity exists, and refusals |
| Routes, with local R2 and PGlite, sign-in mocked | Upload, checks, quota, publishing, remix and deletion, with real bytes |
| Browser and real engine, project routes answered by the test | Import, save, reload: the model and the texture are drawn |
| Browser, signed in (`auth-journey` setup) | The whole path. Needs Clerk test keys |

CI cannot prove the production bucket's CORS rule, lifecycle rule or checksum handling. PR 1 records one manual upload and reload on staging.

## 12. Decisions

Made on 2026-12-22 by the lead, for the owner:

1. The limits in §9, and 250 MB for a published game, kept in one config constant.
2. Remixes keep their files when the original's owner deletes their account (§10).
3. The feature has its own switch, `PROJECT_ASSETS_ENABLED`, and stays off until storage is set up. Until then the editor says that imported files will not survive a reload.
4. Nobody but the owner changes production. The CORS rule, the expiry of `uploads/`, the notification prefix and `CRON_SECRET` are steps in the runbook, `docs/operations/project-assets.md`.
5. PR 1 is split in two: first the engine part, then storage and the editor.
6. The remix leak (§14, item 1), marketplace uploads and scenes that exist only in the browser are handled apart from this spec.

## 13. Plan

Each PR ships alone.

### PR 1: Models and textures survive a reload

The tables, the upload and list routes, `restore_asset` for models and textures, ids for `load_texture`, `projectAssets.ts` for the pickers and drag and drop, the local R2 setup, and quota checks. Account and project deletion are included, because files must not be stored before they can be erased.

It is split in two (§12). The engine part (`restore_asset` and texture ids) goes first, and changes nothing for users on its own. The second part also fixes the deletion of published projects.

- Given a GLB and a PNG imported in the editor, when the project is saved and opened in a fresh browser, then the same entities show them, with their transforms, and the Assets panel lists them.
- Given a normal map, when it is restored, then it is decoded as data and not as colour.
- Given one model used by three entities, when the project opens, then it downloads once and all three show it.
- Given files that arrive before or after `SCENE_LOADED`, when both are done, then the result is the same.
- Given an upload that fails, when the scene is saved, then the message names the file and Retry works.
- Given a file over the size, pixel or plan limit, a KTX2 texture, or a wrong type with a false name, when it is sent straight to the API, then the server refuses it and no row or final object remains.
- Given a scene with many sheets at the tile limit, when it opens, then the engine stays within a fixed total and says which sheets it left out.
- Given another user's project, when its files are requested, then the answer is 404.
- Given a deleted account, or a deleted project that was never published, when it is gone, then its objects are too, except those that other rows use.
- Given no storage, when a file is imported, then the editor says that it will not survive a reload.
- Given a project from before this change, when it opens, then its missing files are listed and can be imported again under the same ids.

### PR 2: Sounds, skyboxes, and generated and 2D imports

Every remaining way in uses `projectAssets.ts`. Closes #10408.

- Given an imported sound on an entity, when the project is reopened and played, then it is heard without selecting the entity first.
- Given a generated sound, when it is attached, then the entity holds its id and not its name. Older scenes that hold a name still work.
- Given a generated sprite sheet, or one imported by hand, when the project is reopened, then it is sliced and its clips play.
- Given a tileset imported in the panel, when the project is reopened, then the tilemap is drawn and the panel shows the image.
- Given a generated file when the plan is full, when it arrives, then it is stored, and the next upload is refused.
- A test fails if any other module sends an import command itself.

### PR 3: Published games load their files

Uses PR 1. If the player has moved to its own domain by then, the bytes go through the outer page (§8).

- Given a published game with a model, a texture and a sprite sheet, when a signed-out visitor opens it, then all are shown.
- Given the play response, when it is read, then it has no file names, prompts or sources, and lists only that game's files.
- Given an unpublished or held game, when its address is requested, then no URL is returned.
- Given a file replaced or deleted in the project after publishing, when the game is played, then it still has the published one.
- Given a scene that uses a file that is not stored, when it is published, then the creator is told which, and can continue.
- Given a file that fails to load, when the game opens, then it still starts and says so.

Sounds are delivered here too. Playing them is PR 5 of the runtime spec.

### PR 4: Remix and fork

- Given a remix or a fork, when it is opened, then its files load, and nothing is copied in the bucket.
- Given the original project, game or account is deleted, when the remix is opened, then its files still load.
- Given a remix, when its scene is read, then it does not hold the original creator's file names or prompts (§14).
- Given a remixer whose plan is full, when they remix, then it succeeds.

### PR 5: Clean-up and control

The daily cron, deletion of a file, storage use in the Assets panel, and data export.

- Given a storage failure during any deletion, when the cron next runs, then the object is removed.
- Given a link added while the same blob is being deleted, when both finish, then no row points to a missing object. This runs against real Postgres, with two connections.
- Given a data export, when it is downloaded, then it lists the person's files with working links.

### Order

PR 1 comes first. PR 2 and PR 3 need only PR 1. PR 4 needs PR 3. PR 5 needs PR 1, and should follow closely: until then, a failed deletion is only reported, not retried.

Adding stored files to the HTML, ZIP and PWA exports belongs to #9883, which can use PR 1's list.

## 14. Problems found while writing this

1. **Remix and fork give the creator's asset list to the remixer.** They copy the published scene with `assets`, which holds upload names and AI prompts. #10560 closed this for players only. It is live now, so it may deserve its own fix before PR 4.
2. **Deleting a project that was ever published, forked or used for generation failed**, because of foreign keys without a cascade. Fixed in PR 1.
3. **Marketplace uploads over 4.5 MB must fail in production** (§2, item 9). Read from the code and Vercel's limit, not run.
4. **A project's other scenes are only in the browser** (§2, item 8). Clearing browser data loses them.
5. **Importing any model stopped the engine for good.** Found while building PR 1, in a real browser, and confirmed with an engine that CI built without this work. The Bevy feature that registers types for reflection was off, and spawning a glTF scene needs it. Fixed in PR 1.

## 15. Sources

Read on 2026-12-22: Cloudflare R2 [presigned URLs](https://developers.cloudflare.com/r2/api/s3/presigned-urls/), [CORS](https://developers.cloudflare.com/r2/buckets/cors/), [S3 compatibility](https://developers.cloudflare.com/r2/api/s3/api/), [pricing](https://developers.cloudflare.com/r2/pricing/), [lifecycle rules](https://developers.cloudflare.com/r2/buckets/object-lifecycles/) and [local development](https://developers.cloudflare.com/r2/local-development/); Vercel [function limits](https://vercel.com/docs/functions/limitations).
