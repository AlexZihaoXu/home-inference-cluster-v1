#!/usr/bin/env bash
# Copy the repo to central:~/services/inference-v1 (no rsync there: tar over ssh).
# Leaves out .git, .experiments, .local_tickets and build output. On the server, repo files are
# replaced; node_modules, web/secrets (the node key), .experiments and the machine-local configs
# (web/deploy/dev/config.node.json, web/deploy/prod/config.json) stay.
set -euo pipefail
here="$(cd "$(dirname "$0")/../.." && pwd)"
host="${CENTRAL_HOST:-central}"
dest="services/inference-v1"
tar -C "$here" -czf - \
  --exclude=node_modules --exclude=.git --exclude=.experiments --exclude=.local_tickets \
  --exclude='web/ui/dist' --exclude='web/server/dist' --exclude='web/secrets' \
  --exclude='web/deploy/dev/config.node.json' --exclude='web/deploy/prod/config.json' \
  . | ssh "$host" "bash -c 'set -e; mkdir -p ~/$dest; cd ~/$dest; \
    find . -type f ! -path \"*/node_modules/*\" ! -path \"./web/secrets/*\" ! -path \"./.experiments/*\" \
      ! -path \"./web/deploy/dev/config.node.json\" ! -path \"./web/deploy/prod/config.json\" -delete; \
    tar -xzf -'"
echo "synced to $host:~/$dest"
