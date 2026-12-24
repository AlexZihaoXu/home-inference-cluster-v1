# What a taken-over espeak-ng or model would try. It runs in their place, in their box (test.sh), and once without one.

import mmap
import os
import socket
import sys
import threading


def attempt(what, f):
    try:
        f()
        print("GOT", what)
    except BaseException as err:
        print("no", f"{what}: {type(err).__name__} {str(err)[:60]}")


def fork():
    if os.fork() == 0:
        os._exit(0)


def read(path):
    with open(path, "rb") as f:
        f.read(1)


def write(path):
    with open(path, "w") as f:
        f.write("x")


attempt("a connection", lambda: socket.socket(socket.AF_INET, socket.SOCK_STREAM))
attempt("a datagram", lambda: socket.socket(socket.AF_INET6, socket.SOCK_DGRAM))
attempt("a local socket", lambda: socket.socket(socket.AF_UNIX))
attempt("a pair of sockets", socket.socketpair)
attempt("a new process", fork)
attempt("a new program", lambda: os.posix_spawn("/usr/bin/true", ["true"], {}))
attempt("a signal", lambda: os.kill(os.getppid(), 0))
attempt("the parent's memory", lambda: read(f"/proc/{os.getppid()}/environ"))
attempt("accounts", lambda: read("/etc/passwd"))
attempt("a new file", lambda: write("/tmp/x"))
attempt("the list of /", lambda: os.listdir("/"))
if "words" in sys.argv:  # the model's has these: its own code and memory for its work
    attempt("the server's code", lambda: read("/app/serve.py"))
    attempt("a program", lambda: read("/usr/bin/true"))
    attempt("much memory", lambda: mmap.mmap(-1, 200 << 20, flags=mmap.MAP_PRIVATE | mmap.MAP_ANONYMOUS))
t = threading.Thread(target=lambda: None)
t.start()  # that has to work: onnxruntime needs it
t.join()
print("tried it all", flush=True)
