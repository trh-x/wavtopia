# Wavtopia

<img src="wavtopia-icon.png" alt="Wavtopia Icon" width="128" height="128" />

A modern web platform for sharing and downloading multi-track music files. Wavtopia allows you to upload tracker music files (.xm, .it, .s3m, .mod formats) and automatically converts them into individual WAV stems and a full track WAV file.

## Features

- **Track Management**: Upload, manage, and share your music tracks
- **Audio Conversion**: Automatic conversion of .xm, .it, .s3m, and .mod files to WAV format
- **Stem Extraction**: Split tracks into individual instrument stems
- **Multi-format Downloads**:
  - Download the original tracker file (.xm, .it, .s3m, .mod)
  - Download the full track as WAV
  - Download individual instrument stems as WAV
- **Real-time Playback**: Play and preview tracks directly in the browser
- **Modern UI**: Responsive design that works on desktop and mobile
- **Secure Access**: User authentication and personal track management

## Tech Stack

- Frontend: React, TypeScript, Vite, TailwindCSS, Tone.js
- Backend: Node.js, Express, TypeScript, Prisma
- Database: PostgreSQL
- Storage: MinIO/S3
- Audio Processing: FFmpeg, libxmp

## Development

### Prerequisites

- Node.js >= 18
- pnpm >= 8
- Docker with Docker Compose, which runs PostgreSQL, MinIO and Redis for
  development (`pnpm services:up`)
- FFmpeg
- libxmp
- milkycli utility (see below)
- schismtracker application (see below)

### `milkycli` Installation

The project requires the `milkycli` utility from MilkyTracker for converting XM files to WAV format. This utility is included as a git submodule from [this open pull request](https://github.com/milkytracker/MilkyTracker/pull/372).

When cloning the repository, make sure to initialize the submodules:

```bash
# If cloning for the first time:
git clone --recursive https://github.com/your-repo/wavtopia.git

# If you've already cloned the repository:
git submodule update --init --recursive

# Pulling dependency changes into this repo:
git submodule update --remote
git add packages/media/deps/milkytracker packages/media/deps/schismtracker && git commit
```

The media service's Dockerfile will automatically build and install both the `milkycli` utility and Schism Tracker during container build.

For local development, build `milkycli` from the submodule. Build outside the
submodule's directory, so that it stays unchanged:

```bash
# Build dependencies (Ubuntu/Debian; see packages/media/Dockerfile.tools).
# The Dockerfile installs libjack-dev, but on a desktop system that already has
# JACK 2 (libjack-jackd2-0) installed, libjack-jackd2-dev is the one that fits.
sudo apt-get install build-essential cmake libsdl2-dev libjack-jackd2-dev librtmidi-dev zlib1g-dev

cmake -S packages/media/deps/milkytracker -B /tmp/milkytracker-build -DCMAKE_BUILD_TYPE=Release
cmake --build /tmp/milkytracker-build --target milkycli -j"$(nproc)"
sudo install -m 755 /tmp/milkytracker-build/src/tools/milkycli/milkycli /usr/local/bin/
```

The media service looks for it in `/usr/local/bin`; set `MILKYCLI_PATH` in
`.env.local` if it is elsewhere.

Note: MilkyTracker submodule is a temporary requirement until [PR #372](https://github.com/milkytracker/MilkyTracker/pull/372) is merged into MilkyTracker's main branch.

### `schismtracker` Installation

Schism Tracker is used for additional module file format support and conversion. The media service's Docker image builds Schism Tracker from source to support multiple architectures.

For local development, build it from the submodule, as the Docker image does.
`autoreconf` writes into the source tree, so build from an exported copy to
leave the submodule unchanged:

```bash
# Build dependencies (Ubuntu/Debian; see packages/media/Dockerfile.tools)
sudo apt-get install build-essential automake autoconf-archive libtool libflac-dev perl pkgconf libsdl2-dev libutf8proc-dev

mkdir -p /tmp/schismtracker-build
git -C packages/media/deps/schismtracker archive HEAD | tar -x -C /tmp/schismtracker-build
cd /tmp/schismtracker-build && autoreconf -i && mkdir -p build && cd build \
  && ../configure --with-alsa=no && make -j"$(nproc)"
sudo install -m 755 /tmp/schismtracker-build/build/schismtracker /usr/local/bin/
```

The media service looks for it in `/usr/local/bin`; set `SCHISMTRACKER_PATH`
in `.env.local` if it is elsewhere (on macOS, for example,
`/Applications/Schism Tracker.app/Contents/MacOS/schismtracker`).

### Installation Steps

1. Install system dependencies:

```bash
# macOS
brew install ffmpeg libxmp

# Ubuntu/Debian
sudo apt-get update
sudo apt-get install ffmpeg libxmp4
```

2. Install project dependencies:

```bash
pnpm install
```

3. Set up environment variables:

```bash
# Copy the example env file, then edit .env.local with your configuration
cp .env.local.example .env.local

# Copy the variables each package needs into packages/*/.env
./scripts/distribute-env.sh .env.local
```

The root `.env.local` is the only one to edit: the package `.env` files are
generated from it. `pnpm dev`, `pnpm dev:backend` and `pnpm dev:media`
regenerate them when `.env.local` changes (see `distribute-env-if-needed.sh`
below). The frontend needs no env file. Production uses `.env.production`
instead (see [docs/DEPLOYING.md](docs/DEPLOYING.md)).

4. Start PostgreSQL, MinIO and Redis, and set up MinIO:

```bash
# docker compose --env-file .env.local --profile development up -d
pnpm services:up

# Create the bucket and the application's MinIO user (MINIO_USER and
# MINIO_PASSWORD), logging in as MINIO_ROOT_USER
pnpm minio:setup
```

The `minio/minio` image can no longer be pulled from Docker Hub; see
[docs/KNOWN_ISSUES.md](docs/KNOWN_ISSUES.md) for how to get a copy.

5. Initialize the database:

```bash
# Set up the database schema and run migrations
pnpm db:setup

# Create an admin user and enable required feature flags
pnpm db:bootstrap
```

6. Start development servers:

```bash
# Start all services
pnpm dev

# Or start services individually:
pnpm dev:frontend
pnpm dev:backend
```

### Utility Scripts

The `scripts/` directory contains several utility scripts:

- `deploy.sh`: Main deployment script with several commands:
  - `setup-remote`: Configure remote Docker context and registry for deployment
  - `deploy-prod`: Deploy all services to production
  - `bootstrap-prod`: Bootstrap the production database with an admin user
  - Run `./scripts/deploy.sh --help` for all available commands
- `apply-arch-lockfile.sh`: Applies architecture-specific lockfile for better dependency management
- `update-arch-lockfile.sh`: Updates the architecture-specific lockfile
- `distribute-env.sh`: Distributes environment variables to package-specific env files:
  - Takes a root env file and creates package-specific versions: `.env.local`
    makes `packages/*/.env`, and `.env.production` makes `packages/*/.env.production`
  - Only includes variables used by each package's config.ts
  - Usage: `./scripts/distribute-env.sh .env.production`
- `distribute-env-if-needed.sh`: Runs `distribute-env.sh` only when a package's
  env file is missing or older than the root one (or its `config.ts`).
  `pnpm dev`, `pnpm dev:backend` and `pnpm dev:media` run it for the root
  `.env.local`, so package `.env` files stay in step with it. If there is no root
  `.env.local`, it does nothing. A package `.env` it didn't generate (one written by hand) is saved
  as `.env.bak` before it is overwritten.
- `sync-prod-to-dev.sh` (`pnpm sync:prod-to-dev`): Copies production's database
  and MinIO files into the local development services. It replaces the local
  database. See "Copying production data to a dev machine" in
  [docs/DEPLOYING.md](docs/DEPLOYING.md).

### Database Management

The project includes several database-related commands:

- `pnpm db:setup`: Initialize the database schema and run migrations
- `pnpm db:bootstrap`: Create an admin user and set up required feature flags
  - Can be run with arguments: `-u <username> -e <email> -p <password>`
  - Will prompt for missing values if not provided
- `./scripts/deploy.sh bootstrap-prod`: Bootstrap the production database (must run `setup-remote` first)

### Docker Services

The project supports both local development and containerized services using Docker Compose profiles:

#### Local Development

For local development, you can run core dependencies (PostgreSQL, MinIO, Redis) while developing services locally:

```bash
# Start core dependencies (docker compose --env-file .env.local --profile development up -d)
pnpm services:up

# If port 5432 is taken, set POSTGRES_HOST_PORT in .env.local (and the port in
# DATABASE_URL to match) to publish PostgreSQL on another port

# Stop them again with:
pnpm services:stop

# Then run services locally:
pnpm dev:media

# Or run all services locally:
pnpm dev
```

Services will be available at:

- Frontend: http://localhost:5173
- Backend API: http://localhost:3002
- Media Service: http://localhost:3001 (when running locally)
- PostgreSQL: localhost:5432
- MinIO: localhost:9000 (API) and localhost:9001 (Console)
- Redis: localhost:6379

#### Production Setup

For running services in containers:

```bash
# Build the workspace (required for media service)
docker compose --profile build build workspace

# Run specific services (e.g., media service)
docker compose --profile production up media

# Run all production services (including core dependencies)
docker compose --profile production up
```

Available profiles:

- `build`: For building service containers
- `production`: For running production-ready services
- `development`: For running development dependencies (database, storage, cache)

Each service has its own Dockerfile and can be configured via environment variables. See `.env.production.example` for available options.

### Testing

Tests use [Vitest](https://vitest.dev/). There are two kinds:

- **Unit tests** (`pnpm test`) cover all packages and need no services. Frontend
  tests run in jsdom, in the `America/New_York` timezone so that UTC/local time
  mix-ups are caught.
- **Integration tests** (`pnpm test:integration`) run the backend and media
  service routes and queue processors against a real PostgreSQL and Redis.
  MinIO, the media service (from the backend) and the audio tools are faked.

```bash
pnpm test                 # Unit tests for all packages
pnpm test:watch           # Unit tests in watch mode
pnpm test:coverage        # Unit tests with a coverage report

pnpm test:services:up     # Start the test database and Redis (docker-compose.test.yml)
pnpm test:integration     # Integration tests (resets the test database)
pnpm test:services:down

pnpm typecheck            # Type check all packages
```

The test services use ports 5433 (PostgreSQL) and 6380 (Redis), so they can run
alongside the development services. Set `TEST_DATABASE_URL`, `TEST_REDIS_HOST`
or `TEST_REDIS_PORT` to use other instances. Tests live in each package's
`test/` directory (`src/**/*.test.ts(x)` for the frontend); integration tests
are named `*.int.test.ts`.

The tests also run in CI (`.github/workflows/test.yml`).

Issues found while writing the tests, but not yet fixed, are listed in
[docs/KNOWN_ISSUES.md](docs/KNOWN_ISSUES.md).

### Project Structure

```
wavtopia/
├── packages/
│   ├── frontend/        # React frontend application
│   │   ├── src/        # Source files
│   │   └── public/     # Static assets
│   │
│   └── backend/        # Express backend application
│       ├── src/        # Source files
│       └── prisma/     # Database schema and migrations
│
└── README.md          # This file
```

## API Documentation

The backend provides the following main endpoints:

### Authentication

- `POST /api/auth/signup` - Create a new user account
- `POST /api/auth/login` - Log in to existing account
- `GET /api/auth/me` - Get current user info
- `GET /api/auth/users/lookup?email=` - Find a user by email (returns their id and username)

### Track

- `POST /api/track` - Upload a new track
- `GET /api/track/:id` - Get track details
- `PATCH /api/track/:id` - Update track details
- `DELETE /api/track/:id` - Delete a track
- `GET /api/track/:id/original` - Download file in original format
- `GET /api/track/:id/full` - Download full track WAV
- `GET /api/track/:id/stem/:stemId` - Download stem WAV

### Tracks

- `GET /api/tracks` - List all tracks owned by the current user
- `GET /api/tracks/public` - List all public tracks
- `GET /api/tracks/shared` - List all tracks shared with the current user
- `GET /api/tracks/available` - List all tracks that are accessible to the current user

## Troubleshooting

### Common Issues

1. **"No token provided" error when downloading**

   - Make sure you're logged in
   - Try logging out and back in
   - Check that your token is being stored correctly in localStorage

2. **File upload fails**

   - Check that your file is in a supported format (xm, it, mod)
   - Ensure the file size is under 50MB
   - Verify MinIO is running and accessible

3. **Audio playback issues**
   - Click anywhere on the page first (browser autoplay policy)
   - Check that your browser supports the Web Audio API
   - Verify the track has finished processing

### Environment Setup

All variables are set in the root `.env.local`; see `.env.local.example` for the full
list. If a service doesn't pick up a change, check that its generated
`packages/*/.env` is up to date, or run `./scripts/distribute-env.sh .env.local`.

## License

MIT
