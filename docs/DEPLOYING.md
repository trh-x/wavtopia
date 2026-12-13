# Deployment Notes

## Before deploying from a machine

`./scripts/deploy.sh` builds the images locally, from the working tree (not
a particular branch or commit), and runs Docker commands on the production
server through a Docker context. A machine needs two things set up first.

### The `wavtopia-prod` Docker context

The production commands (`deploy-prod`, `verify-prod-volumes`,
`bootstrap-prod`, `seed-prod`, `test-registry`) use a Docker context named
`wavtopia-prod`, which connects to the server over SSH. Create it with:

```bash
./scripts/deploy.sh setup-remote
```

It asks for the host, SSH user and port, tests the connection, and offers to
start the image registry on the server if there isn't one. Check that the
context exists with `docker context ls`. The script switches to it while it
deploys and back to `default` afterwards; if a deploy is interrupted, check
that `docker context show` is `default` again before building anything.

### `.env.production`

Production takes its whole environment from `.env.production` in the
repository root. Copy `.env.production.example` and fill it in:

```bash
cp .env.production.example .env.production
```

Hosts in it are Docker Compose service names (`postgres`, `minio`, `redis`,
`http://media:3001`), as the services reach each other over the compose
network. It is used in two ways:

- **The backend and media images.** Every build command runs
  `./scripts/distribute-env.sh .env.production`, which writes
  `packages/*/.env.production`, and the image builds copy those files in. A
  change to them therefore takes effect only when the images are rebuilt and
  redeployed.
- **The PostgreSQL, MinIO and Redis containers.** The production commands run
  Docker Compose with `--env-file .env.production`, so the containers'
  credentials (`POSTGRES_*`, `MINIO_ROOT_*`, `REDIS_USERNAME`,
  `REDIS_PASSWORD`) come from the same file as the services'. PostgreSQL only
  uses its credentials when its data volume is first created, but MinIO and
  Redis take theirs each time their containers are created.

The production commands stop if the file is missing. Nothing from
`.env.local`, the local development environment, is deployed: Compose doesn't
read it unless it's passed with `--env-file`, and `.dockerignore` keeps the
`packages/*/.env` files generated from it out of the image builds.

Before these files were renamed, the local environment was `.env` and the
production one `.env.docker`, and Compose read the deploying machine's `.env`
for the containers' credentials. On a machine set up before then, rename them,
and delete the old generated package files:

```bash
mv .env .env.local
mv .env.docker .env.production
rm -f packages/*/.env.docker
```

## Copying production data to a dev machine

`pnpm sync:prod-to-dev` (`./scripts/sync-prod-to-dev.sh`) copies production's
database and MinIO files into the local development services, to debug with
real data. It only reads from production, through the `wavtopia-prod` context,
and needs `.env.production` (for the MinIO credentials) and the local services
running (`pnpm services:up`). Stop `pnpm dev` first. Locally, it:

1. dumps production's database with `pg_dump`, then drops the local `public`
   schema and restores the dump into it, so **the local database is
   replaced**,
2. runs `migrate:deploy`, to apply any migrations the working tree has that
   production doesn't yet,
3. opens an SSH tunnel to production's MinIO and runs `mc mirror --remove`
   (from the MinIO image) to make the local bucket match production's. Files
   already copied are skipped, so a second run is quicker.

Use `--db-only` or `--files-only` to copy one of the two, and `-y` to skip the
confirmation. The local Redis queues are left alone. Copying the files needs
Docker's host networking, which Docker Desktop on macOS doesn't support
reliably, so on a Mac the script stops unless it's given `--db-only`.

The copy includes users' email addresses and password hashes, and the dump is
deleted when the script exits. Production passwords work locally; production
login tokens don't, as long as the local `JWT_SECRET` differs from
production's.

## Run database migrations before deploying new code

When a release includes new Prisma migrations
(`packages/core-storage/prisma/migrations/`), they must be applied with
`migrate:deploy` **before** the new backend and media service start. The new
code reads and writes the new columns, so running it against the old schema
makes those queries fail.

`./scripts/deploy.sh deploy-prod` does this for you. After pulling the new
images it:

1. starts only the database and waits until it is ready,
2. stops the old backend and media service (waiting up to two minutes for
   in-progress jobs to finish; the new media service retries any that don't),
   so that nothing writes to the database between the migration and the new
   code starting,
3. runs `migrate:deploy` using the new backend image (which contains the new
   migrations),
4. only then starts the new services.

The backend and media service are therefore briefly unavailable during a
deploy. If the migrations fail, the deploy stops and restarts the previous
services. Running `migrate:deploy` again is harmless: it only applies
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
- `20261212000001_add_storage_charge_transferred_notification`: adds the
  `STORAGE_CHARGE_TRANSFERRED` notification type, sent when a fork inherits
  the charge for audio it shares with another track.

## Required environment variables

In production (`NODE_ENV=production`), the backend and media service refuse
to start without these. Set them in `.env.production` and run
`./scripts/distribute-env.sh .env.production`, which `deploy.sh` also does.

- `JWT_SECRET`: the secret for signing login tokens. Generate it once and
  keep it, as changing it logs everyone out.
- `MEDIA_SERVICE_TOKEN`: a shared secret the backend sends to the media
  service with every request. The script gives both services the same value.
  Generate it with `openssl rand -hex 32`. `packages/media/scripts/trigger-cleanup.sh`
  also needs it, from the environment or `--token`.

Both services must also use the same `UPLOAD_DIR` (default `/tmp/uploads`),
as the media service only reads uploads from that directory. The default
works with `docker-compose.yml`, which mounts the same volume at `/tmp` in
both containers.

## Reverse proxy and client IPs

Anonymous play counts are rate limited per client IP. The backend takes the
client IP from `X-Forwarded-For` when the request comes from a trusted proxy,
set by `TRUST_PROXY`. The default (`loopback, linklocal, uniquelocal`) trusts
nginx on the same host, including through Docker's published ports, where the
backend sees Docker's bridge gateway address.

This assumes the backend port is reachable from the host alone, as
`docker-compose.yml` sets up by binding it to `127.0.0.1`. Clients whose own
address is private can still fake their IP, as Express trusts them like a
proxy. That includes users on the same LAN as the server, even through nginx.
The only effect is on anonymous play rate limits. To rule it out, set
`TRUST_PROXY` to the proxy's exact address, e.g. Docker's bridge gateway.

## Media service port

`docker-compose.yml` publishes the media service on `127.0.0.1:3001`. Within
Docker, the backend container can reach it over the Docker network at
`http://media:3001`. If `MEDIA_SERVICE_URL` uses that address and nothing on
the host calls the media service directly, you can remove the published port.
