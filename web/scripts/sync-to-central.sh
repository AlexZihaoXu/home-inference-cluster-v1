#!/usr/bin/env bash
# Copy the repo to central:~/services/inference-v1 (no rsync there: tar over ssh).
# Leaves out .git, .experiments, .local_tickets and build output. On the server, repo files are
# replaced; node_modules, web/secrets (the node key) and .experiments stay.
set -euo pipefail
here="$(cd "$(dirname "$0")/../.." && pwd)"
host="${CENTRAL_HOST:-central}"
dest="services/inference-v1"
tar -C "$here" -czf - \
  --exclude=node_modules --exclude=.git --exclude=.experiments --exclude=.local_tickets \
  --exclude='web/ui/dist' --exclude='web/server/dist' --exclude='web/secrets' \
  . | ssh "$host" "bash -c 'set -e; mkdir -p ~/$dest; cd ~/$dest; \
    find . -type f ! -path \"*/node_modules/*\" ! -path \"./web/secrets/*\" ! -path \"./.experiments/*\" -delete; \
    tar -xzf -'"
echo "synced to $host:~/$dest"
