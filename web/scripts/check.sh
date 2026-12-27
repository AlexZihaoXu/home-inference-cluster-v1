#!/usr/bin/env bash
# All checks of the web app at once: types, server tests, page tests, the bundle. Needs Bun; about a minute on 8 cores (in
# Docker, one after the other, it takes five). It checks a copy of what is committed, or with --here the files as they are.
#
#   scripts/check.sh [--here]
set -uo pipefail
web="$(cd "$(dirname "$0")/.." && pwd)"; tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
# With the package for pi, which the server hands out.
if [ "${1:-}" = --here ]; then tar -C "$web/.." --exclude=node_modules --exclude=dist --exclude=secrets -cf - web remote/pi | tar -C "$tmp" -xf -
else git -C "$web/.." archive HEAD web remote/pi | tar -C "$tmp" -xf -; fi
cd "$tmp/web"; mkdir log; start=$SECONDS
for d in server ui; do (cd $d && bun install --frozen-lockfile --ignore-scripts >../log/install-$d 2>&1) || { cat log/install-$d; exit 1; }; done
one() { ( cd "$1" && timeout 300 "${@:3}" ) >"log/$2" 2>&1 || { echo "FAILED: $1 ${*:3}"; grep -E '\(fail\)|rror|Expected|Received' "log/$2" | head -20; touch log/failed; }; }
export -f one
{
  echo "server types bunx tsc --noEmit -p ."
  echo "ui types-ui bunx tsc --noEmit -p ."
  for f in server/test/*.test.ts; do echo "server s-$(basename "$f") bun test --timeout 20000 test/$(basename "$f")"; done
  (cd ui && find src -name '*.test.ts' -o -name '*.test.tsx') | while read -r f; do echo "ui u-${f//\//_} bun test --timeout 20000 $f"; done
} | xargs -P "$(($(nproc) > 8 ? 8 : $(nproc)))" -I{} bash -c 'one {}'
one server bundle bash -c 'bun build src/index.ts src/web/read-page.ts src/uploads/find-process.ts src/places/make-index.ts --target=bun --splitting --outdir dist --entry-naming "[name].[ext]" --minify-syntax --minify-whitespace && bun test/bundle-smoke.ts dist/index.js'
cat log/s-* log/u-* | awk '/^ *[0-9]+ (pass|fail)$/ {n[$2] += $1} END {printf "%d passed, %d failed", n["pass"], n["fail"]}'; echo ", $((SECONDS - start)) s"
[ ! -e log/failed ]
