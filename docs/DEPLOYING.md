# Deployment Notes

## Run database migrations before deploying new code

When a release includes new Prisma migrations
(`packages/core-storage/prisma/migrations/`), they must be applied with
`migrate:deploy` **before** the new backend and media service start. The new
code reads and writes the new columns, so running it against the old schema
makes those queries fail.

`./scripts/deploy.sh deploy-prod` does this for you. After pulling the new
images it:

1. starts only the database and waits until it is ready,
2. runs `migrate:deploy` using the new backend image (which contains the new
   migrations),
3. only then starts the new services.

If the migrations fail, the deploy stops and the previous services keep
running. Running `migrate:deploy` again is harmless: it only applies
migrations that haven't already been applied.

If you deploy some other way, apply the migrations yourself first, e.g. for a
local or self-hosted setup:

```bash
pnpm --filter @wavtopia/core-storage migrate:deploy
```

### Migrations that need this

- `20261212000000_add_stem_and_full_track_quota_seconds`: adds
  `stems.quota_seconds` and `tracks.full_track_quota_seconds`, and fills them
  in for existing tracks and stems. The backend and media service use these
  columns for quota charges and refunds.
