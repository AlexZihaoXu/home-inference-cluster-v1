package main

// Numbers of system calls on this kind of machine (asm/unistd.h); Go's own list lacks the newer ones.
const (
	sysArch    = 0xc000003e
	sysSeccomp = 317
	sysPrlimit = 302
)

// socket, socketpair, bind, connect
var connecting = []uint32{41, 53, 49, 42}

var boxed = append([]uint32{
	62, 200, 234, 129, 297, // kill, tkill, tgkill, rt_sigqueueinfo, rt_tgsigqueueinfo
	424, 434, 438, 440, 425, // pidfd_send_signal, pidfd_open, pidfd_getfd, process_madvise, io_uring_setup
	109, 112, 272, 308, // setpgid, setsid, unshare, setns
	101, 310, 311, 312, 298, 321, 323, // ptrace, process_vm_readv, process_vm_writev, kcmp, perf_event_open, bpf, userfaultfd
	240, 68, 64, 29, 248, 249, 250, // mq_open, msgget, semget, shmget, add_key, request_key, keyctl
	141, 144, 203, 314, // setpriority, sched_setscheduler, sched_setaffinity, sched_setattr
}, connecting...)
