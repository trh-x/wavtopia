# Agent instructions

Wavtopia is a web platform for sharing tracker music (.xm, .it, .s3m, .mod).
Uploaded modules are converted into a full-track WAV and per-instrument WAV
stems. See [README.md](README.md) for setup and the API overview.

## Repository layout

A pnpm workspace (`packages/*`):

- `packages/frontend`: React, Vite, TailwindCSS and Tone.js app (port 5173).
- `packages/backend`: Express API (port 3002). It uses Redis and calls the
  media service.
- `packages/media`: Express media service (port 3001). It runs BullMQ queues
  in Redis that convert modules with FFmpeg, `milkycli` and Schism Tracker,
  and clean up files. The `deps/milkytracker` and
  `deps/schismtracker` directories are git submodules: do not edit them.
- `packages/core-storage`: a shared library with the Prisma schema
  (`prisma/schema/`) and migrations (`prisma/migrations/`), the Prisma client, MinIO/S3 storage, shared config
  and CLI tools (`src/cli/`).

Other docs: `docs/DEPLOYING.md`, `docs/DEBUGGING.md` and `docs/KNOWN_ISSUES.md`.

## Commands

Use pnpm, never npm, npx or yarn (for example `pnpm exec prisma`, not
`npx prisma`). Node version: see `.nvmrc`.

```bash
./scripts/apply-arch-lockfile.sh && pnpm install   # or: pnpm arch-install
pnpm dev                    # all packages
pnpm typecheck              # builds core-storage, then type checks everything
pnpm lint                   # note: backend and frontend lint with --fix
pnpm test                   # unit tests, no services needed
pnpm test:services:up       # test PostgreSQL (5433) and Redis (6380)
pnpm test:integration       # backend + media integration tests (resets the test DB)
pnpm test:services:down
```

To run one package's tests: `pnpm --filter @wavtopia/backend test`.

CI (`.github/workflows/test.yml`) runs typecheck, unit tests and integration
tests. Run all three before calling a change done.

### Lockfiles

`pnpm-lock.yaml` is copied from `pnpm-lock.amd64.yaml` or
`pnpm-lock.arm64.yaml`, whichever matches the machine. When dependencies
change, the architecture-specific lockfile must be updated too. The script
`./scripts/update-arch-lockfile.sh` does this, but it deletes every
`node_modules` directory and regenerates the lockfile from scratch, so ask
before you run it.

## Code conventions

- **Prisma**: in backend, media and frontend code, import Prisma types and the
  client from `@wavtopia/core-storage`, never from `@prisma/client`. If a type
  is missing, add it to the re-exports in `packages/core-storage/src/index.ts`.
- **Schema changes**: the schema is split across
  `packages/core-storage/prisma/schema/*.prisma` (Prisma's schema folder
  feature). After editing it, create a migration against the development
  database with
  `pnpm --filter @wavtopia/core-storage exec prisma migrate dev --name <name>`.
  Do not edit migrations that have already been applied.
- **Functions**: use the `function` keyword by default. Use arrow functions
  only for callbacks and for functions returned from other functions.
- **React components**: one component per file, and the file name matches the
  PascalCase component name. Use a typed `Props` interface. Move reusable logic
  into hooks.
- **Organization**: group code by feature (components, hooks, utils and types
  together), not by technical layer. Shared and infrastructure code is the
  exception.
- **Config**: environment variables are read only in each Node package's
  `src/config.ts`. The backend and media service export
  `loadConfig(env = process.env)`, so read variables there as `env.NAME`.
  That keeps the config testable, and it lets `scripts/distribute-env.sh` find
  the variables. Add new variables to the root `.env.example` as well.
- **Scope**: keep changes focused. Do not remove or rewrite unrelated code or
  comments, and do not reorganize code that the task doesn't need changed.

## Tests

- Tests use Vitest and live in each package's `test/` directory. Frontend
  tests are `src/**/*.test.ts(x)`, run in jsdom and use the
  `America/New_York` timezone.
- Integration tests are named `*.int.test.ts`. They use a real PostgreSQL and
  Redis, and fake MinIO, the audio tools, and the media service as the backend
  sees it.
- Node package tests resolve `@wavtopia/core-storage` to its TypeScript source
  (see `vitest.shared.ts`), so you don't need to rebuild it before running
  tests.
- When you fix a bug, add a test for the intended behaviour. If you find an
  issue and don't fix it, record it in `docs/KNOWN_ISSUES.md`.

## Deployment

Read [docs/DEPLOYING.md](docs/DEPLOYING.md) before changing anything that
affects deployment.

- **Never deploy on your own.** Don't run `./scripts/deploy.sh deploy-prod`,
  `up-prod`, `bootstrap-prod`, `seed-prod`, `setup-remote`, `down-volumes` or
  `clean` unless the user asks for that exact command in this session. These
  commands touch the production server, or they delete containers, volumes
  and data.
- **Migrations run before the new code starts.** `deploy-prod` stops the old
  backend and media service, runs `migrate:deploy` from the new backend image,
  and only then starts the new services. Code may therefore rely on its own
  migrations having been applied, and migrations don't need to keep the old
  code working. However, rolling back to older images doesn't undo
  migrations. Point out any migration that is destructive (dropping or
  renaming columns, or rewriting data) so it gets a deliberate decision.
- **List new migrations in DEPLOYING.md.** If a migration changes data the
  services depend on, add it to "Migrations that need this" with a short
  description.
- **Production environment variables.** When `NODE_ENV=production`, the
  backend refuses to start without `JWT_SECRET` and `MEDIA_SERVICE_TOKEN`,
  and the media service refuses to start without `MEDIA_SERVICE_TOKEN`. If you add a variable that production needs, do all
  of the following:
  - read it in the package's `loadConfig(env)`, so that `distribute-env.sh`
    copies it from `.env.docker`
  - add it to `.env.example`
  - document it in DEPLOYING.md
  - make the service fail at startup in production if the value is missing,
    rather than later at runtime
- **Shared settings.** The backend and media service must use the same
  `UPLOAD_DIR` and `MEDIA_SERVICE_TOKEN`. Keep the `docker-compose.yml`
  volumes and environment consistent between the two.
- **Ports.** Every port published in `docker-compose.yml` is bound to
  `127.0.0.1`, and public traffic comes in through nginx on the host. Don't
  publish ports on all interfaces: rate limiting relies on this through
  `TRUST_PROXY`.
- **Docker images.** The backend and media images build on the workspace
  image (`Dockerfile`). The media image also builds on the tools image
  (`packages/media/Dockerfile.tools`), which compiles the tracker tools from
  the submodules. If you change a Dockerfile or the compose files, check that
  the images still build with `./scripts/deploy.sh build-services`. It only
  builds and doesn't push, but it uses the active Docker context. Check that
  `docker context show` is `default` first, not `wavtopia-prod`.

## Commits

- Do not co-sign commits: never add a `Co-Authored-By:` trailer (or any other AI attribution line) to commit messages or pull request descriptions.
