# Files stored with a project

Models and textures imported in the editor are stored in the private assets bucket, and put back when the project is opened. Design: `specs/2026-12-22-project-assets.md`. Limits: `web/src/lib/config/projectAssets.ts`.

**It is off until the steps below are done.** While it is off, imports work as before and the editor says: "Files you import here will not survive a reload." Nothing else depends on it.

## Turning it on

Only the owner can do these steps. None of them has been done or tested on the production bucket.

1. **Database.** Migration `0016_project_assets.sql` adds three tables and changes nothing else. The production deploy applies it by itself, before the new code is live. Any other database needs `npm run db:migrate` first, even while the feature is off: the code that deletes projects and accounts reads these tables.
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

   A preview or staging site needs its own origin here, and should have its own bucket. The bucket stays private: every address is signed and lasts 5 minutes for an upload and 15 for a download.
3. **Expiry of `uploads/`.** Under Object lifecycle rules, add a rule that deletes objects with the prefix `uploads/` after 1 day. Abandoned uploads are stored there. Do not give the rule an empty prefix, which would delete everything.
4. **`infra/asset-postprocess`.** If this Worker is deployed, limit the bucket's event notification to the prefix `assets/`. Otherwise it reads every project file and writes a `.status.json` beside it. Deletion removes those as well, so this saves cost and is not needed for safety.
5. **Token.** The existing R2 token needs Object Read & Write on this bucket. Marketplace uploads already use it to write.
6. **Switch.** Set `PROJECT_ASSETS_ENABLED=true` beside the four `ASSET_…` variables, then deploy again. A new build is needed, because the bucket's address is written into the `Content-Security-Policy` header at build time.

Then check by hand, on staging first: import a GLB and a PNG, save, open the project in a private window, and see both. Delete the project, and see that its objects under `blobs/` are gone. CI cannot check the real bucket's CORS rule or how it treats checksums.

`CRON_SECRET` is not needed yet. The daily clean-up that needs it comes in a later change. Until then, a failed deletion is reported to Sentry (`projectAssets.release`) and its row stays in `asset_blobs` with `deleting_at` set, but nothing tries again:

```sql
SELECT object_key, deleting_at FROM asset_blobs WHERE deleting_at < now() - interval '1 hour';
```

## Turning it off

Set `PROJECT_ASSETS_ENABLED=false` and deploy. Stored files stay in the bucket, and projects open without them until it is on again. Deleting projects and accounts still deletes their files, as long as the four `ASSET_…` variables are set.

## Working on it locally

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

With the same variables in the shell, `npx vitest run src/lib/projectAssets` also runs `store.r2.db.test.ts`, which sends real files through the local bucket. Without them it is skipped, in CI too.
