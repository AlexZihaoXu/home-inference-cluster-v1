# Writes the seccomp filter for box.sh: the system calls that turn text into sounds never needs and that would lead out of the
# process. Docker's own filter applies as well. Run when the image is built: filter.py <file>

import platform
import struct
import sys

EPERM, ENOSYS = 1, 38
KILL, ALLOW, ERRNO = 0x80000000, 0x7FFF0000, 0x00050000
CLONE_THREAD = 0x00010000

# [x86_64, arm64], None where there is none.
REFUSED = {
    "socket": (41, 198), "socketpair": (53, 199), "io_uring_setup": (425, 425),
    "fork": (57, None), "vfork": (58, None), "kill": (62, 129), "tkill": (200, 130), "tgkill": (234, 131),
    "rt_sigqueueinfo": (129, 138), "rt_tgsigqueueinfo": (297, 240), "pidfd_open": (434, 434), "pidfd_send_signal": (424, 424),
    "ptrace": (101, 117), "process_vm_readv": (310, 270), "process_vm_writev": (311, 271),
    "shmget": (29, 194), "shmat": (30, 196), "msgget": (68, 186), "mq_open": (240, 180),
    "unshare": (272, 97), "setns": (308, 268), "mount": (165, 40), "bpf": (321, 280), "perf_event_open": (298, 241), "userfaultfd": (323, 282),
}

i, arch, clone = {"x86_64": (0, 0xC000003E, 56), "aarch64": (1, 0xC00000B7, 220)}[platform.machine()]
CLONE3 = 435
out = []


def add(code, jt, jf, k):
    out.append(struct.pack("<HBBI", code, jt, jf, k))


def load(offset):
    add(0x20, 0, 0, offset)


def give(what):
    add(0x06, 0, 0, what)


def when(value, then):
    add(0x15, 0, 1, value)
    give(then)


load(4)  # the architecture
add(0x15, 1, 0, arch)
give(KILL)
load(0)  # which call
if i == 0:  # the x32 calls have numbers of their own
    add(0x35, 0, 1, 0x40000000)
    give(KILL)
for numbers in REFUSED.values():
    if numbers[i] is not None:
        when(numbers[i], ERRNO | EPERM)
when(CLONE3, ERRNO | ENOSYS)  # its flags can't be seen here; the C library then takes clone
# Threads yes, processes no.
add(0x15, 0, 3, clone)
load(16)
add(0x45, 1, 0, CLONE_THREAD)
give(ERRNO | EPERM)
give(ALLOW)

with open(sys.argv[1], "wb") as f:
    f.write(b"".join(out))
