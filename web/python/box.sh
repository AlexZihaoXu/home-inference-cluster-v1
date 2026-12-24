#!/bin/sh
# Starts Deno for one run, with everything taken away from it that the kernel can take. What Python can do is closed in
# box.ts; this here holds when that is broken, and Deno's own permissions with it:
#   - nothing can be written, and only the program itself read (Landlock), no other process touched
#   - no sockets, no new processes, no signals (the filter made by filter.ts)
#   - at most 1 GiB of memory in all: Python's own 512 MB (run.ts), and what JavaScript needs or can be made to take
#   - killed first when memory runs out all the same, after 90 s of computing, and when run.ts goes away
echo 1000 > /proc/self/oom_score_adj
ulimit -c 0
ulimit -f 0
ulimit -n 64
ulimit -t 90
ulimit -d 1048576
exec setpriv --no-new-privs --pdeathsig KILL --seccomp-filter /app/filter.bpf --landlock-access fs \
  --landlock-rule path-beneath:read-file,read-dir:/app \
  --landlock-rule path-beneath:read-file,read-dir,execute:/usr/lib \
  --landlock-rule path-beneath:read-file,execute:/usr/bin/deno \
  --landlock-rule path-beneath:read-file:/etc/ld.so.cache \
  --landlock-rule path-beneath:read-file,write-file:/dev/null \
  --landlock-rule path-beneath:read-file:/dev/urandom \
  /usr/bin/deno "$@"
