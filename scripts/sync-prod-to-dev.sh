#!/bin/bash
# Copy production's database and stored files (MinIO) into the local
# development environment. It only reads from production; locally, it replaces
# the database and makes the MinIO bucket match production's.
set -euo pipefail

cd "$(dirname "$0")/.."

PROD_CONTEXT="wavtopia-prod"
# The production stack's Compose project; its volumes are wavtopia_*
PROD_PROJECT="wavtopia"
# The port production's MinIO is published on, on the server's 127.0.0.1
PROD_MINIO_PORT=9000
TUNNEL_PORT=19000

SYNC_DB=true
SYNC_FILES=true
ASSUME_YES=false

show_help() {
    cat <<EOT
Usage: $0 [options]

Copies production's PostgreSQL database and MinIO bucket into the local
development services (pnpm services:up). Production is only read from.

Locally, this:
  - replaces the whole database with production's, then applies any local
    migrations production doesn't have yet
  - makes the MinIO bucket match production's: changed files are copied, and
    files production doesn't have are deleted

Production's data includes users' email addresses and password hashes.

Options:
  --db-only            Copy only the database
  --files-only         Copy only the MinIO files (not supported on macOS)
  --tunnel-port <port> Local port for the SSH tunnel to production's MinIO
                       (default: $TUNNEL_PORT)
  -y, --yes            Don't ask for confirmation
  -h, --help           Show this help message
EOT
}

while [[ "$#" -gt 0 ]]; do
    case $1 in
        --db-only) SYNC_FILES=false ;;
        --files-only) SYNC_DB=false ;;
        --tunnel-port)
            if [[ ! "${2:-}" =~ ^[0-9]+$ ]]; then
                echo "Error: --tunnel-port needs a port number"
                exit 1
            fi
            shift; TUNNEL_PORT="$1" ;;
        -y|--yes) ASSUME_YES=true ;;
        -h|--help) show_help; exit 0 ;;
        *) echo "Unknown parameter: $1"; show_help; exit 1 ;;
    esac
    shift
done

if [ "$SYNC_DB" = false ] && [ "$SYNC_FILES" = false ]; then
    echo "Error: --db-only and --files-only can't be used together"
    exit 1
fi

# The file copy runs mc with --network host, to reach both the SSH tunnel and
# the local MinIO port. Docker Desktop on macOS doesn't support host networking
# reliably, so stop before changing anything rather than fail halfway through.
if [ "$SYNC_FILES" = true ] && [ "$(uname -s)" = Darwin ]; then
    echo "Error: Copying the MinIO files isn't supported on macOS: it needs Docker's host"
    echo "networking. Use --db-only to copy just the database."
    exit 1
fi

# Read a variable from an env file without printing it, taking the last
# assignment and removing surrounding quotes, as Docker Compose does
env_value() {
    local file="$1" name="$2"
    sed -n "s/^${name}=//p" "$file" | tail -n 1 \
        | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/"
}

for file in .env.local .env.production; do
    if [ ! -f "$file" ]; then
        echo "Error: $file is missing. See docs/DEPLOYING.md."
        exit 1
    fi
done

DUMP_FILE=""
TUNNEL_PID=""
DB_COPIED=false
cleanup() {
    local status=$?
    if [ "$status" -ne 0 ] && [ "$DB_COPIED" = true ]; then
        echo "The database was copied, but not the files. To retry them, run: $0 --files-only"
    fi
    if [ -n "$TUNNEL_PID" ]; then
        kill "$TUNNEL_PID" 2>/dev/null || true
    fi
    # The dump holds production's user data
    if [ -n "$DUMP_FILE" ]; then
        rm -f "$DUMP_FILE"
    fi
}
trap cleanup EXIT

local_compose=(docker compose --env-file .env.local --profile development)

# Check both ends before changing anything
echo "Checking connection to production server..."
if ! docker --context "$PROD_CONTEXT" info >/dev/null 2>&1; then
    echo "Error: Can't connect to the $PROD_CONTEXT Docker context."
    echo "See \"Before deploying from a machine\" in docs/DEPLOYING.md."
    exit 1
fi

prod_container() {
    docker --context "$PROD_CONTEXT" ps -q \
        --filter "label=com.docker.compose.project=$PROD_PROJECT" \
        --filter "label=com.docker.compose.service=$1" \
        --filter "label=com.docker.compose.oneoff=False"
}

for service in postgres minio; do
    if { [ "$service" = postgres ] && [ "$SYNC_DB" = true ]; } \
        || { [ "$service" = minio ] && [ "$SYNC_FILES" = true ]; }; then
        if [ -z "$("${local_compose[@]}" ps -q --status running "$service")" ]; then
            echo "Error: The local $service service isn't running. Start it with: pnpm services:up"
            exit 1
        fi
        if [ -z "$(prod_container "$service")" ]; then
            echo "Error: Production's $service container isn't running."
            exit 1
        fi
    fi
done

if [ "$ASSUME_YES" = false ]; then
    echo
    echo "This copies production's data into your local development services."
    [ "$SYNC_DB" = true ] && echo "  - The local database will be REPLACED with production's."
    [ "$SYNC_FILES" = true ] && echo "  - The local MinIO bucket will be made to match production's (local-only files are deleted)."
    echo "Stop pnpm dev first, so the backend and media service don't write in the meantime."
    read -r -p "Continue? [y/N] " answer
    if [[ ! "$answer" =~ ^[Yy]$ ]]; then
        echo "Cancelled."
        exit 1
    fi
fi

sync_db() {
    local prod_postgres
    prod_postgres=$(prod_container postgres)

    # Dump to a file first, so a failed dump leaves the local database alone
    DUMP_FILE=$(mktemp "${TMPDIR:-/tmp}/wavtopia-prod-db.XXXXXX")
    chmod 600 "$DUMP_FILE"

    echo "Dumping production database..."
    # The containers' own POSTGRES_USER and POSTGRES_DB name the database
    # shellcheck disable=SC2016
    docker --context "$PROD_CONTEXT" exec "$prod_postgres" sh -c \
        'pg_dump --format=custom --no-owner --no-privileges -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
        > "$DUMP_FILE"
    echo "Dumped $(du -h "$DUMP_FILE" | cut -f1)."

    # Drop everything, including tables from local migrations production
    # doesn't have, so that migrate deploy can apply those cleanly afterwards
    echo "Replacing local database..."
    # shellcheck disable=SC2016
    "${local_compose[@]}" exec -T postgres sh -c \
        'psql -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SET client_min_messages = warning; DROP SCHEMA public CASCADE; CREATE SCHEMA public;"'
    # shellcheck disable=SC2016
    "${local_compose[@]}" exec -T postgres sh -c \
        'pg_restore --exit-on-error --no-owner --no-privileges -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
        < "$DUMP_FILE"

    echo "Applying local migrations..."
    ./scripts/distribute-env-if-needed.sh .env.local
    pnpm --filter @wavtopia/core-storage migrate:deploy
    DB_COPIED=true
}

sync_files() {
    local remote_host remote_port=""
    # The context's endpoint is ssh://user@host[:port]
    remote_host=$(docker context inspect "$PROD_CONTEXT" --format '{{.Endpoints.docker.Host}}' | sed 's|^ssh://||')
    if [[ "$remote_host" =~ ^(.*):([0-9]+)$ ]]; then
        remote_host="${BASH_REMATCH[1]}"
        remote_port="${BASH_REMATCH[2]}"
    fi

    if (exec 3<>"/dev/tcp/127.0.0.1/$TUNNEL_PORT") 2>/dev/null; then
        echo "Error: Port $TUNNEL_PORT is already in use. Choose another with --tunnel-port."
        exit 1
    fi

    echo "Opening SSH tunnel to production's MinIO..."
    ssh -n -N -o ExitOnForwardFailure=yes ${remote_port:+-p "$remote_port"} \
        -L "127.0.0.1:$TUNNEL_PORT:127.0.0.1:$PROD_MINIO_PORT" "$remote_host" &
    TUNNEL_PID=$!
    local attempt
    for attempt in {1..15}; do
        if (exec 3<>"/dev/tcp/127.0.0.1/$TUNNEL_PORT") 2>/dev/null; then
            break
        fi
        if ! kill -0 "$TUNNEL_PID" 2>/dev/null || [ "$attempt" -eq 15 ]; then
            echo "Error: Couldn't open the SSH tunnel to $remote_host."
            exit 1
        fi
        sleep 1
    done

    # The credentials go to the container through the environment, by name, so
    # they don't appear on a command line. Both sides use the application's
    # MinIO user, which has read/write access to the bucket.
    local local_scheme=http
    [ "$(env_value .env.local MINIO_USE_SSL)" = true ] && local_scheme=https
    PROD_BUCKET=$(env_value .env.production MINIO_BUCKET)
    PROD_USER=$(env_value .env.production MINIO_USER)
    PROD_PASSWORD=$(env_value .env.production MINIO_PASSWORD)
    LOCAL_URL="$local_scheme://$(env_value .env.local MINIO_ENDPOINT):$(env_value .env.local MINIO_PORT)"
    LOCAL_BUCKET=$(env_value .env.local MINIO_BUCKET)
    LOCAL_USER=$(env_value .env.local MINIO_USER)
    LOCAL_PASSWORD=$(env_value .env.local MINIO_PASSWORD)
    PROD_URL="http://127.0.0.1:$TUNNEL_PORT"
    # An empty bucket name would mirror (and, with --remove, delete from) every
    # local bucket
    local name
    for name in PROD_BUCKET PROD_USER PROD_PASSWORD LOCAL_BUCKET LOCAL_USER LOCAL_PASSWORD; do
        if [ -z "${!name}" ]; then
            local env_file=.env.local
            [[ "$name" = PROD_* ]] && env_file=.env.production
            echo "Error: MINIO_${name#*_} isn't set in $env_file"
            exit 1
        fi
    done
    export PROD_URL PROD_BUCKET PROD_USER PROD_PASSWORD \
        LOCAL_URL LOCAL_BUCKET LOCAL_USER LOCAL_PASSWORD

    # mc comes from the image the local MinIO container runs, which is on this
    # machine already (MinIO's images have been removed from Docker Hub)
    local mc_image
    mc_image=$(docker inspect --format '{{.Image}}' "$("${local_compose[@]}" ps -q minio)")

    echo "Copying files from production's MinIO bucket..."
    # The host network reaches both the tunnel and the local MinIO port
    # shellcheck disable=SC2016
    docker run --rm --network host \
        -e PROD_URL -e PROD_BUCKET -e PROD_USER -e PROD_PASSWORD \
        -e LOCAL_URL -e LOCAL_BUCKET -e LOCAL_USER -e LOCAL_PASSWORD \
        --entrypoint sh "$mc_image" -c '
            set -e
            mc alias set prod "$PROD_URL" "$PROD_USER" "$PROD_PASSWORD" >/dev/null
            mc alias set local "$LOCAL_URL" "$LOCAL_USER" "$LOCAL_PASSWORD" >/dev/null
            mc mb --ignore-existing "local/$LOCAL_BUCKET" >/dev/null
            mc mirror --overwrite --remove "prod/$PROD_BUCKET" "local/$LOCAL_BUCKET"
        '
}

[ "$SYNC_DB" = true ] && sync_db
[ "$SYNC_FILES" = true ] && sync_files

echo "Done. Production's data is now in your local development services."
