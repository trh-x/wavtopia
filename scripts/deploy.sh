#!/bin/bash
set -e

# Default values
REGISTRY_PORT="5000"
COMMAND=""
DEBUG=false
DOCKER_VOLUMES_BASE=""

# Help message
show_help() {
    cat <<EOT
Usage: $0 [options] command [args]

Commands:
  build-workspace     Build the base workspace image
  build-tools         Build the tools image
  build-media         Build the media service
  build-backend       Build the backend service
  build-services      Build all backend services (media and backend)
  up-dev              Start development services
  up-prod            Start production services (requires --volumes-base path)
  down               Stop all services
  down-volumes       Stop all services and remove volumes
  clean              Remove all containers, volumes, and unused images
  setup-remote       Configure remote deployment
  deploy-prod        Deploy to production server (requires --volumes-base path)
  verify-prod-volumes Verify production volume directories exist (requires --volumes-base path)
  test-registry      Test connection to registry through SSH tunnel
  bootstrap-prod     Bootstrap the production database with an admin user
  seed-prod          Seed the production database with starter data

Options:
  -h, --help                Show this help message
  -d, --debug              Enable debug/verbose output
  --volumes-base <path>    Base path for Docker volumes (required for production commands)
EOT
}

# Debug logging function
debug_log() {
    if [ "$DEBUG" = true ]; then
        echo "[DEBUG] $1"
    fi
}

# Function to check production connection
check_prod_connection() {
    echo "Checking connection to production server..."
    
    # Temporarily disable the exit-on-error behavior
    set +e
    
    # Capture the command output and exit status in one go
    local docker_output
    local exit_status
    
    docker_output=$(docker --context wavtopia-prod info 2>&1)
    exit_status=$?
    
    # Re-enable exit-on-error behavior
    set -e
    
    if [ $exit_status -ne 0 ]; then
        # Print the error for debugging if in debug mode
        debug_log "Docker command failed with output: $docker_output"
        
        # Check the captured output for specific error patterns
        # Order from most specific to most general
        if echo "$docker_output" | grep -q "Permission denied"; then
            debug_log "Detected SSH permission denied error"
            echo "SSH connection error: Permission denied."
            echo "Please check your SSH keys and permissions."
            debug_log "Full error: $(echo "$docker_output" | grep -o "ERROR:.*" | head -1)"
            exit 1
        elif echo "$docker_output" | grep -q "Connection refused\|No route to host\|Could not resolve host"; then
            debug_log "Detected network connectivity error"
            echo "SSH connection error: Server unreachable."
            echo "Please check that the server is online and network connectivity is available."
            debug_log "Full error: $(echo "$docker_output" | grep -o "ERROR:.*" | head -1)"
            exit 1
        elif echo "$docker_output" | grep -q "exit status"; then
            debug_log "Detected SSH command execution error"
            echo "SSH connection error: Command execution failed on remote host."
            echo "Please check your SSH configuration and Docker installation on the remote server."
            debug_log "Full error: $(echo "$docker_output" | grep -o "ERROR:.*" | head -1)"
            exit 1
        else
            debug_log "Detected unknown connection error"
            echo "Cannot connect to production server. Please run setup-remote first."
            debug_log "Error: $(echo "$docker_output" | grep -o "ERROR:.*" | head -1 || echo "$docker_output" | head -1)"
            exit 1
        fi
    fi
    debug_log "Connection check successful"
    echo "Connection to production server successful."
}

# Parse command line arguments
while [[ "$#" -gt 0 ]]; do
    case $1 in
        -h|--help) 
            show_help
            exit 0 
            ;;
        -d|--debug) 
            DEBUG=true
            ;;
        --volumes-base)
            shift
            DOCKER_VOLUMES_BASE="$1"
            ;;
        build-workspace|build-tools|build-media|build-backend|build-services|up-dev|up-prod|down|down-volumes|clean|setup-remote|deploy-prod|test-registry|bootstrap-prod|seed-prod|verify-prod-volumes)
            COMMAND="$1"
            ;;
        *)
            echo "Unknown parameter: $1"
            exit 1
            ;;
    esac
    shift
done

# Check if a command was specified
if [ -z "$COMMAND" ]; then
    echo "No command specified"
    show_help
    exit 1
fi

# Validate required parameters for specific commands
if { [ "$COMMAND" = "deploy-prod" ] || [ "$COMMAND" = "up-prod" ] || [ "$COMMAND" = "verify-prod-volumes" ]; } && [ -z "$DOCKER_VOLUMES_BASE" ]; then
    echo "Error: $COMMAND command requires --volumes-base parameter"
    echo "Example: $0 --volumes-base /path/to/volumes $COMMAND"
    exit 1
fi

# Function to cleanup SSH tunnel
cleanup_tunnel() {
    if [ -n "$TUNNEL_PID" ] && ps -p $TUNNEL_PID > /dev/null; then
        echo "Cleaning up SSH tunnel..."
        kill $TUNNEL_PID
    fi
}

# Function to setup SSH tunnel
setup_tunnel() {
    local remote_host="$1"
    echo "Setting up SSH tunnel for registry access..."
    
    # Check for existing process on the port
    if ss -ln 2>/dev/null | egrep -q "^tcp.*:${REGISTRY_PORT}\\b"; then
        echo "Error: Port ${REGISTRY_PORT} is already in use"
        echo "Please stop any existing process using this port and try again"
        exit 1
    fi
    
    # Start new tunnel
    echo "Creating SSH tunnel to ${remote_host}..."
    ssh -f -N -L "${REGISTRY_PORT}:localhost:${REGISTRY_PORT}" "$remote_host"
    if [ $? -ne 0 ]; then
        echo "Failed to establish SSH tunnel"
        exit 1
    fi
    
    # Wait for tunnel to be established and get PID
    echo "Waiting for tunnel to be established..."
    for i in {1..5}; do
        TUNNEL_PID=$(ss -lpn 2>/dev/null | grep ":${REGISTRY_PORT}" | grep -o 'pid=\([0-9]*\)' | cut -d= -f2)
        if [ -n "$TUNNEL_PID" ]; then
            echo "Tunnel established with PID ${TUNNEL_PID}"
            break
        fi
        sleep 1
    done

    if [ -z "$TUNNEL_PID" ]; then
        echo "Failed to get tunnel PID"
        exit 1
    fi
    
    # The EXIT trap (see on_exit) closes the tunnel
    
    # Wait for tunnel to be ready
    echo "Testing tunnel connection..."
    for i in {1..5}; do
        if nc -z localhost ${REGISTRY_PORT} 2>/dev/null; then
            echo "Port ${REGISTRY_PORT} is now accessible"
            return 0
        fi
        echo "Attempt $i: Waiting for port ${REGISTRY_PORT} to be ready..."
        sleep 1
    done
    
    echo "Timeout waiting for tunnel to be ready"
    cleanup_tunnel
    exit 1
}

# Function to test registry connection
test_registry() {
    echo "Testing registry connection..."
    check_prod_connection

    # Get the remote host from the current context
    REMOTE_HOST=$(docker context inspect wavtopia-prod --format '{{.Endpoints.docker.Host}}' | sed 's|ssh://||' | cut -d':' -f1)
    
    # Get actual registry port before setting up tunnel
    REGISTRY_PORT=$(get_registry_port)
    echo "Detected registry port: ${REGISTRY_PORT}"
    
    # Set up SSH tunnel
    setup_tunnel "$REMOTE_HOST"
    
    echo "Testing registry API..."
    curl -v http://localhost:${REGISTRY_PORT}/v2/ || {
        echo "Failed to connect to registry API"
        exit 1
    }
    
    echo "Registry connection test complete"
}

# Function to get registry port from container
get_registry_port() {
    # Try to get the host port from container inspection using jq
    local port=$(docker --context wavtopia-prod inspect registry 2>/dev/null | jq -r '.[0].NetworkSettings.Ports."5000/tcp"[0].HostPort')
    if [ "$port" != "null" ] && [ -n "$port" ]; then
        echo -n "$port"
        return 0
    fi
    # Fallback to default port
    echo -n "${REGISTRY_PORT}"
}

# Function to setup remote context
setup_remote() {
    echo "Setting up remote Docker context..."
    read -p "Enter remote server host: " host
    read -p "Enter SSH user: " user
    read -p "Enter SSH port (default: 22): " port
    port=${port:-22}
    
    # Use SSH config file for all settings including identity file
    SSH_CONFIG_PATH="$HOME/.ssh/config"
    if [ ! -f "$SSH_CONFIG_PATH" ]; then
        echo "Warning: SSH config file not found at $SSH_CONFIG_PATH"
    fi
    
    # Create context with SSH config
    DOCKER_HOST="ssh://$user@$host:$port"
    export DOCKER_SSH_CONFIG="$SSH_CONFIG_PATH"
    docker context create wavtopia-prod \
        --docker "host=$DOCKER_HOST" \
        --description "Production server at $host"
    
    echo "Testing connection..."
    if docker --context wavtopia-prod info >/dev/null 2>&1; then
        echo "Connection successful!"
        
        # Check if registry is already running
        if docker --context wavtopia-prod container inspect registry >/dev/null 2>&1; then
            local detected_port=$(get_registry_port)
            echo "Registry already running on ${host}:${detected_port}"
            export REGISTRY_PORT="${detected_port}"
            # Check if registry is actually responding
            if docker --context wavtopia-prod exec registry wget -q --spider http://localhost:${detected_port}/v2/ 2>/dev/null; then
                echo "Registry is healthy and responding to requests"
            else
                echo "Warning: Registry container exists but may not be healthy"
                echo "You may want to restart it with: docker --context wavtopia-prod restart registry"
            fi
        else
            # Check if port is already in use
            if docker --context wavtopia-prod container ls -q --filter publish="${REGISTRY_PORT}" | grep -q .; then
                echo "Warning: Port ${REGISTRY_PORT} is already in use. Please ensure there isn't another registry running."
                exit 1
            fi
            
            read -p "No registry found. Would you like to create one? [y/N] " create_registry
            if [[ "$create_registry" =~ ^[Yy]$ ]]; then
                # Set up private registry on remote host
                echo "Setting up private registry on remote host..."
                docker --context wavtopia-prod run -d \
                    --restart=always \
                    --name registry \
                    --network host \
                    -v registry_data:/var/lib/registry \
                    -e REGISTRY_HTTP_ADDR=localhost:${REGISTRY_PORT} \
                    registry:2
                
                echo "Waiting for registry to start..."
                sleep 5
                
                # Verify registry is responding
                if docker --context wavtopia-prod exec registry wget -q --spider http://localhost:${REGISTRY_PORT}/v2/ 2>/dev/null; then
                    echo "Registry is running and healthy on ${host}:${REGISTRY_PORT}"
                else
                    echo "Warning: Registry container started but is not responding"
                    echo "Check logs with: docker --context wavtopia-prod logs registry"
                    exit 1
                fi
            else
                echo "Skipping registry creation. Please ensure a registry is available at ${host}:${REGISTRY_PORT}"
            fi
        fi
    else
        echo "Connection failed. Please check your SSH configuration and try again."
        docker context rm wavtopia-prod
        exit 1
    fi
}

# Function to build a service and capture its image ID
build_service() {
    local service_name="$1"

    debug_log "Building service: $service_name"

    # Set empty registry prefix for local builds to avoid Docker Hub lookup
    export REGISTRY_PREFIX=""
    
    # Add --progress=plain when debug is enabled
    local build_args=""
    if [ "$DEBUG" = true ]; then
        build_args="--progress=plain"
        debug_log "Using build args: $build_args"
    fi
    
    # Build the image
    debug_log "Starting build for $service_name..."
    COMPOSE_DOCKER_CLI_BUILD=1 docker compose --profile build build $build_args "$service_name" 2>&1 | while read -r line; do
        if [ "$DEBUG" = true ]; then
            echo "[BUILD] $line"
        else
            echo "$line"
        fi
    done
    # The pipeline's status is the loop's, so check the build's own status
    local build_status=${PIPESTATUS[0]}
    if [ "$build_status" -ne 0 ]; then
        echo "Error: Failed to build $service_name (exit status $build_status)"
        exit 1
    fi

    # Ask Docker for the image ID rather than reading it from the build output,
    # whose format depends on the image store (the containerd store doesn't
    # print "writing image sha256:...")
    new_docker_image_id=$(docker image inspect --format '{{.Id}}' "wavtopia-${service_name}" 2>/dev/null || true)
    debug_log "Build complete. Image ID: $new_docker_image_id"

    if [ -z "$new_docker_image_id" ]; then
        echo "Error: Built $service_name, but couldn't find the wavtopia-${service_name} image"
        exit 1
    fi
}

# Function to build tools image (used by other build commands)
build_tools() {
    debug_log "Building tools image..."
    # Set empty registry prefix for local builds to avoid Docker Hub lookup
    export REGISTRY_PREFIX=""
    docker compose --profile build build tools
}

# Function to build workspace (used by other build commands)
build_workspace() {
    debug_log "Building workspace..."
    
    # Distribute environment variables to packages first
    echo "Distributing environment variables to packages..."
    debug_log "Running distribute-env.sh for .env.docker"
    ./scripts/distribute-env.sh .env.docker
    
    # Set empty registry prefix for local builds to avoid Docker Hub lookup
    export REGISTRY_PREFIX=""
    
    # Build base image first
    debug_log "Building workspace-apt-base..."
    docker compose --profile build build workspace-apt-base
    
    # Then build workspace image
    debug_log "Building workspace..."
    docker compose --profile build build workspace
}

# Function to build media service (used by other build commands)
build_media() {
    build_service "media"
}

# Function to build backend service
build_backend() {
    build_service "backend"
}

# Function to deploy to production
deploy_prod() {
    echo "Deploying to production server..."
    debug_log "Starting deployment process"
    debug_log "Using Docker volumes base path: $DOCKER_VOLUMES_BASE"

    check_compose_credentials
    
    check_prod_connection

    # Verify required volume directories exist
    verify_prod_volumes

    # Get the remote host from the current context
    REMOTE_HOST=$(docker context inspect wavtopia-prod --format '{{.Endpoints.docker.Host}}' | sed 's|ssh://||' | cut -d':' -f1)
    REMOTE_USER=$(echo "$REMOTE_HOST" | cut -d'@' -f1)
    REMOTE_HOSTNAME=$(echo "$REMOTE_HOST" | cut -d'@' -f2)
    debug_log "Remote host details: User=$REMOTE_USER, Hostname=$REMOTE_HOSTNAME"
    
    # Get actual registry port before setting up tunnel
    REGISTRY_PORT=$(get_registry_port)
    debug_log "Detected registry port: ${REGISTRY_PORT}"
    REGISTRY="localhost:${REGISTRY_PORT}"

    # Set up SSH tunnel
    debug_log "Setting up SSH tunnel to $REMOTE_HOST"
    setup_tunnel "$REMOTE_HOST"

    # Build and tag images locally
    echo "Building images locally..."
    docker context use default
    debug_log "Switched to default context"
    
    # Build workspace first since all services depend on it
    debug_log "Starting workspace build"
    build_workspace

    # Build tools next as the media service depends on it
    debug_log "Starting tools build"
    build_tools

    # Build and push services
    debug_log "Starting media service build"
    build_media
    if [ $? -ne 0 ]; then
        echo "Error: Failed to build media service"
        exit 1
    fi
    local media_image_id="$new_docker_image_id"
    debug_log "Media image built with ID: $media_image_id"

    debug_log "Starting backend service build"
    build_backend
    if [ $? -ne 0 ]; then
        echo "Error: Failed to build backend service"
        exit 1
    fi
    local backend_image_id="$new_docker_image_id"
    debug_log "Backend image built with ID: $backend_image_id"

    # Tag and push using image IDs to ensure we use the correct images
    debug_log "Tagging and pushing images to registry at $REGISTRY"
    docker tag "${media_image_id}" "${REGISTRY}/wavtopia-media:latest"
    docker tag "${backend_image_id}" "${REGISTRY}/wavtopia-backend:latest"
    
    echo "Pushing images to registry..."
    docker push "${REGISTRY}/wavtopia-media:latest"
    docker push "${REGISTRY}/wavtopia-backend:latest"

    # Switch to production context and deploy
    echo "Deploying services..."
    docker context use wavtopia-prod
    debug_log "Switched to production context"
    
    # Use localhost for registry when deploying since we're on the remote host
    export REGISTRY_PREFIX="localhost:${REGISTRY_PORT}/"
    debug_log "Using registry prefix: ${REGISTRY_PREFIX}"
    
    # Pull latest images
    echo "Pulling latest images..."
    docker pull "${REGISTRY_PREFIX}wavtopia-media:latest"
    docker pull "${REGISTRY_PREFIX}wavtopia-backend:latest"
    
    local compose=(docker compose -f docker-compose.yml -f docker-compose.prod.yml --profile production)

    # Update the other services' images (PostgreSQL, MinIO, Redis). If one
    # can't be pulled, the server's existing copy is used: MinIO's images were
    # removed from Docker Hub, for example. The backend and media images were
    # pulled above, so a failure to pull them has already stopped the deploy.
    debug_log "Pulling production service images"
    DOCKER_VOLUMES_BASE="$DOCKER_VOLUMES_BASE" "${compose[@]}" pull --ignore-pull-failures

    # Start (only) the database, so that migrations can run before the new
    # code does: the new backend and media service may rely on schema changes
    debug_log "Starting database"
    DOCKER_VOLUMES_BASE="$DOCKER_VOLUMES_BASE" "${compose[@]}" up -d postgres

    echo "Waiting for database to be ready..."
    local attempts=0
    until DOCKER_VOLUMES_BASE="$DOCKER_VOLUMES_BASE" "${compose[@]}" exec -T postgres pg_isready -q; do
        attempts=$((attempts + 1))
        if [ "$attempts" -ge 30 ]; then
            echo "Error: Database did not become ready in time. The backend and media services have not been changed."
            docker context use default
            exit 1
        fi
        sleep 2
    done

    # Stop the old backend and media service before migrating, so that they
    # don't write to the database in between the migration and the new code
    # starting (e.g. a stem charged by the old code would be recorded without
    # the columns the new code relies on). They shut down gracefully, letting
    # in-progress jobs finish; any job still running at the timeout is retried
    # by the new media service.
    echo "Stopping backend and media services..."
    debug_log "Stopping backend and media services"
    DOCKER_VOLUMES_BASE="$DOCKER_VOLUMES_BASE" "${compose[@]}" stop -t 120 backend media

    # Run database migrations with the new backend image, before the new
    # services start. If they fail, restart the previous services.
    echo "Running database migrations..."
    debug_log "Executing database migrations"
    if ! DOCKER_VOLUMES_BASE="$DOCKER_VOLUMES_BASE" "${compose[@]}" run --rm --no-deps \
      backend sh -c "cd /app/node_modules/@wavtopia/core-storage && npm run migrate:deploy"; then
        echo "Error: Database migrations failed. Restarting the previous services; the new ones have not been started."
        DOCKER_VOLUMES_BASE="$DOCKER_VOLUMES_BASE" "${compose[@]}" start backend media
        docker context use default
        exit 1
    fi

    # Start the new services
    debug_log "Starting production services"
    DOCKER_VOLUMES_BASE="$DOCKER_VOLUMES_BASE" "${compose[@]}" up -d

    # Switch back to default context
    docker context use default
    debug_log "Switched back to default context"
    echo "Services deployed! Don't forget to update the frontend too if there are any changes."
}

# Function to bootstrap production database
bootstrap_prod() {
    echo "Bootstrapping production database..."
    check_prod_connection

    # TODO: Follow the same pattern as seed_prod for registry/tunnel

    # Run bootstrap command in production context
    docker context use wavtopia-prod
    DOCKER_VOLUMES_BASE="$DOCKER_VOLUMES_BASE" docker compose -f docker-compose.yml -f docker-compose.prod.yml --profile production run --rm \
      backend sh -c "cd /app/node_modules/@wavtopia/core-storage && npm run bootstrap:prod"
    
    # Switch back to default context
    docker context use default
    echo "Production database bootstrapped successfully!"
}

# Function to seed production database
seed_prod() {
    echo "Seeding production database..."
    check_prod_connection

    # Get actual registry port before setting up tunnel
    REGISTRY_PORT=$(get_registry_port)

    # Get the remote host from the current context
    REMOTE_HOST=$(docker context inspect wavtopia-prod --format '{{.Endpoints.docker.Host}}' | sed 's|ssh://||' | cut -d':' -f1)

    # Set up SSH tunnel
    debug_log "Setting up SSH tunnel to $REMOTE_HOST"
    setup_tunnel "$REMOTE_HOST"

    # Use localhost for registry when deploying since we're on the remote host
    export REGISTRY_PREFIX="localhost:${REGISTRY_PORT}/"

    # Run seed command in production context
    docker context use wavtopia-prod
    DOCKER_VOLUMES_BASE="$DOCKER_VOLUMES_BASE" docker compose -f docker-compose.yml -f docker-compose.prod.yml --profile production run --rm \
      backend sh -c "cd /app/node_modules/@wavtopia/core-storage && npm run db:seed:prod"
    
    # Switch back to default context
    docker context use default
    echo "Production database seeded successfully!"
}

# Reads a variable's value from an env file as Docker Compose does, or nothing
# if it isn't set there: the last assignment, with an optional "export"
# prefix; a quoted value is taken as is, and an unquoted one loses a trailing
# " # comment" and surrounding whitespace
read_env_value() {
    local name="$1"
    local file="$2"
    [ -f "$file" ] || return 0
    local line
    line=$(grep -E "^[[:space:]]*(export[[:space:]]+)?${name}[[:space:]]*=" "$file" | tail -n 1)
    [ -n "$line" ] || return 0
    local value="${line#*=}"
    # Leading whitespace
    value="${value#"${value%%[![:space:]]*}"}"
    case "$value" in
        \"*) value="${value#\"}"; value="${value%%\"*}" ;;
        \'*) value="${value#\'}"; value="${value%%\'*}" ;;
        *)
            value=$(printf '%s' "$value" | sed -E 's/[[:space:]]+#.*$//; s/[[:space:]]+$//')
            ;;
    esac
    printf '%s\n' "$value"
}

# Docker Compose fills in the PostgreSQL, MinIO and Redis containers'
# credentials from the root .env (or the shell environment, or the defaults in
# docker-compose.yml), but the backend and media service get theirs from
# .env.docker. If they differ, the services can't connect: Redis, for one,
# takes its password from the root .env each time it starts. Only variable
# names are printed, never values.
check_compose_credentials() {
    # Each name, with its default in docker-compose.yml
    local vars=(
        "POSTGRES_USER=wavtopia"
        "POSTGRES_PASSWORD=wavtopia"
        "POSTGRES_DB=wavtopia"
        "MINIO_ROOT_USER=wavtopia"
        "MINIO_ROOT_PASSWORD=wavtopia123"
        "REDIS_USERNAME=wavtopia"
        "REDIS_PASSWORD=wavtopia123"
    )
    local mismatched=()
    local entry name default compose_value docker_value
    for entry in "${vars[@]}"; do
        name="${entry%%=*}"
        default="${entry#*=}"
        docker_value=$(read_env_value "$name" .env.docker)
        # Nothing to compare if the services don't set it
        [ -n "$docker_value" ] || continue
        if [ -n "${!name}" ]; then
            compose_value="${!name}"
        else
            compose_value=$(read_env_value "$name" .env)
            compose_value="${compose_value:-$default}"
        fi
        if [ "$compose_value" != "$docker_value" ]; then
            mismatched+=("$name")
        fi
    done

    if [ ${#mismatched[@]} -gt 0 ]; then
        echo "Error: these credentials differ between .env.docker and what Docker Compose"
        echo "uses (the root .env, the shell environment or docker-compose.yml's defaults):"
        printf '  - %s\n' "${mismatched[@]}"
        echo "Make them match before deploying. See \".env.docker\" in docs/DEPLOYING.md."
        exit 1
    fi
    debug_log "Compose credentials match .env.docker"
}

# Function to verify production volume directories
verify_prod_volumes() {
    echo "Verifying production volume directories..."
    debug_log "Using Docker volumes base path: $DOCKER_VOLUMES_BASE"

    # Get the remote host from the current context
    REMOTE_HOST=$(docker context inspect wavtopia-prod --format '{{.Endpoints.docker.Host}}' | sed 's|ssh://||' | cut -d':' -f1)
    debug_log "Remote host: $REMOTE_HOST"

    # List of required directories (without base path)
    local required_dirs=(
        "wavtopia_postgres_data/_data"
        "wavtopia_minio_data/_data"
        "wavtopia_redis_data/_data"
        "wavtopia_temp_files/_data"
    )
    
    echo "Checking directories..."
    # Use find to check for _data directories
    local output
    output=$(ssh "$REMOTE_HOST" "find ${DOCKER_VOLUMES_BASE} -type d -name '_data' 2>&1") || true
    debug_log "find output: $output"
    
    # Find missing directories by checking the find output
    local missing=()
    for dir in "${required_dirs[@]}"; do
        if ! echo "$output" | grep -q "${DOCKER_VOLUMES_BASE}/${dir}$"; then
            missing+=("$dir")
        fi
    done

    # If any directories are missing, show error
    if [ ${#missing[@]} -gt 0 ]; then
        echo "Error: The following required directories are missing:"
        for dir in "${missing[@]}"; do
            echo "  - ${DOCKER_VOLUMES_BASE}/${dir}"
        done
        echo "Please create these directories on the production server before proceeding."
        echo "You can create them with:"
        echo "  ssh $REMOTE_HOST 'mkdir -p ${DOCKER_VOLUMES_BASE}/{$(IFS=,; echo "${missing[*]}")}'"
        exit 1
    fi

    echo "All required volume directories exist!"
}

# Switch back to the default Docker context if a command exits (or fails)
# while the production one is active, so later builds don't run on the server
restore_default_context() {
    if [ "$(docker context show 2>/dev/null)" = "wavtopia-prod" ]; then
        echo "Switching back to the default Docker context..."
        docker context use default >/dev/null
    fi
}

on_exit() {
    cleanup_tunnel
    restore_default_context
}
trap on_exit EXIT

# Main command execution
case $COMMAND in
    "build-workspace")
        build_workspace
        ;;
    "build-tools")
        build_tools
        ;;
    "build-media")
        build_workspace
        build_tools
        build_media
        ;;
    "build-backend")
        build_workspace
        build_backend
        ;;
    "build-services")
        build_workspace
        build_tools
        build_media
        build_backend
        ;;
    "up-dev")
        docker compose --profile development up -d
        ;;
    "up-prod")
        check_compose_credentials
        build_workspace
        build_tools
        build_media
        build_backend
        DOCKER_VOLUMES_BASE="$DOCKER_VOLUMES_BASE" docker compose -f docker-compose.yml -f docker-compose.prod.yml --profile production up -d
        ;;
    "down")
        docker compose down
        ;;
    "down-volumes")
        docker compose down -v
        ;;
    "clean")
        docker compose down -v
        docker system prune -f
        docker volume prune -f
        ;;
    "setup-remote")
        setup_remote
        ;;
    "deploy-prod")
        deploy_prod
        ;;
    "test-registry")
        test_registry
        ;;
    "verify-prod-volumes")
        check_prod_connection
        verify_prod_volumes
        ;;
    "bootstrap-prod")
        bootstrap_prod
        ;;
    "seed-prod")
        seed_prod
        ;;
    "")
        echo "No command specified"
        show_help
        exit 1
        ;;
esac 
