#!/usr/bin/env bash
# Tests the voice: starts it closed as in the compose files, on a network of its own, and tries it from a second container. Takes
# about a minute and a half. Needs Docker on an ARM machine; `scripts/web.sh test-voice` calls it.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"; name=inference-v1-voice-test; tmp="$(mktemp -d)"
clean() { docker rm -f "$name" >/dev/null 2>&1 || true; docker network rm "$name" >/dev/null 2>&1 || true; }
trap 'clean; rm -rf "$tmp"' EXIT; clean
docker build -q -t "$name" "$here" </dev/null
docker network create --internal -o com.docker.network.bridge.gateway_mode_ipv4=isolated "$name" >/dev/null
closed=(--read-only --cap-drop ALL --security-opt no-new-privileges:true --memory 1500m --memory-swap 1500m --cpus 2 --cpu-shares 256 --pids-limit 64)
docker run -d --init --name "$name" --network "$name" --network-alias voice "${closed[@]}" -e IDLE_S=8 "$name" </dev/null >/dev/null
failed=0

echo "== with espeak-ng and the model broken"
# broken.py in the place of each, in its box. Without a box everything it tries has to work, else it would prove nothing.
docker run --rm "$name" cat /usr/bin/python3 </dev/null > "$tmp/python3"; chmod 755 "$tmp/python3"
broken() { docker run --rm --init "${closed[@]}" --tmpfs /tmp:mode=1777 "$@" </dev/null 2>&1; }
script="$here/test/broken.py"
said="$(broken -v "$script:/t.py:ro" "$name" python3 -I /t.py words)" || failed=1
[ "$(tail -1 <<<"$said")" = "tried it all" ] && ! grep '^no' <<<"$said" || { echo "without a box: $said"; failed=1; }
for box in words model; do
  if [ "$box" = words ]; then
    said="$(broken -v "$tmp/python3:/usr/bin/espeak-ng:ro" "$name" /app/box.sh words -I -c "$(cat "$script")" words)" || failed=1
  else
    said="$(broken -v "$script:/app/speak.py:ro" "$name" /app/box.sh model)" || failed=1
  fi
  sed "s/^/$box: /" <<<"$said"
  [ "$(tail -1 <<<"$said")" = "tried it all" ] && ! grep -q '^GOT' <<<"$said" || failed=1
done

echo "== the container itself, with everything in it broken"
# This machine's own addresses, on all of its networks.
own="$(ip -4 -o addr show scope global | awk '{ sub("/.*", "", $4); print $4 }' | paste -sd' ')"
said="$(docker exec "$name" python3 -I -c "
import socket
def t(what, f):
    try: f(); print('GOT', what)
    except Exception as e: print('no', what + ':', e)
t('internet', lambda: socket.create_connection(('1.1.1.1', 443), 3))
t('names', lambda: socket.getaddrinfo('example.com', 443))
for a in '$own'.split(): t('this machine at ' + a, lambda: socket.create_connection((a, 22), 3))
for f in ('/app/x', '/app/words.py', '/tmp/x'): t(f, lambda: open(f, 'a').write('x'))
" </dev/null)" || failed=1
echo "$said"
[ "$(grep -c '^no ' <<<"$said")" = $((5 + $(wc -w <<<"$own"))) ] && ! grep -q '^GOT' <<<"$said" || failed=1

echo "== texts"
try() { docker run --rm --network "$name" -v "$here/test/try.py:/try.py:ro" "$name" python3 -I /try.py "$@" </dev/null; }
memory() { echo "$1: $(($(docker exec "$name" cat /sys/fs/cgroup/memory."$2" </dev/null) / 1048576)) MiB"; }
try all || failed=1
memory "most memory in use" peak
echo "== the model killed, and ended when nobody listens"
docker exec "$name" python3 -I -c "
import glob, os
for f in glob.glob('/proc/[0-9]*/cmdline'):
    if open(f, 'rb').read().endswith(b'/app/speak.py\\0'): os.kill(int(f.split('/')[2]), 9)
" </dev/null
try one || failed=1
there() { docker exec "$name" sh -c 'cat /proc/[0-9]*/cmdline' </dev/null 2>/dev/null | tr '\0' ' ' | grep -q speak.py; }
there || { echo "FAILED: no model while it's in use"; failed=1; }
sleep 10
! there || { echo "FAILED: the model is still there"; failed=1; }
memory "without the model" current
try one || failed=1
echo "killed for memory: $(docker exec "$name" sh -c 'grep "^oom_kill " /sys/fs/cgroup/memory.events' </dev/null)"
# Nothing about anything it was given.
said="$(docker logs "$name" 2>&1)"
[ "$said" = "voice: listening on 8494" ] || { echo "FAILED: the log has more: $said"; failed=1; }
[ "$failed" = 0 ] && echo "all fine" || { echo "FAILED"; exit 1; }
