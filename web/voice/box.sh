#!/bin/sh
# Starts the two programs that work on what people send, with everything taken away from them that the kernel can take:
#   box.sh words ...   espeak-ng, a C program that gets anyone's text
#   box.sh model       the model (speak.py), which gets numbers. (onnxruntime brings code that reports to Microsoft: it's switched
#                      off in the Dockerfile, and couldn't open a connection from here.)
# They read their own files and nothing else, write nothing, and have no sockets, no new processes and no signals (the filter made by
# filter.py). They're gone when serve.py is: the model ends with its input. (Not by --pdeathsig, which goes by the thread of serve.py
# that started it.)
what=$1; shift
ulimit -c 0
ulimit -f 0
ulimit -n 64
box="setpriv --no-new-privs --seccomp-filter /app/filter.bpf --landlock-access fs
  --landlock-rule path-beneath:read-file,read-dir,execute:/usr/lib
  --landlock-rule path-beneath:read-file:/etc/ld.so.cache"
case $what in
  words)
    # At most 128 MB and 5 s of computing.
    ulimit -t 5
    ulimit -d 131072
    exec $box --pdeathsig KILL --landlock-rule path-beneath:read-file,execute:/usr/bin/espeak-ng /usr/bin/espeak-ng "$@" ;;
  model)
    # When memory runs out, this one goes and serve.py stays.
    echo 1000 > /proc/self/oom_score_adj
    exec $box --landlock-rule path-beneath:read-file,read-dir,execute:/usr/bin --landlock-rule path-beneath:read-file,read-dir:/app \
      --landlock-rule path-beneath:read-file,read-dir:/proc --landlock-rule path-beneath:read-file,read-dir:/sys/devices/system/cpu \
      /usr/bin/python3 -I /app/speak.py ;;
esac
