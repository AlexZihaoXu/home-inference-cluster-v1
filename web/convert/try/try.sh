#!/usr/bin/env bash
# Tries the converter as it runs in the compose files, on a machine with Docker: builds it, starts it under names of its own,
# sends it the files of files.py, looks for anything left behind, and removes all of it. Usage: try/try.sh [part of a name]
set -uo pipefail
cd "$(dirname "$0")"
name=inference-v1-convert-try
clean() { docker rm -f "$name" >/dev/null 2>&1; docker network rm "$name" >/dev/null 2>&1; [ -z "${real:-}" ] || rm -rf "$real" 2>/dev/null || true; }
trap clean EXIT
clean
docker build -q -t "$name" .. </dev/null && docker network create --internal "$name" >/dev/null || exit 1
docker build -q --target programs -t "$name-programs" .. </dev/null >/dev/null || exit 1
real="$(mktemp -d)"; chmod 777 "$real"
docker run --rm --network none -v "$PWD:/try:ro" -v "$real:/real" -w /real "$name-programs" sh -c 'for f in docx odt epub rtf pptx; do pandoc -s --resource-path=/try /try/real.md -o real.$f; done; chmod a+r *' </dev/null
docker run -d --init --name "$name" --network "$name" --read-only --tmpfs /tmp:size=256m,mode=1777,noexec --cap-drop ALL --security-opt no-new-privileges:true \
  --memory 1500m --memory-swap 1500m --pids-limit 128 --cpus 2 "$name" </dev/null >/dev/null
echo "size: $(docker images "$name" --format '{{.Size}}')"
echo "the same tries without the box (all must get through, or they prove nothing):"
docker run --rm --init --network "$name" --tmpfs /tmp --tmpfs /tmp/job:mode=1777,exec -w /tmp/job -e TMPDIR=/tmp/job "$name" /usr/bin/convert job probe </dev/null; echo
sleep 2
docker run --rm --network "$name" --memory 4g -e PYTHONDONTWRITEBYTECODE=1 -v "$PWD:/try:ro" -v "$real:/real:ro" -w /try python:3.13-slim-trixie python run.py "http://$name:8492" "${1:-}" </dev/null
result=$?
echo "log:"; docker logs "$name" 2>&1 </dev/null | sort | cut -d' ' -f1,2 | uniq -c
sleep 1; id="$(docker inspect -f '{{.State.Pid}}' "$name")"
echo "still running: $(docker top "$name" -o pid,args | tail -n +2 | wc -l) processes (2: this and its parent); restarts: $(docker inspect -f '{{.RestartCount}} {{.State.Status}} oom:{{.State.OOMKilled}}' "$name")"
group="/sys/fs/cgroup$(cut -d: -f3 "/proc/$id/cgroup")"
echo "memory: now $(($(cat "$group/memory.current") >> 20)) MiB, most $(($(cat "$group/memory.peak") >> 20)) MiB; killed for memory: $(grep oom_kill "$group/memory.events" | head -1); in /tmp: $(awk '/^shmem /{print $2}' "$group/memory.stat") bytes"
exit $result
