#!/bin/bash

set -e

# This script distributes environment variables from a root env file (.env.local or .env.production)
# to package-specific env files, based on their usage in each package's config.ts file.
#
# The package files are named after the root one, except that .env.local's are named .env: the
# file that dotenv and the Prisma CLI load. So .env.local makes packages/*/.env, for local
# development, and .env.production makes packages/*/.env.production, which the image builds copy in.
#
# Special handling for core-storage package:
# - core-storage is a library package used by both backend and media services
# - Its environment variables are automatically included in both backend and media .env files
# - core-storage also gets its own .env file for running CLI tools
#
# Usage: ./scripts/distribute-env.sh <env file>
# Example: ./scripts/distribute-env.sh .env.production

# Check if an argument is provided
if [ $# -ne 1 ]; then
    echo "Usage: $0 <env file>"
    echo "Example: $0 .env.production"
    exit 1
fi

SOURCE_ENV="$1"
# The name of the packages' copies (see above)
PACKAGE_ENV=$(basename "$SOURCE_ENV")
PACKAGE_ENV="${PACKAGE_ENV%.local}"

# Check if source env file exists
if [ ! -f "$SOURCE_ENV" ]; then
    echo "Error: File $SOURCE_ENV does not exist"
    exit 1
fi

# Function to extract env vars used in a config file. Matches both
# `process.env.NAME` and `env.NAME`, as config loaders take the environment as
# an `env` parameter (defaulting to process.env) so they can be tested.
extract_env_vars() {
    local config_file="$1"
    { grep -oE '\benv\.[A-Z][A-Z0-9_]*' "$config_file" || true; } | sed 's/^env\.//' | sort -u
}

# Function to create package env file with matching vars
create_package_env() {
    local package_dir="$1"
    local config_file="$2"
    # Write to a temporary file and rename it when complete, so that a failure
    # can't leave a partial file that looks up to date
    local final_env="$3"
    local target_env="$3.tmp"
    local source_env="$4"
    local core_storage_vars="$5"
    
    # Get the list of env vars used in config
    local env_vars=$(extract_env_vars "$config_file")
    
    # For core-storage, also check CLI configs
    if [ "$(basename $package_dir)" = "core-storage" ]; then
        local cli_config="$package_dir/src/cli/config.ts"
        if [ -f "$cli_config" ]; then
            local cli_vars=$(extract_env_vars "$cli_config")
            env_vars=$(echo -e "$env_vars\n$cli_vars" | sort -u)
            echo "Found CLI config at $cli_config"
        fi
    fi
    
    # For packages that depend on core-storage, include its vars
    if [ ! -z "$core_storage_vars" ] && [ "$(basename $package_dir)" != "core-storage" ]; then
        env_vars=$(echo -e "$env_vars\n$core_storage_vars" | sort -u)
    fi
    
    echo "# Generated from $source_env" > "$target_env"
    echo "# Variables used by $(basename $package_dir)" >> "$target_env"
    if [ ! -z "$core_storage_vars" ] && [ "$(basename $package_dir)" != "core-storage" ]; then
        echo "# Including variables from core-storage package" >> "$target_env"
    fi
    echo "" >> "$target_env"
    
    # For each env var in the source file
    while IFS= read -r line; do
        # Skip comments and empty lines
        if [[ $line =~ ^[[:space:]]*# || -z $line ]]; then
            continue
        fi
        
        # Get the variable name (everything before =)
        local var_name=$(echo "$line" | cut -d= -f1)
        
        # Check if this var is used in the config
        if echo "$env_vars" | grep -q "^$var_name$"; then
            # If there's a comment above this var in source, copy it
            local comment=$(grep -B 1 "^$var_name=" "$source_env" | grep "^#" || true)
            if [ ! -z "$comment" ]; then
                echo "$comment" >> "$target_env"
            fi
            echo "$line" >> "$target_env"
        fi
    done < "$source_env"
    
    mv "$target_env" "$final_env"
    echo "Created $(basename $final_env) for $(basename $package_dir)"
}

# First, get core-storage env vars since they'll be needed by other packages
CORE_STORAGE_VARS=""
if [ -f "packages/core-storage/src/config.ts" ]; then
    CORE_STORAGE_VARS=$(extract_env_vars "packages/core-storage/src/config.ts")
    
    # Create env file for core-storage first
    target_env="packages/core-storage/$PACKAGE_ENV"
    create_package_env "packages/core-storage" "packages/core-storage/src/config.ts" "$target_env" "$SOURCE_ENV" "$CORE_STORAGE_VARS"
fi

# Process each package (excluding core-storage since it's already done)
for package_dir in packages/*; do
    if [ -d "$package_dir" ] && [ "$(basename $package_dir)" != "core-storage" ]; then
        config_file="$package_dir/src/config.ts"
        if [ -f "$config_file" ]; then
            # Create the same type of env file in the package
            target_env="$package_dir/$PACKAGE_ENV"
            create_package_env "$package_dir" "$config_file" "$target_env" "$SOURCE_ENV" "$CORE_STORAGE_VARS"
        fi
    fi
done

echo "Environment files distribution complete!" 