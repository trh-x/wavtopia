# Known Issues

Issues found while the test suite was being added, but not fixed at the time,
are listed here. When you fix one, add a test that describes the intended
behaviour, then move it to the resolved list.

### The MinIO image can no longer be pulled

`docker-compose.yml` uses `minio/minio`, which was removed from Docker Hub in
September 2026; pulls fail with "pull access denied". Reportedly quay.io no
longer allows anonymous pulls of it either. `deploy-prod` therefore keeps the
copy of the image already on the server, which dates from 2025. A new server,
or one without the image, can't start MinIO. Advisories published in 2026
reportedly affect the last free MinIO releases, so the old image shouldn't be
kept for long, even though MinIO's ports are bound to `127.0.0.1`.

Fixing this means choosing a replacement: a maintained MinIO build from
another registry, a MinIO image built from source, or another S3-compatible
store (which would need its data migrated).

Until then, a development machine can copy the server's image over the
`wavtopia-prod` Docker context (see DEPLOYING.md), which only reads from the
server:

```bash
docker --context wavtopia-prod save minio/minio:latest | docker --context default load
```

### The backend and media service crash if MinIO isn't ready

Both services connect to MinIO at startup and exit if it refuses the
connection. `docker-compose.yml` only waits for MinIO's container to start
(`condition: service_started`), not for MinIO to accept connections, so on a
deploy or a server restart they can crash several times before MinIO is
ready. In production, `restart: unless-stopped` restarts them until it is;
without it they would stay down. A health check on MinIO with
`condition: service_healthy`, or retrying the connection at startup, would
fix it.

### Redis rejected part of its saved data when loading it

When production Redis restarted in December 2026, loading its append-only
file logged many `NOPERM ACLs rules changed between the moment the
transaction was accumulated and the EXEC call` errors, and skipped those
transactions. The skipped data was old queue state from January 2026, so
nothing current was lost, but the cause isn't known: possibly the ACL setup in
`docker-compose.yml`'s Redis config (`user default off`, with the user created
in the config file) interacting with how Redis replays `MULTI`/`EXEC` from the
file. If it isn't fixed, queued jobs could be lost on a restart.

### Frontend deployment isn't documented

`deploy-prod` deploys only the backend and media service. DEPLOYING.md doesn't
say how the frontend is built and deployed, and `deploy.sh` only reminds you
to do it.

### Docker Compose warns that buildx isn't installed

Builds on the deploy machine log `Docker Compose is configured to build using
Bake, but buildx isn't installed`. They work, using the classic builder.
Installing the `docker-buildx` plugin there would remove the warning.

### Licence download terms aren't enforced

Licences have `allowsSharing`, `allowsStemSeparation` and
`allowsStemSharing` fields, and the track page shows them (`LicenseCard`),
but no route checks them. The download routes (`GET /:id/full.:format`,
`GET /:id/stem/:stemId.:format` and `GET /:id/original` in
`packages/backend/src/routes/track/media.ts`) only check that the user can
access the track. So anyone with access can download the full track, the
stems and the original of a track whose licence shows them as not allowed.
In production, one track uses "All Rights Reserved", which sets all three
to false. The only licence term that's enforced is `allowsRemixing`, which
the fork route checks.

Fixing this means deciding what each field should block, for example
whether `allowsSharing: false` hides all downloads, or only lossless ones.
If module tracks move to browser playback
(`docs/plans/browser-module-playback.md`), these terms could only be
advisory for them, because the browser has the module.

### Many tracks have no total storage charge, so re-rendering charges them in full

Nine of the 25 production tracks (for example Klone, Zion Wave and Tread
Softly) have no `totalQuotaSeconds`, though their full track and stems have
per-part charges. Deleting such a track refunds nothing, as if it was never
charged. The re-render CLI charges the difference from the stored total, so
for these it charges the whole new total: about 4,000 to 5,000 seconds
each, roughly 45,000 seconds in all for their owner.

That has to be settled before phase 5 of
[the browser playback plan](plans/browser-module-playback.md) re-renders the
production tracks. It needs a decision: either the tracks were charged
(their owner's usage includes them) and their total should be filled in
from their parts first, or they weren't and re-rendering shouldn't charge
them. Phase 5 also stops charging for module stems, which shrinks every
module track's charge to its full track.

## Resolved

### Old original files were left in the server's upload directory

`/tmp/uploads` in production held 12 original files (11 modules and a cover)
from February 2025, uploaded before the conversion job deleted local uploads
once a track was converted. Each had an identical copy in MinIO that its
track uses, so they were deleted in December 2026.

### SVG cover art could carry scripts

Cover art is served from the app's origin (`GET /api/track/:id/cover`). Before
this fix, an uploaded SVG containing `<script>` would run if someone opened the
cover URL directly.

- Cover art must now be a PNG, JPEG, GIF or WebP file. SVG is refused, on the
  backend and in the upload forms.
- Every cover is served with a sandboxing `Content-Security-Policy` and
  `X-Content-Type-Options: nosniff`, so SVGs uploaded before the fix can't run
  scripts either.
- The other upload fields now only accept audio files. Previously any field
  accepted any image.

### The media service had no authentication

The media service now requires `Authorization: Bearer <MEDIA_SERVICE_TOKEN>`
on every `/api/media` request. The backend sends it, and both services refuse
to start in production without the token. `/health` stays open. See
[DEPLOYING.md](DEPLOYING.md).

### Client IPs were wrong behind a proxy

The backend now sets Express's `trust proxy` from `TRUST_PROXY`, which defaults
to `loopback, linklocal, uniquelocal`. Requests arriving through nginx on the
same host, or through Docker's bridge network, therefore use the client IP from
`X-Forwarded-For`, and each anonymous listener has their own play rate limit.
Before, all of them could share the proxy's IP and therefore one limit.

### Some upload routes skipped the quota check

Users over quota are now refused (413) when:

- adding a stem to a fork (`POST /api/track/:id/stem`),
- replacing a fork's full track (`PATCH /api/track/:id/audio`),
- replacing a stem's audio (`PATCH /api/track/:id/stem/:stemId` with a file).

Renaming a stem is still allowed over quota. `PATCH /api/track/:id` doesn't
accept audio, and cover art doesn't count towards the quota, so it needs no
check.

### Mixed full tracks were quieter than their stems

`buildMixCommand` now uses `amix` with `normalize=0`. By default `amix`
divides each input by the number of inputs, so a track regenerated from N
stems came out N times quieter, and adding or deleting a stem changed the
level of every other stem.

When the sum goes over full scale, for example after a fork adds a loud stem,
a limiter (`alimiter`, ceiling about -0.26 dBFS, auto-level off, delay
compensated) stops it clipping in the 16-bit output.

These were checked with FFmpeg 5.1, as installed in the media image:

- A mix that doesn't clip matches the exact sum of the stems.
- A mix whose sum would peak at +2.7 dBFS is held at the ceiling, with no
  clipping.

### Fork-of-fork file sharing and quota refunds

Each stem and full track now records the quota it was charged
(`Stem.quotaSeconds`, `Track.fullTrackQuotaSeconds`). Files are deleted only
when nothing else references them (`isFileReferencedElsewhere`).
