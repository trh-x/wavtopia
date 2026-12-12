# Known Issues

These issues came up while the test suite was being added. They were left
unfixed because each one needs a product or infrastructure decision first. None
of them has a test yet. When you fix one, add a test that describes the
intended behaviour, then remove it from this list.

## Security

### SVG cover art can carry scripts

`GET /api/track/:id/cover` (`packages/backend/src/routes/track/media.ts`)
serves `.svg` cover art as `image/svg+xml` from the API origin. A user can
upload an SVG that contains `<script>`. It runs if someone opens the cover URL
directly, though not when the SVG is shown through `<img>`.

Options:

- Reject SVG uploads.
- Sanitise SVGs on upload.
- Serve them with `Content-Security-Policy: sandbox` and
  `Content-Disposition: attachment`, or from a separate origin.

### The media service has no authentication

The media service (`packages/media`, port 3001) accepts any request. It can
queue conversions, deletions and file cleanups. `docker-compose.yml` binds it
to `127.0.0.1` and file URLs are restricted to the upload directory, but
anything that can reach the port can still drive it.

Options:

- A shared secret header between the backend and the media service.
- Network isolation, so only the backend can reach it.

## Rate limiting

### Client IPs are wrong behind a proxy

Play events from anonymous users are rate limited per `req.ip`
(`packages/backend/src/routes/track/usage.ts`). The backend doesn't set
Express's `trust proxy`. Behind a reverse proxy or load balancer, every
anonymous user therefore shares the proxy's IP and one rate limit.

The fix is to set `app.set("trust proxy", …)` to match the deployment's
proxy hops. Getting it wrong lets clients spoof `X-Forwarded-For`, so it
should be configurable rather than set to `true`.

## Storage quota

### Some upload routes skip the quota check

Only `POST /api/track` runs `checkStorageQuota` before accepting files. These
routes accept uploads without checking it:

- `PATCH /api/track/:id`: replaces the full track or cover art.
- `POST /api/track/:id/stem`: adds a stem to a fork.
- `PATCH /api/track/:id/audio`: replaces a fork's full track.

The media service still charges quota when it processes the files, and full
track replacement fails over capacity. However, a user who is already over
quota can upload, and the files reach disk before anything rejects them. Decide
whether each route should reject over-quota users up front, as track creation
does.

## Audio

### Mixed full tracks are quieter than their stems

`buildMixCommand` (`packages/media/src/services/audio-mixer.ts`) mixes stems
with FFmpeg's `amix`. By default `amix` divides each input's volume by the
number of inputs. A track regenerated from many stems is therefore much quieter
than the original.

Options:

- Add `normalize=0`, and handle clipping with a limiter.
- Apply a fixed gain afterwards.

Either way, the result needs listening tests on real tracks.

## Resolved since the test suite was added

- **Fork-of-fork file sharing and quota refunds.** Each stem and full track now
  records the quota it was charged (`Stem.quotaSeconds`,
  `Track.fullTrackQuotaSeconds`). Files are deleted only when nothing else
  references them (`isFileReferencedElsewhere`).
