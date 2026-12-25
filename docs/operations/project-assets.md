# Files stored with a project

Models and textures imported in the editor are stored in the private assets bucket, and put back when the project is opened. Design: `specs/2026-12-22-project-assets.md`. Limits: `web/src/lib/config/projectAssets.ts`.

**It is off until the steps below are done.** While it is off, imports work as before and the editor says: "Files you import here will not survive a reload." Nothing else depends on it.

## Turning it on

Only the owner can do these steps. None of them has been done or tested on the production bucket.

1. **Database.** Migration `0017_project_assets.sql` adds three tables, and `0018_published_game_assets.sql` one for the files of published games. They change nothing else. The production deploy applies it by itself, before the new code is live. No deploy migrates any other database, so run `npm run db:migrate` there before the code with these migrations runs: publishing a game reads the last of these tables, even while the feature is off. Without any of the tables projects and accounts can still be deleted, and Sentry gets `projectAssets.tablesMissing` each time. With `0017` but without `0018` they cannot, because files could be left behind. A development or preview database that ran an earlier draft of this migration lacks two columns: drop the three tables there, remove its row from `drizzle.__drizzle_migrations`, and migrate again.
2. **Bucket CORS.** In Cloudflare, open the assets bucket, then Settings, then CORS policy. Add this rule to those already there:

   ```json
   [
     {
       "AllowedOrigins": ["https://www.spawnforge.ai", "https://spawnforge.ai"],
       "AllowedMethods": ["GET", "PUT"],
       "AllowedHeaders": ["content-type", "if-none-match", "x-amz-checksum-sha256"],
       "MaxAgeSeconds": 3600
     }
   ]
   ```

   A preview or staging site needs its own origin here, and should have its own bucket. The bucket stays private: every address is signed and lasts 5 minutes for an upload, 15 for a download in the editor and 5 for one in a published game.
3. **Expiry of `uploads/`.** Under Object lifecycle rules, add a rule that deletes objects with the prefix `uploads/` after 1 day. Abandoned uploads are stored there. Do not give the rule an empty prefix, which would delete everything.
4. **`infra/asset-postprocess`.** If this Worker is deployed, limit the bucket's event notification to the prefix `assets/`. Otherwise it reads every project file and writes a `.status.json` beside it. Deletion removes those as well, so this saves cost and is not needed for safety.
5. **Token.** The existing R2 token needs Object Read & Write on this bucket. Marketplace uploads already use it to write.
6. **Switch.** Set `PROJECT_ASSETS_ENABLED=true` beside the four `ASSET_…` variables, then deploy again. A new build is needed, because the bucket's address is written into the `Content-Security-Policy` header at build time. Do this only when every running instance has the code that knows `published_game_assets` and refuses files that say where a photo was taken (`lib/projectAssets/clean`). Then no stored file has to be cleaned later.

**No way back.** Older code does not know the files of published games, and would delete those that their project no longer has, whether the switch is on or off. Once a game with files is published, do not deploy a version from before `0018`. Fix a problem with a new version. Turning the switch off is always possible: nothing new is stored then.

Then check by hand, on staging first (see below): import a GLB and a PNG, save, open the project in a private window, and see both. Delete the project, and see that its objects under `blobs/` are gone. CI cannot check the real bucket's CORS rule or how it treats checksums.

## Trying it on staging first

Staging is the separate Vercel project `spawnforge-staging`, at `https://spawnforge-staging.vercel.app`. Nobody has done these steps yet.

1. **Its database.** In Vercel, compare the host in `DATABASE_URL` of the staging project's Production environment with that of the production project. Neon has two host names for one database, with and without `-pooler`. If it is the same database, stop: give staging one of its own first.
2. **Migrate it.** The deploy to staging does not do this. In `web/`, with `DATABASE_URL` set to staging's for these commands only, run `npm run db:migrate`, then `npm run db:drift`.
3. **A bucket of its own.** Create a second private bucket, with the CORS rule and the expiry rule from above. The only origin is `https://spawnforge-staging.vercel.app`.
4. **A token of its own**, with Object Read & Write on that bucket only.
5. **Switch.** Set the four `ASSET_…` variables and `PROJECT_ASSETS_ENABLED=true` in the staging project, and deploy it again. Marketplace uploads and publication snapshots of staging use the same variables, so they go to this bucket, too.
6. **Check** as above, and see the files in the new bucket.

To undo it, set `PROJECT_ASSETS_ENABLED=false` in the staging project and deploy again. Then the bucket and its token can go.

## What stays behind

`CRON_SECRET` is not needed yet. The daily clean-up that needs it comes in a later change. Until then nothing tries again when a deletion in the bucket fails. It is reported to Sentry (`projectAssets.release`), and this finds what is left:

```sql
SELECT b.id, b.object_key, b.deleting_at FROM asset_blobs b
WHERE b.created_at < now() - interval '1 hour'
  AND NOT EXISTS (SELECT 1 FROM project_assets pa WHERE pa.blob_id = b.id)
  AND NOT EXISTS (SELECT 1 FROM published_game_assets ga WHERE ga.blob_id = b.id);
```

These rows cost only storage. Leave them for the clean-up. To remove one by hand, delete its object in the bucket first, then the row:

```sql
DELETE FROM asset_blobs b WHERE b.id = '…' AND b.deleting_at IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM project_assets pa WHERE pa.blob_id = b.id)
  AND NOT EXISTS (SELECT 1 FROM published_game_assets ga WHERE ga.blob_id = b.id);
```

A row that is found without `deleting_at` can still be used by an upload that is ending. Set it first (`UPDATE asset_blobs SET deleting_at = now() WHERE …`, with the same `NOT EXISTS`).

Empty objects under `uploads/` are meant to be there. One takes the place of each upload that has ended, so that its signed address cannot store anything more. The lifecycle rule removes them.

## Why deleting a file in the Assets panel frees no storage

It leaves the open scene only. Another scene of the project, a checkpoint or a recovery copy can still name the file, and those are kept in the browser, where the server cannot see them. The editor says so. Deleting the project frees its files.

## Turning it off

Set `PROJECT_ASSETS_ENABLED=false` and deploy. Stored files stay in the bucket, and projects open without them until it is on again. Deleting projects and accounts still deletes their files, as long as the four `ASSET_…` variables are set.

## Working on it locally

**First check `DATABASE_URL` in `web/.env.local`.** It must be a database for development. The files go to your machine, but their rows go to that database: with the production address, people's projects would name files that exist only here.

Wrangler can serve a bucket on your machine:

```bash
npx wrangler@4.177.0 dev --config infra/local-r2/wrangler.toml
```

```bash
# web/.env.local
PROJECT_ASSETS_ENABLED=true
ASSET_R2_ENDPOINT=http://localhost:8799/cdn-cgi/local/r2/s3
ASSET_R2_ACCOUNT_ID=local
ASSET_R2_ACCESS_KEY_ID=local-id
ASSET_R2_SECRET_ACCESS_KEY=local-secret
ASSET_BUCKET_NAME=local-assets
```

Open the editor on `http://localhost:3000` (`PORTLESS=0 npm run dev`). The local bucket refuses browser requests from other hosts, `spawnforge.localhost` included. `ASSET_R2_ENDPOINT` is ignored in a production build, and must be on this machine.

With the same variables in the shell, `npx vitest run src/lib/projectAssets` also runs `store.r2.db.test.ts`, which sends real files through the local bucket. Without them it is skipped, in CI too. `store.locks.db.test.ts` needs a Postgres with several connections, and runs in the engine-journeys job of `ci.yml`.
