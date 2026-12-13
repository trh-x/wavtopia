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
to start without these. Set them in `.env.docker` and run
`./scripts/distribute-env.sh .env.docker`, which `deploy.sh` also does.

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
