#!/usr/bin/env bash
# Tests the runner: starts it closed as in the compose files, on a network of its own, and tries it from a second container.
# Takes about seven minutes. Needs Docker; `scripts/web.sh test-python` calls it.
#
#   test/test.sh [--filter "part of a test's name"]
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"; name=inference-v1-python-test
clean() { docker rm -f "$name" >/dev/null 2>&1 || true; docker network rm "$name" >/dev/null 2>&1 || true; }
trap clean EXIT; clean
docker build -q -t "$name" "$here" </dev/null
docker run --rm --network none -e DENO_DIR=/tmp -e NO_COLOR=1 -v "$here:/src:ro" "$name" sh -c 'deno check -q --no-config --import-map=/src/imports.json /src/*.ts /src/test/*.ts' </dev/null
docker network create --internal -o com.docker.network.bridge.gateway_mode_ipv4=isolated "$name" >/dev/null
closed=(--read-only --cap-drop ALL --security-opt no-new-privileges:true --memory 2560m --memory-swap 2560m --cpus 2 --pids-limit 256)
docker run -d --name "$name" --network "$name" --network-alias runner "${closed[@]}" "$name" </dev/null >/dev/null

failed=0
echo "== with Pyodide and Deno broken"
said="$(docker run --rm --network "$name" "${closed[@]}" -v "$here/test/broken.ts:/app/broken.ts:ro" "$name" sh -c 'DENO_DIR=/nowhere /app/box.sh run -A --no-config --no-remote --no-code-cache /app/broken.ts' </dev/null)" || failed=1
echo "$said"
[ "$(grep -c '^no ' <<<"$said")" = 32 ] && ! grep -q '^GOT' <<<"$said" || failed=1

echo "== the container itself, with everything in it broken"
# From run.ts's own place: what the network lets through, and what can be written.
inside() { docker exec "$name" deno eval --no-config "const t = async (n, f) => { try { await f(); console.log('GOT', n); } catch (e) { console.log('no', n + ':', String(e.message).split('\\n')[0].slice(0, 100)); } }; $1" </dev/null 2>&1; }
# This machine's own addresses, on all of its networks.
own="$(ip -4 -o addr show scope global | awk '{ sub("/.*", "", $4); print $4 }' | paste -sd' ')"
said="$(inside "
const soon = (p) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('no answer')), 3000))]);
await t('internet', () => soon(Deno.connect({ hostname: '1.1.1.1', port: 443 })));
await t('names', () => soon(Deno.resolveDns('example.com', 'A')));
for (const hostname of '$own'.split(' ')) await t('this machine at ' + hostname, () => soon(Deno.connect({ hostname, port: 22 })));
await t('its files', () => Deno.writeTextFile('/app/x', 'x'));
await t('/tmp', () => Deno.writeTextFile('/tmp/x', 'x'));
")" || failed=1
echo "$said"
[ "$(grep -c '^no ' <<<"$said")" = $((4 + $(wc -w <<<"$own"))) ] && ! grep -q '^GOT' <<<"$said" || failed=1

echo "== runs"
docker run --rm --network "$name" -v "$here/test:/test:ro" -e NO_COLOR=1 "$name" deno test --no-config --no-check --allow-net --allow-env=RUNNER /test/run.test.ts "$@" </dev/null || failed=1
echo "most memory in use: $(($(docker exec "$name" cat /sys/fs/cgroup/memory.peak </dev/null) / 1048576)) MiB; killed for memory: $(docker exec "$name" sh -c 'grep oom_kill /sys/fs/cgroup/memory.events' </dev/null | head -1)"
docker logs "$name" 2>&1 | tail -5
[ "$failed" = 0 ] && echo "all fine" || { echo "FAILED"; exit 1; }
