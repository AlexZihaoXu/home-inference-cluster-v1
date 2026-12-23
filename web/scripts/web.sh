#!/usr/bin/env bash
# Start and stop the web UI on central.
#
#   scripts/web.sh start dev [--mock]   dev on 100.100.1.3:8490 (--mock: with the mock node)
#   scripts/web.sh start prod           prod on 127.0.0.1:8480 (not in use yet)
#   scripts/web.sh stop dev|prod
#   scripts/web.sh status | logs dev|prod | test | mock-key
#   scripts/web.sh reset-password dev|prod [email]   new password for someone who lost it (no email: the only admin)
#   scripts/web.sh allow-people dev|prod < file      with Google sign-in: puts people on the list, one "email | note" on each
#                                                    line; works before the first start and while it runs (docs/web-sign-in.md)
#
# Dev and prod never run at the same time: each refuses to start while the other runs.
# After a start, the listening ports are checked: ours must not be on 0.0.0.0 or [::].
set -euo pipefail

web="$(cd "$(dirname "$0")/.." && pwd)"
export WEB_UID="$(id -u)" WEB_GID="$(id -g)"

project() { echo "inference-v1-web-$1"; }
compose() { local env="$1"; shift; docker compose -p "$(project "$env")" -f "$web/deploy/$env/compose.yml" "$@"; }
running() { [ -n "$(docker ps -q --filter "label=com.docker.compose.project=$(project "$1")")" ]; }
other() { [ "$1" = dev ] && echo prod || echo dev; }

die() { echo "web.sh: $*" >&2; exit 1; }

check_ports() {
  # Our ports: 8490 (dev), 8480 (prod), 8491 (mock node, never published).
  local bad
  bad="$(ss -ltnH | awk '{print $4}' | grep -E '^(0\.0\.0\.0|\*|\[::\]):(8480|8490|8491)$' || true)"
  echo "listening on our ports:"
  ss -ltnH | awk '{print "  " $4}' | grep -E ':(8480|8490|8491)$' || echo "  (none)"
  if [ -n "$bad" ]; then
    echo "web.sh: DANGER: listening on all interfaces: $bad. Stopping." >&2
    return 1
  fi
  local any
  any="$(ss -ltnH | awk '{print $4}' | grep -E '^(0\.0\.0\.0|\*|\[::\]):' | sort -u | tr '\n' ' ' || true)"
  echo "other services on all interfaces (not ours, unchanged): ${any:-none}"
}

ensure_mock_key() {
  local f="$web/secrets/dev-mock-node.key"
  if [ ! -s "$f" ]; then
    mkdir -p "$web/secrets" && chmod 700 "$web/secrets"
    (umask 077 && head -c 32 /dev/urandom | base64 | tr -d '=+/\n' > "$f")
    echo "made a new mock node key in secrets/ (not printed)"
  fi
}

start() {
  local env="$1" mock="${2:-}"
  [ "$env" = dev ] || [ "$env" = prod ] || die "start dev|prod"
  # Folders mounted read-only into the container: optional keys (Exa, node web proxies, a node's admin key). They must exist.
  for d in exa web-proxy node-admin; do
    [ -d "$web/secrets/$d" ] || { mkdir -p "$web/secrets/$d" && chmod 700 "$web/secrets" "$web/secrets/$d"; }
  done
  if running "$(other "$env")"; then
    die "refusing to start $env: $(other "$env") is running (stop it first: scripts/web.sh stop $(other "$env"))"
  fi
  local profile=()
  if [ "$env" = dev ]; then
    if [ "$mock" = "--mock" ]; then
      ensure_mock_key
      export WEB_CONFIG_FILE=config.mock.json WEB_NODE_KEY=dev-mock-node.key
      profile=(--profile mock)
    else
      [ -f "$web/deploy/dev/config.node.json" ] || die "no deploy/dev/config.node.json (copy config.node.example.json), or use --mock"
      [ -s "$web/secrets/dev-node.key" ] || die "no secrets/dev-node.key"
      export WEB_CONFIG_FILE=config.node.json WEB_NODE_KEY=dev-node.key
    fi
  else
    [ -f "$web/deploy/prod/config.json" ] || die "no deploy/prod/config.json"
    [ -s "$web/secrets/prod-node.key" ] || die "no secrets/prod-node.key"
  fi
  compose "$env" "${profile[@]}" up -d --build --remove-orphans
  sleep 2
  if ! check_ports; then
    compose "$env" "${profile[@]}" down
    exit 1
  fi
  compose "$env" "${profile[@]}" ps
}

stop() {
  local env="$1"
  [ "$env" = dev ] || [ "$env" = prod ] || die "stop dev|prod"
  compose "$env" --profile mock down
}

reset_password() {
  local env="$1" email="${2:-}" pw again
  [ "$env" = dev ] || [ "$env" = prod ] || die "reset-password dev|prod [email]"
  running "$env" || die "$env isn't running"
  if [ -t 0 ]; then
    read -rsp "New password (at least 10 characters): " pw; echo
    read -rsp "Once more: " again; echo
    [ "$pw" = "$again" ] || die "these two differ; nothing was changed"
  else
    IFS= read -r pw || [ -n "$pw" ] || die "no password on standard input"
  fi
  # Through standard input: arguments show in the process list. (printf is part of bash, not a program of its own.)
  printf '%s' "$pw" | compose "$env" exec -T web bun /app/index.js reset-password ${email:+"$email"}
}

allow_people() {
  local env="$1"
  [ "$env" = dev ] || [ "$env" = prod ] || die "allow-people dev|prod < file"
  [ ! -t 0 ] || die "give the list on standard input: web.sh allow-people $env < file"
  if running "$env"; then
    compose "$env" exec -T web bun /app/index.js allow-people
  else
    # A container for just this, with the same data and config, and no ports.
    [ "$env" = dev ] || [ -f "$web/deploy/prod/config.json" ] || die "no deploy/prod/config.json"
    compose "$env" build -q web
    compose "$env" run --rm -T --no-deps web bun /app/index.js allow-people
  fi
}

case "${1:-}" in
  start) start "${2:-}" "${3:-}" ;;
  stop) stop "${2:-}" ;;
  status)
    for e in dev prod; do
      if running "$e"; then echo "$e: running"; else echo "$e: stopped"; fi
    done
    check_ports
    ;;
  logs) compose "${2:-dev}" --profile mock logs --tail=200 -f ;;
  test) docker build --target test -t inference-v1-web:test "$web" ;;
  mock-key) ensure_mock_key ;;
  reset-password) reset_password "${2:-}" "${3:-}" ;;
  allow-people) allow_people "${2:-}" ;;
  *) sed -n '2,13p' "$0"; exit 2 ;;
esac
